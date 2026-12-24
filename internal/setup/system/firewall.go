package system

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os/exec"
	"regexp"
	"slices"
	"strconv"
	"strings"
)

var (
	// ErrDenied: whoever runs this server closed the port with a rule of their own.
	ErrDenied = errors.New("a rule in the firewall refuses it")
	// ErrPartlyOpen: firewalld would melt our range and theirs into one.
	ErrPartlyOpen = errors.New("another rule covers a part of it")
	// ErrUnreadable: the firewall is installed but doesn't say what it does.
	ErrUnreadable = errors.New("the firewall can't be read")
)

// Tool is the firewall in charge on this server.
type Tool string

const (
	ToolUFW       Tool = "ufw"
	ToolFirewalld Tool = "firewalld"
	ToolNftables  Tool = "nftables"
	ToolNone      Tool = "none"
)

// ByHand is the command that opens p for whoever runs this server.
func (t Tool) ByHand(p Port) string {
	switch t {
	case ToolUFW:
		return "sudo ufw allow " + ufwPort(p)
	case ToolFirewalld:
		return fmt.Sprintf("sudo firewall-cmd --permanent --add-port=%s && sudo firewall-cmd --reload", p)
	case ToolNftables:
		return fmt.Sprintf("sudo nft insert rule inet filter input %s dport %s accept", p.Proto, p.Numbers())
	}
	return ""
}

// Port is a port and its protocol, "tcp" or "udp".
type Port struct {
	Number int
	Proto  string
	Last   int // the end of a range, 0 for a single port
}

func (p Port) String() string { return p.Numbers() + "/" + p.Proto }

// Numbers is the port or the range, without the protocol.
func (p Port) Numbers() string {
	if p.Last == 0 {
		return strconv.Itoa(p.Number)
	}
	return fmt.Sprintf("%d-%d", p.Number, p.Last)
}

func (p Port) end() int { return max(p.Number, p.Last) }

// Covers reports whether all of q lies in p.
func (p Port) Covers(q Port) bool {
	return p.Proto == q.Proto && p.Number <= q.Number && q.end() <= p.end()
}

func (p Port) meets(q Port) bool {
	return p.Proto == q.Proto && p.Number <= q.end() && q.Number <= p.end()
}

func (p Port) MarshalText() ([]byte, error) { return []byte(p.String()), nil }

func (p *Port) UnmarshalText(b []byte) error {
	nums, proto, _ := strings.Cut(string(b), "/")
	from, to, isRange := strings.Cut(nums, "-")
	if !isRange {
		to = from
	}
	first, err1 := strconv.Atoi(from)
	last, err2 := strconv.Atoi(to)
	if err1 != nil || err2 != nil || first < 1 || last < first || last > 65535 || (proto != "tcp" && proto != "udp") {
		return fmt.Errorf("%q is no port", b)
	}
	if last == first {
		last = 0
	}
	*p = Port{Number: first, Proto: proto, Last: last}
	return nil
}

// Rule is one rule the setup adds, the smallest thing it can take back.
type Rule struct {
	Tool Tool `json:"tool"`
	Port Port `json:"port"`
	// Saved is firewalld's copy on disk, which it keeps apart from the running one.
	Saved bool `json:"saved,omitempty"`
}

// Firewall adds and removes single rules. It never turns a firewall on.
type Firewall struct{ run Runner }

func NewFirewall(run Runner) *Firewall {
	if run == nil {
		run = Exec
	}
	return &Firewall{run: run}
}

// Detect names the firewall that is on now, or none. One that is installed but
// can't be read counts as on: calling it none would hide a closed port.
func (f *Firewall) Detect(ctx context.Context) Tool {
	unread := ToolNone
	on, err := f.ufwOn(ctx)
	if on {
		return ToolUFW
	}
	if err != nil {
		unread = ToolUFW
	}
	on, err = f.firewalldOn(ctx)
	if on {
		return ToolFirewalld
	}
	if err != nil && unread == ToolNone {
		unread = ToolFirewalld
	}
	if unread != ToolNone {
		return unread
	}
	chains, err := f.closedChains(ctx)
	if len(chains) > 0 || err != nil && !errors.Is(err, exec.ErrNotFound) {
		return ToolNftables
	}
	return ToolNone
}

