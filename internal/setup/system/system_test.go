package system

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"
)

// fakeHost answers commands from a table and remembers them.
type fakeHost struct {
	answers map[string]string // command line, or its stdin -> output
	ran     []string
}

func (h *fakeHost) run(_ context.Context, stdin, name string, args ...string) (string, error) {
	line := strings.TrimSpace(name + " " + strings.Join(args, " "))
	if stdin != "" {
		line = strings.TrimSpace(stdin)
	}
	h.ran = append(h.ran, line)
	out, ok := h.answers[line]
	if !ok {
		return "", fmt.Errorf("%s: %w", name, exec.ErrNotFound)
	}
	return out, nil
}

func (h *fakeHost) did(line string) bool {
	for _, r := range h.ran {
		if r == line {
			return true
		}
	}
	return false
}

var p443 = Port{Number: 443, Proto: "tcp"}

const (
	chainsJSON = `{"nftables":[{"metainfo":{}},
		{"chain":{"family":"inet","table":"nasnet","name":"in","type":"filter","hook":"input","policy":"drop"}},
		{"chain":{"family":"inet","table":"filter","name":"input","type":"filter","hook":"input","policy":"%s"}},
		{"chain":{"family":"inet","table":"filter","name":"output","type":"filter","hook":"output","policy":"drop"}}]}`
	listInput = "nft -j -a list chain inet filter input"
)

func TestDetect(t *testing.T) {
	reject := `{"nftables":[{"rule":{"handle":4,"expr":[{"match":{}},{"accept":null}]}},{"rule":{"handle":5,"expr":[{"counter":{}},{"reject":{}}]}}]}`
	xtReject := `{"nftables":[{"rule":{"handle":5,"expr":[{"counter":{}},{"xt":{"type":"target","name":"REJECT"}}]}}]}`
	partial := `{"nftables":[{"rule":{"handle":5,"expr":[{"match":{}},{"drop":null}]}}]}`
	cases := []struct {
		name    string
		answers map[string]string
		want    Tool
	}{
		{"ufw on", map[string]string{"ufw status": "Status: active\n"}, ToolUFW},
		{"ufw installed but off", map[string]string{"ufw status": "Status: inactive\n"}, ToolNone},
		{"firewalld", map[string]string{"firewall-cmd --state": "running\n"}, ToolFirewalld},
		{"nftables drops by policy", map[string]string{"nft -j -a list chains": fmt.Sprintf(chainsJSON, "drop")}, ToolNftables},
		{"nftables rejects at the end", map[string]string{"nft -j -a list chains": fmt.Sprintf(chainsJSON, "accept"), listInput: reject}, ToolNftables},
		{"iptables rejects at the end", map[string]string{"nft -j -a list chains": fmt.Sprintf(chainsJSON, "accept"), listInput: xtReject}, ToolNftables},
		{"nftables drops only some", map[string]string{"nft -j -a list chains": fmt.Sprintf(chainsJSON, "accept"), listInput: partial}, ToolNone},
		{"nothing installed", nil, ToolNone},
	}
	for _, c := range cases {
		h := &fakeHost{answers: c.answers}
		if got := NewFirewall(h.run).Detect(context.Background()); got != c.want {
			t.Errorf("%s: %s, want %s", c.name, got, c.want)
		}
		for _, r := range h.ran {
			if strings.Contains(r, "enable") || strings.Contains(r, "start") {
				t.Errorf("%s: turned something on: %s", c.name, r)
			}
		}
	}
}

