// SPDX-License-Identifier: AGPL-3.0-or-later

package agentops

import (
	"context"
	"fmt"
	"math/rand/v2"
	"net"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/nasnet-community/nasnet-panel-linux/internal/remotenodes/model"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/agent"
	pb "github.com/nasnet-community/nasnet-panel-linux/pkg/agent/pb"
)

// A Reality target is a site the node borrows the start of every TLS
// handshake from, as Xray's REALITY does. It has to be reachable from the node
// itself, answer with TLS 1.3 and an X25519 key exchange, and keep its handshake
// small: REALITY reads at most 8 KB of it. Only the node can say, so the
// checks run there, through the agent.

// maxHandshakeBytes is what REALITY reads of the target's side of the
// handshake. The agent refuses a single record over it and only warns about
// a handshake that adds up to more, which is the one that breaks a link when
// it reconnects, so over it counts as failing here.
const maxHandshakeBytes = 8192

// probeTimeout is how long the node may take to connect to and shake hands
// with one target; the call is given a little more.
const probeTimeout = 6 * time.Second

// HandshakeCheck is what the node found out about one target. The fields are
// the API's, which the page reads.
type HandshakeCheck struct {
	OK             bool   `json:"ok"`
	TLS13          bool   `json:"tls13"`
	X25519         bool   `json:"x25519"`
	HandshakeBytes int    `json:"handshakeBytes"` // the target's side of the handshake
	LatencyMs      int    `json:"latencyMs"`
	Error          string `json:"error"` // why it won't do, in a sentence; empty when it will
	// H2 and CertOK are what a target the plugin picks itself also needs: a
	// site that speaks h2, as REALITY's own guide asks, with a certificate
	// valid for the name, which is what a prober handed to it sees. A target
	// a person types only needs OK.
	H2     bool `json:"h2"`
	CertOK bool `json:"certOk"`
}

// Picked is whether the plugin would pick the target itself.
func (h HandshakeCheck) Picked() bool { return h.OK && h.H2 && h.CertOK }

// TargetResult is the check of one candidate.
type TargetResult struct {
	Target string // host:port
	Check  HandshakeCheck
}

// TargetChoice is the candidates checked, in the order they were given, and the
// one that is best: working, then the smallest handshake, then the quickest.
// Best is empty when none works.
type TargetChoice struct {
	Best    string
	Results []TargetResult
}

// NoTargetError is every target tried and none that works from the node.
type NoTargetError struct{ Results []TargetResult }

func (e *NoTargetError) Error() string {
	if len(e.Results) == 1 {
		return sentence(fmt.Sprintf("The site %s doesn't work as a Reality target from this server: %s", e.Results[0].Target, lowerFirst(e.Results[0].Check.Error)))
	}
	return fmt.Sprintf("None of the %d sites tried works as a Reality target from this server.", len(e.Results))
}
func (e *NoTargetError) Is(target error) bool { return target == ErrNoTarget }

// Failed says what the node found, for a page that words it: the one target
// that was asked for and why the node can't use it, or with several results (the
// node chose among sites) no single target and how many were tried.
func (e *NoTargetError) Failed() (target, reason string, tried int) {
	if len(e.Results) == 1 {
		return e.Results[0].Target, e.Results[0].Check.Error, 0
	}
	return "", "", len(e.Results)
}

func lowerFirst(s string) string {
	if s != "" && s[0] >= 'A' && s[0] <= 'Z' {
		return string(s[0]+'a'-'A') + s[1:]
	}
	return s
}

// DefaultTargets are the sites to choose from when no one names one: popular
// Iranian sites (iran_sites.txt), in the order of the file. A choice tries a
// random handful of them (defaultSample). Iranian ones, because a node or
// router in Iran keeps reaching them when international traffic is cut, and
// REALITY reaches its target on every connection. They are candidates, not a
// promise: whether one works is for the node to say.
func DefaultTargets() []string { return IranSites() }

// maxCandidates is how many targets one choice looks at.
const maxCandidates = 16

// defaultSample is maxCandidates of DefaultTargets, in random order, so that
// nodes and routers spread over the list instead of all taking the same site.
func defaultSample(rnd *rand.Rand) []string {
	list := DefaultTargets()
	shuffle(rnd, list)
	if len(list) > maxCandidates {
		list = list[:maxCandidates]
	}
	return list
}

// parseTarget reads host or host:port, with 443 for the port, and returns the
// target as host:port.
func parseTarget(s string) (host string, port int, err error) {
	s = strings.TrimSpace(s)
	if strings.Contains(s, "://") || strings.ContainsAny(s, "/ \t") {
		return "", 0, &model.InvalidError{Msg: fmt.Sprintf("%q isn't a host and port: write it like www.example.com:443", s)}
	}
	hostPart, portPart, err := net.SplitHostPort(s)
	if err != nil {
		hostPart, portPart = strings.Trim(s, "[]"), "443" // no port given
	}
	if hostPart, err = model.CleanHost(hostPart); err != nil {
		return "", 0, err
	}
	if port, err = strconv.Atoi(portPart); err != nil {
		return "", 0, &model.InvalidError{Msg: fmt.Sprintf("%q has no valid port", s)}
	}
	if err := model.ValidPort(port); err != nil {
		return "", 0, err
	}
	return hostPart, port, nil
}