func (f *Firewall) ufwOn(ctx context.Context) (bool, error) {
	out, err := f.run(ctx, "", "ufw", "status")
	switch {
	case errors.Is(err, exec.ErrNotFound), err == nil && strings.Contains(out, "Status: inactive"):
		return false, nil
	case err == nil && strings.Contains(out, "Status: active"):
		return true, nil
	}
	return false, fmt.Errorf("ufw: %w: %s", ErrUnreadable, strings.TrimSpace(out))
}

func (f *Firewall) firewalldOn(ctx context.Context) (bool, error) {
	out, err := f.run(ctx, "", "firewall-cmd", "--state")
	switch {
	case errors.Is(err, exec.ErrNotFound), strings.Contains(out, "not running"):
		return false, nil
	case err == nil && strings.TrimSpace(out) == "running":
		return true, nil
	}
	return false, fmt.Errorf("firewalld: %w: %s", ErrUnreadable, strings.TrimSpace(out))
}

// Missing lists the rules it takes to let p in, none when it is open already.
// Asking first keeps somebody else's rule out of what gets taken back.
func (f *Firewall) Missing(ctx context.Context, tool Tool, p Port) ([]Rule, error) {
	switch tool {
	case ToolUFW:
		// Its saved rules can be read even when it can't be asked anything else.
		if _, err := f.ufwOn(ctx); err != nil {
			return nil, err
		}
		rules, err := f.ufwRules(ctx)
		if err != nil {
			return nil, err
		}
		// The first rule that fits wins, so ours would do nothing after a deny.
		for _, r := range rules {
			switch {
			case r.allow && r.anywhere && slices.ContainsFunc(r.ports, func(o Port) bool { return o.Covers(p) }):
				return nil, nil
			case !r.allow && slices.ContainsFunc(r.ports, p.meets):
				return nil, fmt.Errorf("ufw, %s: %w", p, ErrDenied)
			}
		}
		return []Rule{{Tool: tool, Port: p}}, nil
	case ToolFirewalld:
		// Both the saved rules and the running ones; a reload would drop
		// whatever else was only running.
		var out []Rule
		for _, saved := range []bool{true, false} {
			// Its rich rules to refuse come before every open port.
			if err := f.firewalldRefuses(ctx, p, saved); err != nil {
				return nil, err
			}
			open, err := f.firewalldHas(ctx, p, saved)
			if err != nil {
				return nil, err
			}
			if open {
				continue
			}
			if err := f.firewalldPartly(ctx, p, saved); err != nil {
				return nil, err
			}
			out = append(out, Rule{Tool: tool, Port: p, Saved: saved})
		}
		return out, nil
	case ToolNftables:
		chains, err := f.closedChains(ctx)
		if err != nil {
			return nil, fmt.Errorf("%w: %w", ErrUnreadable, err)
		}
		closed := false
		for _, c := range chains {
			rules, err := f.rules(ctx, c)
			if err != nil {
				return nil, err
			}
			open, err := lets(rules, p)
			if err != nil {
				return nil, err
			}
			closed = closed || !open
		}
		if closed {
			return []Rule{{Tool: tool, Port: p}}, nil
		}
	}
	return nil, nil
}

// Add puts one of the missing rules in.
func (f *Firewall) Add(ctx context.Context, r Rule) error {
	var err error
	switch r.Tool {
	case ToolUFW:
		_, err = f.run(ctx, "", "ufw", "allow", ufwPort(r.Port), "comment", ruleOwner)
	case ToolFirewalld:
		_, err = f.run(ctx, "", "firewall-cmd", firewalldArgs("--add-port=", r.Port, r.Saved)...)
	case ToolNftables:
		err = f.openNft(ctx, r.Port)
	}
	return err
}