// A firewall that is there but gives no answer was once called none: the setup
// said there was nothing to open while ufw kept everybody out.
func TestAFirewallThatCantBeReadIsNotNone(t *testing.T) {
	denied := errors.New("exit status 1")
	for _, c := range []struct {
		name, line, says string
		err              error
		want             Tool
		byHand           string
	}{
		{"ufw without the right", "ufw status", "ERROR: problem running iptables: Permission denied (you must be root)", denied, ToolUFW, "sudo ufw allow 443/tcp"},
		{"ufw says something new", "ufw status", "Status: loading", nil, ToolUFW, "sudo ufw allow 443/tcp"},
		{"firewalld", "firewall-cmd --state", "Authorization failed.", denied, ToolFirewalld, "sudo firewall-cmd --permanent --add-port=443/tcp && sudo firewall-cmd --reload"},
		{"nftables", "nft -j -a list chains", "Operation not permitted (you must be root)", denied, ToolNftables, "sudo nft insert rule inet filter input tcp dport 443 accept"},
	} {
		f := NewFirewall(func(_ context.Context, _, name string, args ...string) (string, error) {
			if name+" "+strings.Join(args, " ") == c.line {
				return c.says, c.err
			}
			return "", exec.ErrNotFound
		})
		tool := f.Detect(context.Background())
		if _, err := f.Missing(context.Background(), tool, p443); tool != c.want || !errors.Is(err, ErrUnreadable) || tool.ByHand(p443) != c.byHand {
			t.Errorf("%s: %s, %v, %q", c.name, tool, err, tool.ByHand(p443))
		}
	}
}

// open does what the setup does, and says which rules it had to add.
func open(t *testing.T, f *Firewall, tool Tool, p Port) []Rule {
	t.Helper()
	rules, err := f.Missing(context.Background(), tool, p)
	if err != nil {
		t.Fatal(err)
	}
	for _, r := range rules {
		if err := f.Add(context.Background(), r); err != nil {
			t.Fatal(err)
		}
	}
	return rules
}

func TestUFW(t *testing.T) {
	ctx := context.Background()
	const show, add, del = "ufw show added", "ufw allow 443/tcp comment nasnet-setup", "ufw delete allow 443/tcp"
	h := &fakeHost{answers: map[string]string{show: "Added user rules (see 'ufw status' for running firewall):\nufw allow 22/tcp\nufw allow 443/udp\n", add: "Rule added\nRule added (v6)\n", del: "Rule deleted\n"}}
	f := NewFirewall(h.run)
	want := []Rule{{Tool: ToolUFW, Port: p443}}
	if got := open(t, f, ToolUFW, p443); !slices.Equal(got, want) || !h.did(add) {
		t.Fatalf("added %v; ran %q", got, h.ran)
	}
	h.answers[show] += "ufw allow 443/tcp comment 'nasnet-setup'\n"
	if got := open(t, f, ToolUFW, p443); got != nil {
		t.Fatalf("added twice: %v", got)
	}
	if err := f.Remove(ctx, want[0]); err != nil || !h.did(del) {
		t.Fatalf("err %v; ran %q", err, h.ran)
	}

	// Rules of somebody else's are neither counted as ours nor deleted.
	for _, rule := range []string{"ufw allow 443/tcp", "ufw limit 443/tcp comment 'web'", "ufw allow log 443/tcp", "ufw allow 443"} {
		h.ran, h.answers[show] = nil, rule+"\n"
		if got := open(t, f, ToolUFW, p443); got != nil {
			t.Errorf("%s counted as ours: %v", rule, got)
		}
		if err := f.Remove(ctx, want[0]); err != nil || h.did(del) {
			t.Errorf("%s was deleted, err %v", rule, err)
		}
	}
	// Gone already, by hand.
	h.ran, h.answers[show] = nil, "(None)\n"
	if err := f.Remove(ctx, want[0]); err != nil || h.did(del) {
		t.Errorf("err %v; ran %q", err, h.ran)
	}
}

var hop = Port{Number: 20000, Proto: "udp", Last: 30000}