// prober runs the check of a target somewhere: on a node, through its agent,
// or on the router itself.
type prober struct {
	// who ran it, for the messages: "node" or "router".
	who   string
	probe func(context.Context, *pb.RealityDestProbeRequest) (*pb.RealityDestProbeResponse, error)
	// failed words what stopped a check.
	failed func(error) error
}

func agentProber(c *agent.Client) prober {
	return prober{who: "node", probe: c.ProbeRealityDest, failed: func(err error) error { return probeFailure(err, c) }}
}

// LocalProbe is the check of a Reality target run on this machine, with the
// agent's request and answer: the router's own entry reaches its target from
// here, so here is where the check has to run.
type LocalProbe func(context.Context, *pb.RealityDestProbeRequest) (*pb.RealityDestProbeResponse, error)

func localProber(probe LocalProbe) prober {
	return prober{who: "router", probe: probe, failed: func(err error) error {
		if ctxDone(err) {
			return err
		}
		return &opError{msg: sentence("The router couldn't check the target: " + err.Error()), cause: err}
	}}
}

// CheckTarget has the node try one target: connect to it, shake hands the way
// a client would, and judge what comes back. What is wrong with the target is
// in the result; an error is for what stopped the check, such as a target that
// isn't written as host:port, or an agent too old to run it.
func (e *Env) CheckTarget(ctx context.Context, c *agent.Client, target string) (HandshakeCheck, error) {
	return checkOne(ctx, agentProber(c), target)
}

// CheckTargetHere is CheckTarget for the router's own entry: the same check,
// judged the same way, run by probe on this machine.
func CheckTargetHere(ctx context.Context, probe LocalProbe, target string) (HandshakeCheck, error) {
	return checkOne(ctx, localProber(probe), target)
}

// CheckTargetAs is CheckTarget with the name in the hello given, which a
// target written as an address needs: the node's own check of a target it
// found, whose name is the SNI.
func (e *Env) CheckTargetAs(ctx context.Context, c *agent.Client, target, sni string) (_ HandshakeCheck, err error) {
	defer func() { err = ctxErr(ctx, err) }()
	host, port, err := parseTarget(target)
	if err != nil {
		return HandshakeCheck{}, err
	}
	if sni == "" {
		return checkTarget(ctx, agentProber(c), host, port)
	}
	return checkNamed(ctx, agentProber(c), net.JoinHostPort(host, strconv.Itoa(port)), sni)
}

func checkOne(ctx context.Context, p prober, target string) (_ HandshakeCheck, err error) {
	defer func() { err = ctxErr(ctx, err) }()
	host, port, err := parseTarget(target)
	if err != nil {
		return HandshakeCheck{}, err
	}
	return checkTarget(ctx, p, host, port)
}

func checkTarget(ctx context.Context, p prober, host string, port int) (HandshakeCheck, error) {
	// the name in the hello is the host's, which an address can't be
	sni := host
	if net.ParseIP(host) != nil {
		sni = ""
	}
	return checkNamed(ctx, p, net.JoinHostPort(host, strconv.Itoa(port)), sni)
}

// checkNamed has p check dest with sni as the name in the hello.
func checkNamed(ctx context.Context, p prober, dest, sni string) (HandshakeCheck, error) {
	ctx, cancel := context.WithTimeout(ctx, probeTimeout+6*time.Second)
	defer cancel()
	resp, err := p.probe(ctx, &pb.RealityDestProbeRequest{
		Dest:        dest,
		ServerNames: []string{sni},
		TimeoutMs:   int32(probeTimeout / time.Millisecond),
	})
	if err != nil {
		return HandshakeCheck{}, p.failed(err)
	}
	if resp == nil || len(resp.Checks) != 1 {
		return HandshakeCheck{}, &opError{msg: fmt.Sprintf("The %s's check of the target didn't come back with an answer.", p.who), cause: nil}
	}
	return handshakeCheck(resp.Checks[0]), nil
}

func probeFailure(err error, c *agent.Client) error {
	if down := linkDown(err, c); down != nil && !ctxDone(err) {
		return down
	}
	switch {
	case ctxDone(err):
		return err
	case agent.IsUnimplemented(err):
		return newErr(ErrAgentOutdated, err, "This node's agent is too old to check Reality targets. Update the agent first.")
	}
	return &opError{msg: sentence("The node couldn't check the target: " + statusMessage(err)), cause: err}
}