// Remove takes back what Add put in. One that is gone already is no error.
func (f *Firewall) Remove(ctx context.Context, r Rule) error {
	switch r.Tool {
	case ToolUFW:
		// Somebody who adds the rule again makes it theirs: our mark is gone then.
		rules, err := f.ufwRules(ctx)
		if err != nil || !slices.ContainsFunc(rules, func(o ufwRule) bool { return o.ours && o.is(r.Port) }) {
			return err
		}
		_, err = f.run(ctx, "", "ufw", "delete", "allow", ufwPort(r.Port))
		return err
	case ToolFirewalld:
		if !r.Saved {
			// A rule somebody saved comes back at the next reload anyway.
			if saved, err := f.firewalldHas(ctx, r.Port, true); err != nil || saved {
				return err
			}
		}
		if open, err := f.firewalldHas(ctx, r.Port, r.Saved); err != nil || !open {
			return err
		}
		_, err := f.run(ctx, "", "firewall-cmd", firewalldArgs("--remove-port=", r.Port, r.Saved)...)
		return err
	case ToolNftables:
		return f.closeNft(ctx, r.Port)
	}
	return nil
}

// ruleOwner marks our rules in the firewalls that take a comment.
const ruleOwner = "nasnet-setup"

func ufwPort(p Port) string { return strings.Replace(p.String(), "-", ":", 1) }

// ufwRule is a rule about people coming in from any address.
type ufwRule struct {
	allow    bool
	ports    []Port
	anywhere bool // not only on one interface or one address of this server
	ours     bool
}

func (r ufwRule) is(p Port) bool { return len(r.ports) == 1 && r.ports[0] == p }

func (f *Firewall) ufwRules(ctx context.Context) ([]ufwRule, error) {
	out, err := f.run(ctx, "", "ufw", "show", "added")
	if err != nil {
		return nil, err
	}
	var rules []ufwRule
	for _, line := range strings.Split(out, "\n") {
		if r, ok := parseUFW(line); ok {
			rules = append(rules, r)
		}
	}
	return rules, nil
}

// parseUFW reads "ufw deny 443/tcp" and the longer "ufw deny in on eth0 from
// any to any port 443 proto tcp". Rules for a named app or one sender are left out.
func parseUFW(line string) (r ufwRule, ok bool) {
	line, comment, _ := strings.Cut(strings.TrimSpace(line), " comment '")
	words := strings.Fields(line)
	if len(words) < 3 || words[0] != "ufw" {
		return r, false
	}
	switch words[1] {
	case "allow", "limit":
		r.allow = true
	case "deny", "reject":
	default:
		return r, false
	}
	r.ours, r.anywhere = comment == ruleOwner+"'", true
	words = words[2:]
	if strings.HasPrefix(words[0], "log") {
		words = words[1:]
	}
	ports, proto := "1:65535", ""
	if len(words) == 1 {
		ports, proto, _ = strings.Cut(words[0], "/")
	} else {
		words = append(words, "") // so every word has a next one
		for i := 0; i < len(words)-1; i++ {
			next := words[i+1]
			switch words[i] {
			case "in", "log", "log-all":
				continue
			case "on":
				r.anywhere = false
			case "from":
				if next != "any" {
					return r, false
				}
			case "to":
				r.anywhere = r.anywhere && next == "any"
			case "port":
				if !slices.Contains(words[:i], "to") {
					return r, false // the port they come from
				}
				ports = next
			case "proto":
				proto = next
			default:
				return r, false
			}
			i++
		}
	}
	protos := []string{proto}
	if proto == "" {
		protos = []string{"tcp", "udp"}
	}
	for _, part := range strings.Split(strings.ReplaceAll(ports, ":", "-"), ",") {
		for _, proto := range protos {
			var p Port
			if p.UnmarshalText([]byte(part+"/"+proto)) != nil {
				return r, false
			}
			r.ports = append(r.ports, p)
		}
	}
	return r, true
}