// ufw goes by the first rule that fits.
func TestWhatUFWSaysAboutAPort(t *testing.T) {
	const open, closed, denied = "open", "closed", "denied"
	cases := []struct {
		rules string
		port  Port
		want  string
	}{
		{"ufw deny 443/tcp", p443, denied},
		{"ufw reject 443/tcp comment 'keep out'", p443, denied},
		{"ufw deny log 443", p443, denied},
		{"ufw deny 400:500/tcp", p443, denied},
		{"ufw deny 80,443/tcp", p443, denied},
		{"ufw deny in on eth0 to any port 443 proto tcp", p443, denied},
		{"ufw deny in on eth0", p443, denied},
		{"ufw deny 443/tcp\nufw allow 443", p443, denied},
		{"ufw deny 25000/udp", hop, denied},
		{"ufw deny 443/udp", p443, closed},
		{"ufw deny out 443/tcp", p443, closed},
		{"ufw route deny in on eth0", p443, closed},
		{"ufw deny from 198.51.100.7", p443, closed},
		{"ufw deny from 198.51.100.7 to any port 443 proto tcp", p443, closed},
		{"ufw deny from any port 443 proto tcp", p443, closed},
		{"ufw deny OpenSSH", p443, closed},
		{"ufw allow 443\nufw deny 443/tcp", p443, open},
		{"ufw limit 80,443/tcp", p443, open},
		{"ufw allow 20000:30000/udp", hop, open},
		{"ufw allow 1:65535/udp", hop, open},
		{"ufw allow 20000:25000/udp", hop, closed},
		{"ufw allow in on tun0 to any port 443 proto tcp", p443, closed},
		{"ufw allow from 192.168.1.0/24 to any port 443 proto tcp", p443, closed},
		{"ufw allow to 10.0.0.5 port 443 proto tcp", p443, closed},
		{"ufw allow 'Nginx Full'", p443, closed},
		{"(None)", p443, closed},
	}
	for _, c := range cases {
		h := &fakeHost{answers: map[string]string{"ufw show added": c.rules + "\n"}}
		rules, err := NewFirewall(h.run).Missing(context.Background(), ToolUFW, c.port)
		got := closed
		switch {
		case errors.Is(err, ErrDenied):
			got = denied
		case err != nil:
			t.Errorf("%s: %v", c.rules, err)
		case len(rules) == 0:
			got = open
		}
		if got != c.want {
			t.Errorf("%q: %s is %s, want %s", c.rules, c.port, got, c.want)
		}
	}
}

func TestPortRanges(t *testing.T) {
	ctx := context.Background()
	rule := `{"nftables":[{"rule":{"family":"inet","table":"filter","chain":"input","handle":9,"comment":"nasnet-setup 20000-30000/udp","expr":[]}}]}`
	cases := []struct {
		tool     Tool
		answers  map[string]string
		add, del string
		after    [2]string // what the tool answers once the rule is there
	}{
		{ToolUFW, map[string]string{"ufw show added": "(None)\n"},
			"ufw allow 20000:30000/udp comment nasnet-setup", "ufw delete allow 20000:30000/udp",
			[2]string{"ufw show added", "ufw allow 20000:30000/udp comment 'nasnet-setup'\n"}},
		{ToolNftables, map[string]string{"nft -j -a list chains": fmt.Sprintf(chainsJSON, "drop"), listInput: `{"nftables":[]}`, "nft -j -a list chain inet nasnet in": `{"nftables":[]}`},
			`insert rule inet filter input udp dport 20000-30000 accept comment "nasnet-setup 20000-30000/udp"`, "nft delete rule inet filter input handle 9",
			[2]string{listInput, rule}},
	}
	for _, c := range cases {
		h := &fakeHost{answers: c.answers}
		h.answers[c.add], h.answers[c.del] = "", ""
		f := NewFirewall(h.run)
		want := []Rule{{Tool: c.tool, Port: hop}}
		if got := open(t, f, c.tool, hop); !slices.Equal(got, want) || !h.did(c.add) {
			t.Errorf("%s: added %v; ran %q", c.tool, got, h.ran)
		}
		h.answers[c.after[0]] = c.after[1]
		if got := open(t, f, c.tool, hop); got != nil {
			t.Errorf("%s: added twice: %v", c.tool, got)
		}
		if err := f.Remove(ctx, want[0]); err != nil || !h.did(c.del) {
			t.Errorf("%s: err %v; ran %q", c.tool, err, h.ran)
		}
	}
}