// handshakeCheck is what the agent found, as the page reads it. What is wrong
// is said in the plain words below, except for what the node couldn't do at
// all (connect, shake hands), where its own words say more.
func handshakeCheck(c *pb.RealityDestCheck) HandshakeCheck {
	h := HandshakeCheck{
		OK:             c.Ok,
		TLS13:          c.TlsVersion == "TLS 1.3",
		X25519:         c.KeyShare == "X25519" || c.KeyShare == "X25519MLKEM768",
		HandshakeBytes: int(c.FlightBytes),
		LatencyMs:      int(c.HandshakeMs),
		H2:             c.Alpn == "h2",
		CertOK:         c.Ok && c.CertError == "",
	}
	if h.OK && h.HandshakeBytes > maxHandshakeBytes {
		h.OK = false
		h.Error = fmt.Sprintf("Its side of the handshake is %d bytes, and Xray reads at most 8 KB of it. A site with a smaller certificate would do.", h.HandshakeBytes)
	}
	if !h.OK && h.Error == "" {
		h.Error = explainCheck(c)
	}
	return h
}

var checkReasons = map[string]string{
	"hello_retry_request": "It asks for the key exchange to start over, which Xray can't follow.",
	"tls_version":         "It doesn't use TLS 1.3.",
	"cipher_suite":        "It chose a cipher suite that Xray can't mirror.",
	"key_share":           "It doesn't use the X25519 key exchange.",
	"no_ccs":              "Its handshake isn't laid out the way Xray needs.",
	"record_version":      "Its handshake isn't laid out the way Xray needs.",
	"unexpected_record":   "Its handshake isn't laid out the way Xray needs.",
	"record_too_large":    "Its handshake has records over 8 KB, which Xray can't read.",
	"no_response":         "It doesn't answer the handshake.",
}

func explainCheck(c *pb.RealityDestCheck) string {
	if text, ok := checkReasons[c.Reason]; ok {
		return text
	}
	if c.Message != "" {
		return sentence(c.Message)
	}
	return "The node couldn't use it."
}

// ProbeTargets has the node check each candidate, a few at a time, and picks
// the best of them. Candidates are host or host:port, with 443 for the port;
// none given means a random handful of DefaultTargets. A target that doesn't work isn't an error:
// it is a result that says why. An error is for what stopped the checks.
func (e *Env) ProbeTargets(ctx context.Context, c *agent.Client, candidates []string) (TargetChoice, error) {
	return probeTargets(ctx, agentProber(c), candidates)
}

// ProbeTargetsHere is ProbeTargets for the router's own entry, run by probe
// on this machine.
func ProbeTargetsHere(ctx context.Context, probe LocalProbe, candidates []string) (TargetChoice, error) {
	return probeTargets(ctx, localProber(probe), candidates)
}

func probeTargets(ctx context.Context, p prober, candidates []string) (_ TargetChoice, err error) {
	defer func() { err = ctxErr(ctx, err) }()
	if len(candidates) == 0 {
		candidates = defaultSample(nil)
	}
	type cand struct {
		host   string
		port   int
		target string
	}
	var list []cand
	seen := map[string]bool{}
	for _, s := range candidates {
		host, port, err := parseTarget(s)
		if err != nil {
			return TargetChoice{}, err
		}
		t := net.JoinHostPort(host, strconv.Itoa(port))
		if !seen[t] {
			seen[t] = true
			list = append(list, cand{host, port, t})
		}
	}
	if len(list) > maxCandidates {
		return TargetChoice{}, &model.InvalidError{Msg: fmt.Sprintf("at most %d targets can be checked at once", maxCandidates)}
	}

	results := make([]TargetResult, len(list))
	errs := make([]error, len(list))
	slots := make(chan struct{}, 4) // the agent does the same with the names of one call
	var wg sync.WaitGroup
	for i, cd := range list {
		wg.Add(1)
		go func() {
			defer wg.Done()
			select {
			case slots <- struct{}{}:
				defer func() { <-slots }()
			case <-ctx.Done():
				errs[i] = ctx.Err()
				return
			}
			chk, err := checkTarget(ctx, p, cd.host, cd.port)
			results[i], errs[i] = TargetResult{Target: cd.target, Check: chk}, err
		}()
	}
	wg.Wait()
	for _, err := range errs {
		if err != nil {
			return TargetChoice{}, err
		}
	}

	return TargetChoice{Best: bestOf(results), Results: results}, nil
}

// bestOf is the first result, in the order given, that the plugin would pick
// itself, or else the first that works at all. The order is the preference:
// a person's, or a shuffle that spreads routers over the sites. Picking the
// smallest handshake instead would put every router on the same site.
func bestOf(results []TargetResult) string {
	for _, r := range results {
		if r.Check.Picked() {
			return r.Target
		}
	}
	for _, r := range results {
		if r.Check.OK {
			return r.Target
		}
	}
	return ""
}