func firewalldArgs(what string, p Port, saved bool) []string {
	args := []string{what + p.String()}
	if saved {
		args = append([]string{"--permanent"}, args...)
	}
	return args
}

func (f *Firewall) firewalldHas(ctx context.Context, p Port, saved bool) (bool, error) {
	out, err := f.run(ctx, "", "firewall-cmd", firewalldArgs("--query-port=", p, saved)...)
	if err != nil && strings.TrimSpace(out) == "no" {
		return false, nil
	}
	return err == nil, err
}

var firewalldPort = regexp.MustCompile(`\bport port="([\d-]+)" protocol="(\w+)"`)

// firewalldRefuses looks for a rich rule that closes p for everybody.
func (f *Firewall) firewalldRefuses(ctx context.Context, p Port, saved bool) error {
	out, err := f.firewalldList(ctx, "--list-rich-rules", saved)
	if err != nil {
		return err
	}
	for _, line := range strings.Split(out, "\n") {
		words := strings.Fields(line)
		if slices.Contains(words, "source") || !slices.Contains(words, "drop") && !slices.Contains(words, "reject") {
			continue
		}
		var q Port
		if m := firewalldPort.FindStringSubmatch(line); m != nil && q.UnmarshalText([]byte(m[1]+"/"+m[2])) == nil && q.meets(p) {
			return fmt.Errorf("firewalld, %s: %w", p, ErrDenied)
		}
	}
	return nil
}

func (f *Firewall) firewalldPartly(ctx context.Context, p Port, saved bool) error {
	if p.Last == 0 {
		return nil
	}
	out, err := f.firewalldList(ctx, "--list-ports", saved)
	if err != nil {
		return err
	}
	for _, word := range strings.Fields(out) {
		var q Port
		if q.UnmarshalText([]byte(word)) == nil && q.meets(p) {
			return fmt.Errorf("firewalld, %s: %w", p, ErrPartlyOpen)
		}
	}
	return nil
}

func (f *Firewall) firewalldList(ctx context.Context, what string, saved bool) (string, error) {
	args := []string{what}
	if saved {
		args = []string{"--permanent", what}
	}
	out, err := f.run(ctx, "", "firewall-cmd", args...)
	if err != nil {
		return "", fmt.Errorf("%w: %w", ErrUnreadable, err)
	}
	return out, nil
}

type nftChain struct {
	Family string `json:"family"`
	Table  string `json:"table"`
	Name   string `json:"name"`
	Type   string `json:"type"`
	Hook   string `json:"hook"`
	Policy string `json:"policy"`
}

type nftRule struct {
	Family  string                       `json:"family"`
	Table   string                       `json:"table"`
	Chain   string                       `json:"chain"`
	Handle  int                          `json:"handle"`
	Comment string                       `json:"comment"`
	Expr    []map[string]json.RawMessage `json:"expr"`
}

type nftList struct {
	Nftables []struct {
		Chain *nftChain `json:"chain"`
		Rule  *nftRule  `json:"rule"`
	} `json:"nftables"`
}

func (f *Firewall) nft(ctx context.Context, args ...string) (nftList, error) {
	var l nftList
	out, err := f.run(ctx, "", "nft", append([]string{"-j", "-a"}, args...)...)
	if err != nil {
		return l, err
	}
	return l, json.Unmarshal([]byte(out), &l)
}

func (f *Firewall) rules(ctx context.Context, c nftChain) ([]nftRule, error) {
	l, err := f.nft(ctx, "list", "chain", c.Family, c.Table, c.Name)
	if err != nil {
		return nil, err
	}
	var out []nftRule
	for _, o := range l.Nftables {
		if o.Rule != nil {
			out = append(out, *o.Rule)
		}
	}
	return out, nil
}