// fakeFirewalld keeps the two sets of rules a real one has.
type fakeFirewalld struct{ saved, running bool }

func (h *fakeFirewalld) run(_ context.Context, _, name string, args ...string) (string, error) {
	set := &h.running
	if args[0] == "--permanent" {
		set, args = &h.saved, args[1:]
	}
	switch args[0] {
	case "--list-rich-rules":
		return "", nil
	case "--query-port=443/tcp":
		if !*set {
			return "no\n", errors.New("exit status 1")
		}
		return "yes\n", nil
	case "--add-port=443/tcp":
		*set = true
	case "--remove-port=443/tcp":
		*set = false
	default:
		return "", fmt.Errorf("%s %q isn't expected", name, args)
	}
	return "success\n", nil
}

func TestFirewalld(t *testing.T) {
	saved, running := Rule{ToolFirewalld, p443, true}, Rule{ToolFirewalld, p443, false}
	cases := []struct {
		name   string
		before fakeFirewalld
		added  []Rule
		after  fakeFirewalld
	}{
		{"closed", fakeFirewalld{}, []Rule{saved, running}, fakeFirewalld{}},
		{"open already", fakeFirewalld{true, true}, nil, fakeFirewalld{true, true}},
		{"somebody opened it until the next reload", fakeFirewalld{false, true}, []Rule{saved}, fakeFirewalld{false, true}},
		{"somebody saved it without a reload", fakeFirewalld{true, false}, []Rule{running}, fakeFirewalld{true, true}},
	}
	for _, c := range cases {
		h := c.before
		f := NewFirewall(h.run)
		if got := open(t, f, ToolFirewalld, p443); !slices.Equal(got, c.added) || h != (fakeFirewalld{true, true}) {
			t.Errorf("%s: added %v, now %+v", c.name, got, h)
		}
		for range 2 { // the second time there is nothing left to do
			for _, r := range c.added {
				if err := f.Remove(context.Background(), r); err != nil {
					t.Errorf("%s: %v", c.name, err)
				}
			}
			if h != c.after {
				t.Errorf("%s: taken back to %+v, want %+v", c.name, h, c.after)
			}
		}
	}
	off := NewFirewall(func(context.Context, string, string, ...string) (string, error) {
		return "FirewallD is not running", errors.New("exit status 252")
	})
	if err := off.Remove(context.Background(), saved); err == nil {
		t.Error("a rule that couldn't be looked up counts as gone")
	}
}

func TestWhatFirewalldSaysAboutAPort(t *testing.T) {
	const deny = `rule family="ipv4" port port="443" protocol="tcp" drop`
	cases := []struct {
		rich, ports string
		port        Port
		want        error
	}{
		{deny, "", p443, ErrDenied},
		{`rule port port="400-500" protocol="tcp" reject type="tcp-reset"`, "", p443, ErrDenied},
		{`rule port port="25000" protocol="udp" drop`, "", hop, ErrDenied},
		{`rule port port="443" protocol="udp" drop`, "", p443, nil},
		{`rule port port="443" protocol="tcp" accept`, "", p443, nil},
		{`rule family="ipv4" source address="198.51.100.7" port port="443" protocol="tcp" drop`, "", p443, nil},
		// It would make one range of the two, and closing ours would close theirs.
		{"", "22/tcp 20000-25000/udp", hop, ErrPartlyOpen},
		{"", "22/tcp 20000-25000/tcp", hop, nil},
	}
	for _, c := range cases {
		for _, saved := range []bool{true, false} {
			f := NewFirewall(func(_ context.Context, _, _ string, args ...string) (string, error) {
				switch here := (args[0] == "--permanent") == saved; {
				case strings.HasPrefix(args[len(args)-1], "--query-port="):
					return "no\n", errors.New("exit status 1")
				case !here:
					return "\n", nil
				case args[len(args)-1] == "--list-rich-rules":
					return c.rich + "\n", nil
				}
				return c.ports + "\n", nil
			})
			if rules, err := f.Missing(context.Background(), ToolFirewalld, c.port); !errors.Is(err, c.want) || (err == nil) != (len(rules) == 2) {
				t.Errorf("%s %s, saved %v: %v, %v", c.rich, c.ports, saved, rules, err)
			}
		}
	}
}