// closedChains lists the input chains that drop what nothing let in: by policy,
// or by a last rule that drops everything.
func (f *Firewall) closedChains(ctx context.Context) ([]nftChain, error) {
	l, err := f.nft(ctx, "list", "chains")
	if err != nil {
		return nil, err
	}
	var out []nftChain
	for _, o := range l.Nftables {
		c := o.Chain
		if c == nil || c.Hook != "input" || c.Type != "filter" || strings.HasPrefix(c.Table, "nasnet") {
			continue
		}
		if c.Family != "inet" && c.Family != "ip" && c.Family != "ip6" {
			continue
		}
		closed := c.Policy == "drop"
		if !closed {
			rules, err := f.rules(ctx, *c)
			if err != nil {
				return nil, err
			}
			for _, r := range rules {
				closed = closed || r.dropsAll()
			}
		}
		if closed {
			out = append(out, *c)
		}
	}
	return out, nil
}

// dropsAll: a drop or reject with nothing before it to match on.
func (r nftRule) dropsAll() bool {
	drops := false
	for _, e := range r.Expr {
		for name := range e {
			switch name {
			case "drop", "reject":
				drops = true
			case "counter", "log", "comment":
			case "xt":
				// How iptables' own REJECT looks from here.
				var x struct{ Type, Name string }
				if json.Unmarshal(e[name], &x) != nil || x.Type != "target" || (x.Name != "REJECT" && x.Name != "DROP") {
					return false
				}
				drops = true
			default:
				return false
			}
		}
	}
	return drops
}

func ruleComment(p Port) string { return ruleOwner + " " + p.String() }

// lets goes through a chain that ends in a drop. The first rule about p decides.
func lets(rules []nftRule, p Port) (bool, error) {
	if ours(rules, p) != nil {
		return true, nil
	}
	for _, r := range rules {
		ports, accept, everywhere := r.about(p.Proto)
		switch {
		case accept && everywhere && slices.ContainsFunc(ports, func(o Port) bool { return o.Covers(p) }):
			return true, nil
		case !accept && slices.ContainsFunc(ports, p.meets):
			return false, fmt.Errorf("nftables, %s: %w", p, ErrDenied)
		}
	}
	return false, nil
}

// about is which ports a rule lets in or drops for everybody, none for a rule
// that looks at anything else, like who is asking.
func (r nftRule) about(proto string) (ports []Port, accept, everywhere bool) {
	verdict := false
	everywhere = true
	for _, e := range r.Expr {
		for name, raw := range e {
			switch name {
			case "accept", "drop", "reject":
				verdict, accept = true, name == "accept"
			case "counter", "log", "comment":
			case "match":
				var m nftMatch
				if json.Unmarshal(raw, &m) != nil || m.Op != "==" && m.Op != "in" {
					return nil, false, false
				}
				switch l := m.Left; {
				case l.Payload.Field == "dport" && (l.Payload.Protocol == proto || l.Payload.Protocol == "th"):
					ports = nftPorts(m.Right, proto)
				case l.Meta.Key == "l4proto" || l.Payload.Field == "protocol" || l.Payload.Field == "nexthdr":
					if !strings.Contains(string(m.Right), `"`+proto+`"`) {
						return nil, false, false
					}
				case l.Ct.Key == "state":
					if !strings.Contains(string(m.Right), `"new"`) {
						return nil, false, false
					}
				case l.Meta.Key == "iif" || l.Meta.Key == "iifname":
					everywhere = false
				default:
					return nil, false, false
				}
			default:
				return nil, false, false
			}
		}
	}
	if !verdict {
		return nil, false, false
	}
	return ports, accept, everywhere
}

type nftMatch struct {
	Op   string
	Left struct {
		Payload struct{ Protocol, Field string }
		Meta    struct{ Key string }
		Ct      struct{ Key string }
	}
	Right json.RawMessage
}