func TestWhatNftablesSaysAboutAPort(t *testing.T) {
	const (
		tcp443 = `{"match":{"op":"==","left":{"payload":{"protocol":"tcp","field":"dport"}},"right":443}}`
		fresh  = `{"match":{"op":"in","left":{"ct":{"key":"state"}},"right":["new"]}}`
		eth0   = `{"match":{"op":"==","left":{"meta":{"key":"iifname"}},"right":"eth0"}}`
		sender = `{"match":{"op":"==","left":{"payload":{"protocol":"ip","field":"saddr"}},"right":"198.51.100.7"}}`
		count  = `{"counter":{"packets":1,"bytes":2}}`
		drop   = `{"drop":null}`
		accept = `{"accept":null}`
	)
	udp := func(right string) string {
		return `{"match":{"op":"==","left":{"payload":{"protocol":"udp","field":"dport"}},"right":` + right + `}}`
	}
	both := `{"match":{"op":"==","left":{"meta":{"key":"l4proto"}},"right":{"set":["tcp","udp"]}}},{"match":{"op":"==","left":{"payload":{"protocol":"th","field":"dport"}},"right":{"set":[80,443]}}}`
	cases := []struct {
		name string
		port Port
		want string
		expr []string
	}{
		{"drops it", p443, "denied", []string{tcp443 + "," + count + "," + drop}},
		{"rejects it", p443, "denied", []string{fresh + "," + tcp443 + `,{"reject":{"type":"tcp reset"}}`}},
		{"drops it on one interface", p443, "denied", []string{eth0 + "," + tcp443 + "," + drop}},
		{"drops a set for both protocols", p443, "denied", []string{both + "," + drop}},
		{"drops a part", hop, "denied", []string{udp(`{"set":[{"range":[25000,40000]}]}`) + "," + drop}},
		{"drops it after it is let in", p443, "open", []string{tcp443 + "," + accept, tcp443 + "," + drop}},
		{"lets in a range", hop, "open", []string{udp(`{"range":[20000,40000]}`) + "," + accept}},
		{"lets in a part", hop, "closed", []string{udp(`{"range":[20000,25000]}`) + "," + accept}},
		{"lets it in on one interface", p443, "closed", []string{eth0 + "," + tcp443 + "," + accept}},
		{"drops one sender", p443, "closed", []string{sender + "," + tcp443 + "," + drop}},
		{"drops the other protocol", p443, "closed", []string{udp("443") + "," + drop}},
		{"drops everything at the end", p443, "closed", []string{count + "," + drop}},
		{"drops all other ports", p443, "closed", []string{strings.Replace(tcp443, "==", "!=", 1) + "," + drop}},
	}
	for _, c := range cases {
		var rules []string
		for _, e := range c.expr {
			rules = append(rules, `{"rule":{"expr":[`+e+`]}}`)
		}
		h := &fakeHost{answers: map[string]string{
			"nft -j -a list chains": fmt.Sprintf(chainsJSON, "drop"),
			listInput:               `{"nftables":[` + strings.Join(rules, ",") + `]}`,
		}}
		missing, err := NewFirewall(h.run).Missing(context.Background(), ToolNftables, c.port)
		got := "closed"
		switch {
		case errors.Is(err, ErrDenied):
			got = "denied"
		case err != nil:
			t.Errorf("%s: %v", c.name, err)
		case len(missing) == 0:
			got = "open"
		}
		if got != c.want {
			t.Errorf("%s: %s is %s, want %s", c.name, c.port, got, c.want)
		}
	}
}

func TestNftables(t *testing.T) {
	ctx := context.Background()
	insert := `insert rule inet filter input tcp dport 443 accept comment "nasnet-setup 443/tcp"`
	h := &fakeHost{answers: map[string]string{
		"nft -j -a list chains": fmt.Sprintf(chainsJSON, "drop"),
		listInput:               `{"nftables":[]}`,
		insert:                  "",
	}}
	f := NewFirewall(h.run)
	want := []Rule{{Tool: ToolNftables, Port: p443}}
	if got := open(t, f, ToolNftables, p443); !slices.Equal(got, want) || !h.did(insert) {
		t.Fatalf("added %v; ran %q", got, h.ran)
	}
	h.answers[listInput] = `{"nftables":[{"rule":{"family":"inet","table":"filter","chain":"input","handle":9,"comment":"nasnet-setup 443/tcp","expr":[]}}]}`
	h.answers["nft delete rule inet filter input handle 9"] = ""
	if got := open(t, f, ToolNftables, p443); got != nil {
		t.Fatalf("added it twice: %v", got)
	}
	h.answers["nft -j -a list chain inet nasnet in"] = `{"nftables":[]}`
	if err := f.Remove(ctx, want[0]); err != nil || !h.did("nft delete rule inet filter input handle 9") {
		t.Fatalf("err %v; ran %q", err, h.ran)
	}
}