// nftPorts reads 443, {"range":[1000,2000]} and a {"set":[...]} of both.
func nftPorts(raw json.RawMessage, proto string) []Port {
	var n int
	if json.Unmarshal(raw, &n) == nil {
		return []Port{{Number: n, Proto: proto}}
	}
	var some struct {
		Range []int
		Set   []json.RawMessage
	}
	if json.Unmarshal(raw, &some) != nil {
		return nil
	}
	if len(some.Range) == 2 {
		return []Port{{Number: some.Range[0], Proto: proto, Last: some.Range[1]}}
	}
	var out []Port
	for _, r := range some.Set {
		out = append(out, nftPorts(r, proto)...)
	}
	return out
}

func (f *Firewall) openNft(ctx context.Context, p Port) error {
	chains, err := f.closedChains(ctx)
	if err != nil {
		return err
	}
	for _, c := range chains {
		rules, err := f.rules(ctx, c)
		if err != nil {
			return err
		}
		if ours(rules, p) != nil {
			continue
		}
		if _, err = f.run(ctx, insertRule(c, p)+"\n", "nft", "-f", "-"); err != nil {
			return err
		}
	}
	return nil
}

// insertRule goes first in the chain: anything later sits behind the drop.
func insertRule(c nftChain, p Port) string {
	return fmt.Sprintf("insert rule %s %s %s %s dport %s accept comment %q", c.Family, c.Table, c.Name, p.Proto, p.Numbers(), ruleComment(p))
}

// AtBoot is a shell script that puts our nftables rules back. The server loads
// its own chains from a file that doesn't have them. Empty when none need it.
func (f *Firewall) AtBoot(ctx context.Context, rules []Rule) (string, error) {
	var b strings.Builder
	for _, r := range rules {
		if r.Tool != ToolNftables {
			continue
		}
		chains, err := f.closedChains(ctx)
		if err != nil {
			return "", err
		}
		for _, c := range chains {
			fmt.Fprintf(&b, "nft list chain %s %s %s | grep -qF '%q' || echo '%s' | nft -f -\n",
				c.Family, c.Table, c.Name, ruleComment(r.Port), insertRule(c, r.Port))
		}
	}
	return b.String(), nil
}

// TakeBack is Remove as a line of shell, for a server that is cleaned by hand.
func (r Rule) TakeBack() string {
	switch r.Tool {
	case ToolUFW:
		return fmt.Sprintf("ufw show added | grep -qF \"allow %s comment '%s'\" && ufw delete allow %[1]s", ufwPort(r.Port), ruleOwner)
	case ToolFirewalld:
		return "firewall-cmd " + strings.Join(firewalldArgs("--remove-port=", r.Port, r.Saved), " ")
	case ToolNftables:
		return fmt.Sprintf(`nft -a list ruleset | awk '$1=="table"{t=$2" "$3} $1=="chain"{c=$2} index($0,"\"%s\""){print "delete rule",t,c,"handle",$NF}' | nft -f -`, ruleComment(r.Port))
	}
	return ""
}

func ours(rules []nftRule, p Port) *nftRule {
	for i := range rules {
		if rules[i].Comment == ruleComment(p) {
			return &rules[i]
		}
	}
	return nil
}

func (f *Firewall) closeNft(ctx context.Context, p Port) error {
	l, err := f.nft(ctx, "list", "chains")
	if err != nil {
		return err
	}
	for _, o := range l.Nftables {
		if o.Chain == nil || o.Chain.Hook != "input" {
			continue
		}
		rules, err := f.rules(ctx, *o.Chain)
		if err != nil {
			return err
		}
		if r := ours(rules, p); r != nil {
			_, err := f.run(ctx, "", "nft", "delete", "rule", r.Family, r.Table, r.Chain, "handle", fmt.Sprint(r.Handle))
			if err != nil {
				return err
			}
		}
	}
	return nil
}