// shell runs a line with tools that write down what they were asked.
func shell(t *testing.T, line string, tools map[string]string) string {
	t.Helper()
	dir := t.TempDir()
	for name, body := range tools {
		body = "#!/bin/sh\necho \"" + name + " $*\" >> " + dir + "/did\n" + body
		if err := os.WriteFile(filepath.Join(dir, name), []byte(body), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	cmd := exec.Command("sh", "-c", line)
	cmd.Env = []string{"PATH=" + dir + ":/usr/bin:/bin"}
	if out, err := cmd.CombinedOutput(); err != nil && len(out) > 0 {
		t.Fatalf("%s: %v: %s", line, err, out)
	}
	did, _ := os.ReadFile(filepath.Join(dir, "did"))
	return string(did)
}

func TestTakeBack(t *testing.T) {
	const ruleset = "table inet filter { # handle 1\n\tchain input { # handle 2\n\t\ttcp dport 443 accept comment \"%s 443/tcp\" # handle 9\n\t}\n}\n"
	ufw := func(comment string) string {
		return "[ \"$1\" = show ] && echo \"ufw allow 443/tcp" + comment + "\"; true"
	}
	nft := func(owner string) string {
		return "[ \"$1\" = -f ] && cat >> \"$(dirname \"$0\")/did\" || printf '" + strings.ReplaceAll(fmt.Sprintf(ruleset, owner), "\n", "\\n") + "'"
	}
	for _, c := range []struct {
		name  string
		rule  Rule
		tools map[string]string
		does  string
		want  bool
	}{
		{"ufw", Rule{Tool: ToolUFW, Port: p443}, map[string]string{"ufw": ufw(" comment 'nasnet-setup'")}, "ufw delete allow 443/tcp", true},
		{"somebody else's in ufw", Rule{Tool: ToolUFW, Port: p443}, map[string]string{"ufw": ufw("")}, "delete", false},
		{"firewalld", Rule{Tool: ToolFirewalld, Port: p443, Saved: true}, map[string]string{"firewall-cmd": ""}, "firewall-cmd --permanent --remove-port=443/tcp", true},
		{"nftables", Rule{Tool: ToolNftables, Port: p443}, map[string]string{"nft": nft("nasnet-setup")}, "delete rule inet filter input handle 9", true},
		{"somebody else's in nftables", Rule{Tool: ToolNftables, Port: p443}, map[string]string{"nft": nft("web")}, "delete", false},
		{"no firewall", Rule{Tool: ToolNone, Port: p443}, nil, "delete", false},
	} {
		if did := shell(t, c.rule.TakeBack(), c.tools); strings.Contains(did, c.does) != c.want {
			t.Errorf("%s: did %q", c.name, did)
		}
	}
}

func TestAtBoot(t *testing.T) {
	h := &fakeHost{answers: map[string]string{"nft -j -a list chains": fmt.Sprintf(chainsJSON, "drop")}}
	f := NewFirewall(h.run)
	script, err := f.AtBoot(context.Background(), []Rule{{Tool: ToolNftables, Port: p443}, {Tool: ToolUFW, Port: p443}})
	if err != nil {
		t.Fatal(err)
	}
	const rule = `insert rule inet filter input tcp dport 443 accept comment "nasnet-setup 443/tcp"`
	for _, there := range []bool{false, true} {
		has := ""
		if there {
			has = `echo 'tcp dport 443 accept comment "nasnet-setup 443/tcp"'`
		}
		did := shell(t, script, map[string]string{"nft": `[ "$1" = -f ] && cat >> "$(dirname "$0")/did" || { ` + has + `
true; }`})
		if strings.Contains(did, rule) == there {
			t.Errorf("the rule is there: %v, did %q", there, did)
		}
	}
	if script, err := f.AtBoot(context.Background(), []Rule{{Tool: ToolUFW, Port: p443}}); script != "" || err != nil {
		t.Errorf("ufw keeps its own rules, got %q, %v", script, err)
	}
}

func TestRuleInJSON(t *testing.T) {
	want := Rule{ToolFirewalld, p443, true}
	b, err := json.Marshal(want)
	if err != nil || string(b) != `{"tool":"firewalld","port":"443/tcp","saved":true}` {
		t.Fatalf("%s, %v", b, err)
	}
	var got Rule
	if err := json.Unmarshal(b, &got); err != nil || got != want {
		t.Fatalf("%+v, %v", got, err)
	}
	ranged := Rule{Tool: ToolUFW, Port: hop}
	if b, err = json.Marshal(ranged); err != nil || string(b) != `{"tool":"ufw","port":"20000-30000/udp"}` {
		t.Fatalf("%s, %v", b, err)
	}
	if err := json.Unmarshal(b, &got); err != nil || got.Port != hop {
		t.Fatalf("%+v, %v", got, err)
	}
	var one Port
	if err := one.UnmarshalText([]byte("443-443/tcp")); err != nil || one != p443 {
		t.Fatalf("%+v, %v", one, err)
	}
	for _, bad := range []string{"", "443", "0/tcp", "70000/udp", "443/icmp", "x/tcp", "500-400/tcp", "1-/tcp", "1-70000/tcp"} {
		if err := new(Port).UnmarshalText([]byte(bad)); err == nil {
			t.Errorf("%q was taken for a port", bad)
		}
	}
}

func TestCounter(t *testing.T) {
	ctx := context.Background()
	const list, drop = "nft -j list table inet nasnet_setup", "nft delete table inet nasnet_setup"
	count := func(n int) string {
		return fmt.Sprintf(`{"nftables":[{"rule":{"expr":[{"match":{}},{"return":null}]}},{"rule":{"expr":[{"match":{}},{"counter":{"packets":%d,"bytes":1}}]}}]}`, n)
	}
	h := &fakeHost{answers: map[string]string{list: count(3), drop: ""}}
	run := func(ctx context.Context, stdin, name string, args ...string) (string, error) {
		if stdin != "" {
			h.ran = append(h.ran, "script")
			if !strings.Contains(stdin, "tcp dport 443 counter") || !strings.Contains(stdin, "table inet nasnet_setup") {
				t.Errorf("script %q", stdin)
			}
			return "", nil
		}
		return h.run(ctx, stdin, name, args...)
	}
	c := NewCounter(run)
	if n := c.Packets(ctx, p443); n != 3 {
		t.Fatalf("packets = %d", n)
	}
	h.answers[list] = count(7)
	if n := c.Packets(ctx, p443); n != 7 {
		t.Fatalf("packets = %d", n)
	}
	scripts := 0
	for _, r := range h.ran {
		if r == "script" {
			scripts++
		}
	}
	if scripts != 1 {
		t.Fatalf("the counter was restarted: %q", h.ran)
	}
	c.Stop()
	if !h.did(drop) {
		t.Fatal("the counter was left behind")
	}

	// Nobody asks any more: it goes on its own.
	h.ran = nil
	idle := NewCounter(run)
	idle.idle = 20 * time.Millisecond
	idle.Packets(ctx, p443)
	time.Sleep(200 * time.Millisecond)
	idle.mu.Lock()
	on := idle.on
	idle.mu.Unlock()
	if on || !h.did(drop) {
		t.Fatal("an idle counter was left behind")
	}

	if n := NewCounter((&fakeHost{}).run).Packets(ctx, p443); n != -1 {
		t.Fatalf("no nft, but packets = %d", n)
	}
}

func TestHolderReadsProc(t *testing.T) {
	proc := t.TempDir()
	for _, d := range []string{"net", "812/fd"} {
		if err := os.MkdirAll(filepath.Join(proc, d), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	head := "  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode\n"
	row := func(port int, st, inode string) string {
		return fmt.Sprintf("   0: 00000000:%04X 00000000:0000 %s 00000000:00000000 00:00000000 00000000     0        0 %s 1\n", port, st, inode)
	}
	files := map[string]string{
		"net/tcp":  head + row(443, "0A", "5501") + row(8443, "01", "5502"),
		"net/udp":  head + row(51820, "07", "5503"),
		"812/comm": "nginx\n",
	}
	for name, body := range files {
		if err := os.WriteFile(filepath.Join(proc, name), []byte(body), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.Symlink("socket:[5501]", filepath.Join(proc, "812/fd/6")); err != nil {
		t.Fatal(err)
	}
	s := &Ports{Proc: proc}
	if name, held := s.Holder(p443); !held || name != "nginx" {
		t.Fatalf("443: %q, %v", name, held)
	}
	if name, held := s.Holder(Port{Number: 51820, Proto: "udp"}); !held || name != "" {
		t.Fatalf("51820/udp: %q, %v", name, held)
	}
	if _, held := s.Holder(Port{Number: 400, Proto: "tcp", Last: 500}); !held {
		t.Error("a range with a listener in it looks free")
	}
	if _, held := s.Holder(Port{Number: 8000, Proto: "tcp", Last: 9000}); held {
		t.Error("a range without a listener looks taken")
	}
	// 8443 is only the near end of a connection, so it is free to listen on.
	if len(s.sockets(Port{Number: 8443, Proto: "tcp"}, "")) != 0 {
		t.Fatal("a connection counted as a listener")
	}
}

func TestHolderTriesThePort(t *testing.T) {
	l, err := net.Listen("tcp", ":0")
	if err != nil {
		t.Fatal(err)
	}
	p := Port{Number: l.Addr().(*net.TCPAddr).Port, Proto: "tcp"}
	s := &Ports{Proc: t.TempDir()}
	if _, held := s.Holder(p); !held {
		t.Error("a listening port looks free")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	if err := s.Answers(ctx, p, ""); err != nil {
		t.Errorf("answer: %v", err)
	}
	l.Close()
	if _, held := s.Holder(p); held {
		t.Error("a free port looks taken")
	}
	short, stop := context.WithTimeout(context.Background(), 50*time.Millisecond)
	defer stop()
	if err := s.Answers(short, p, ""); err == nil {
		t.Error("a closed port answered")
	}
}
