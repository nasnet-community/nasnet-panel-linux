// SPDX-License-Identifier: AGPL-3.0-or-later

package agentops

import (
	"context"
	"errors"
	"fmt"
	"math/rand/v2"
	"net"
	"net/netip"
	"slices"
	"strings"
	"time"

	"github.com/nasnet-community/nasnet-panel-linux/internal/remotenodes/model"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/agent"
	pb "github.com/nasnet-community/nasnet-panel-linux/pkg/agent/pb"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/sitename"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
)

// A node finds its own Reality target, in three stages, and stops at the first
// that gives one:
//
//  1. next to it: the sites in its own /24, which a watcher sees as the
//     node's neighbours;
//  2. in Iranian hosting ranges the plugin carries (iran_ranges.txt), a few
//     of them, shuffled for each search;
//  3. among popular Iranian sites the plugin carries (iran_sites.txt), a
//     random handful.
//
// Everything it picks is in Iran: REALITY reaches its target on every
// connection, and a node in Iran keeps reaching an Iranian site when
// international traffic is cut. An agent too old to scan starts at stage 3.

const (
	// maxRangeScans is how many of the Iranian ranges one search scans, so
	// that a search stays a minute or a few, not a sweep of the whole list.
	maxRangeScans = 4
	// scanWant is how many usable names a scan stops at: enough to choose
	// among, and to step past one that won't keep the old links.
	scanWant = 6
	// maxKeepTries is how many candidates are asked whether they keep the old
	// links working before the search gives up on keeping them: each is one
	// quick handshake, and a handful of sites that refuse a name they don't
	// host shouldn't hide one that answers it.
	maxKeepTries = maxCandidates
	// scanTimeout bounds one range's scan from here, past the agent's own
	// budget.
	scanTimeout = 230 * time.Second
)

// FindInput is what a search for a node's Reality target needs.
type FindInput struct {
	// Node's Host is where stage 1 looks.
	Node model.Node
	// Avoid are names this hub's other nodes use. One is taken only when no
	// other name passes.
	Avoid []string
	// Keep is a name the new target must also answer with an ordinary
	// handshake: the node's old one, so that links handed out with it keep
	// working. Empty for none.
	Keep string
	// Progress hears what the search is at, in a few words. Nil is fine.
	Progress func(detail string)
	// RequireScan refuses a search on an agent too old to scan, with
	// ErrAgentOutdated, where it would go straight to the popular sites: the
	// hub's own switch waits for an agent that can find a site nearby.
	RequireScan bool

	// What a test puts in the place of the real thing. Nil is the real one.
	Ranges  []IranRange
	Sites   []string
	Rand    *rand.Rand
	Resolve func(ctx context.Context, host string) ([]netip.Addr, error)
}

// Found is the target a search found.
type Found struct {
	Target string // host:port; an address when a scan found it
	SNI    string // the name in the hello; empty when it is Target's host
	Name   string // the site's name, whichever of the two holds it
	Source string // model.TargetNearby, TargetRange or TargetSite
	Range  string // the /24 a scan found it in, for the log
	Check  HandshakeCheck
}

// Detail is the found target as the step shows it.
func (f Found) Detail() string {
	host, _, _ := net.SplitHostPort(f.Target)
	switch f.Source {
	case model.TargetNearby:
		return fmt.Sprintf("%s (%s), next to this server", f.Name, host)
	case model.TargetRange:
		return fmt.Sprintf("%s (%s), in %s", f.Name, host, f.Range)
	}
	return f.Name
}

// ErrUnkept is a search that found targets, none of which answers the old
// name: taking one would break every link handed out.
var ErrUnkept = errors.New("no target found keeps the old links working")

// UnkeptError says how many targets passed but wouldn't keep the old name.
type UnkeptError struct {
	Name   string
	Passed int
}

func (e *UnkeptError) Error() string {
	return fmt.Sprintf("The node found %d sites that would do as its Reality target, but none of them answers %s, the name its links carry, so taking one would break every link it has handed out.", e.Passed, e.Name)
}
func (e *UnkeptError) Is(target error) bool { return target == ErrUnkept }

// FindTarget has the node look for a Reality target, as the comment at the top
// of this file says. A search that finds nothing is a *NoTargetError; one
// whose finds all fail Keep is an *UnkeptError.
func (e *Env) FindTarget(ctx context.Context, c *agent.Client, in FindInput) (_ Found, err error) {
	defer func() { err = ctxErr(ctx, err) }()
	f := &finder{env: e, c: c, p: agentProber(c), in: in, passed: 0}
	return f.run(ctx)
}

type finder struct {
	env    *Env
	c      *agent.Client
	p      prober
	in     FindInput
	noScan bool // the agent predates ScanRealityTargets
	passed int  // targets that passed but didn't keep the old name
}

func (f *finder) say(s string) {
	if f.in.Progress != nil {
		f.in.Progress(s)
	}
}

func (f *finder) run(ctx context.Context) (Found, error) {
	own, ok := f.ownAddr(ctx)
	var ownRange netip.Prefix
	if ok {
		ownRange = netip.PrefixFrom(own, 24).Masked()
		f.say("Looking next to this server, in " + ownRange.String())
		found, err := f.scan(ctx, ownRange, []netip.Addr{own}, model.TargetNearby)
		if err != nil || found.Target != "" {
			return found, err
		}
	}
	if f.noScan && f.in.RequireScan {
		return Found{}, newErr(ErrAgentOutdated, nil, "This node's agent is too old to look for a Reality target nearby. Update the agent first.")
	}
	if !f.noScan {
		ranges := f.in.Ranges
		if ranges == nil {
			ranges = IranRanges()
		}
		tried := 0
		for _, r := range rangeOrder(ranges, f.in.Rand) {
			if tried == maxRangeScans || f.noScan {
				break
			}
			if r.Prefix == ownRange {
				continue
			}
			tried++
			f.say("Looking in " + r.Prefix.String())
			found, err := f.scan(ctx, r.Prefix, nil, model.TargetRange)
			if err != nil || found.Target != "" {
				return found, err
			}
		}
	}
	f.say("Trying popular Iranian sites")
	return f.sites(ctx)
}

// ownAddr is the node's IPv4 address: its host, or what the host's name
// resolves to.
func (f *finder) ownAddr(ctx context.Context) (netip.Addr, bool) {
	if a, err := netip.ParseAddr(f.in.Node.Host); err == nil {
		return a.Unmap(), a.Unmap().Is4()
	}
	resolve := f.in.Resolve
	if resolve == nil {
		resolve = f.env.resolve
	}
	lctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	addrs, err := resolve(lctx, f.in.Node.Host)
	if err != nil {
		return netip.Addr{}, false
	}
	for _, a := range addrs {
		if a = a.Unmap(); a.Is4() {
			return a, true
		}
	}
	return netip.Addr{}, false
}

// scan has the node scan one range and picks from what it found. A range with
// nothing is no error; an agent too old to scan sets noScan.
func (f *finder) scan(ctx context.Context, r netip.Prefix, skip []netip.Addr, source string) (Found, error) {
	req := &pb.RealityScanRequest{Cidr: r.String(), Want: scanWant}
	for _, a := range skip {
		req.Skip = append(req.Skip, a.String())
	}
	sctx, cancel := context.WithTimeout(ctx, scanTimeout)
	resp, err := f.c.ScanRealityTargets(sctx, req)
	cancel()
	if err != nil {
		if unknownCall(err) {
			f.noScan = true
			return Found{}, nil
		}
		return Found{}, probeFailure(err, f.c)
	}
	var cands []Found
	for _, h := range resp.GetHits() {
		chk := handshakeCheck(h.GetCheck())
		if !chk.Picked() {
			continue
		}
		cands = append(cands, Found{
			Target: net.JoinHostPort(h.GetAddress(), "443"), SNI: h.GetServerName(), Name: h.GetServerName(),
			Source: source, Range: r.String(), Check: chk,
		})
	}
	f.env.log().Info("scanned for a Reality target", "range", r, "tried", resp.GetTried(), "answered", resp.GetAnswered(), "usable", len(cands))
	return f.pick(ctx, cands)
}

// sites tries a random handful of the popular Iranian sites.
func (f *finder) sites(ctx context.Context) (Found, error) {
	list := f.in.Sites
	if list == nil {
		list = defaultSample(f.in.Rand)
	} else {
		list = slices.Clone(list)
		shuffle(f.in.Rand, list)
		if len(list) > maxCandidates {
			list = list[:maxCandidates]
		}
	}
	var choice TargetChoice
	if len(list) > 0 { // an empty list is none to try, where probeTargets would take the defaults
		var err error
		if choice, err = probeTargets(ctx, f.p, list); err != nil {
			return Found{}, err
		}
	}
	var cands []Found
	for _, r := range choice.Results {
		if r.Check.Picked() {
			host, _, _ := net.SplitHostPort(r.Target)
			cands = append(cands, Found{Target: r.Target, Name: host, Source: model.TargetSite, Check: r.Check})
		}
	}
	found, err := f.pick(ctx, cands)
	if err != nil || found.Target != "" {
		return found, err
	}
	if f.passed > 0 {
		return Found{}, &UnkeptError{Name: f.in.Keep, Passed: f.passed}
	}
	return Found{}, &NoTargetError{Results: choice.Results}
}

// pick orders the candidates and takes the first that keeps the old name, if
// there is one to keep. The order: a site's own name before other names and
// those before a server's own; a name no other node uses; then, for found
// names, the smaller handshake and the quicker. Sites from the list are
// already in a random order, which is kept among equals.
func (f *finder) pick(ctx context.Context, cands []Found) (Found, error) {
	if len(cands) == 0 {
		return Found{}, nil
	}
	avoid := func(n string) int {
		if slices.Contains(f.in.Avoid, n) {
			return 1
		}
		return 0
	}
	slices.SortStableFunc(cands, func(a, b Found) int {
		if d := sitename.Class(a.Name) - sitename.Class(b.Name); d != 0 {
			return d
		}
		if d := avoid(a.Name) - avoid(b.Name); d != 0 {
			return d
		}
		if a.Source == model.TargetSite {
			return 0
		}
		if d := a.Check.HandshakeBytes - b.Check.HandshakeBytes; d != 0 {
			return d
		}
		return a.Check.LatencyMs - b.Check.LatencyMs
	})
	if f.in.Keep == "" {
		return cands[0], nil
	}
	for i, cand := range cands {
		if i == maxKeepTries {
			break
		}
		ok, err := f.keeps(ctx, cand)
		if err != nil {
			return Found{}, err
		}
		if ok {
			return cand, nil
		}
	}
	f.passed += len(cands)
	return Found{}, nil
}

// keeps is whether a candidate answers the old name with a handshake REALITY
// can take over. Its certificate won't be for that name, which is fine: a
// client with an old link is let in by REALITY and never sees it.
func (f *finder) keeps(ctx context.Context, cand Found) (bool, error) {
	if cand.Name == f.in.Keep {
		return true, nil
	}
	ctx, cancel := context.WithTimeout(ctx, probeTimeout+6*time.Second)
	defer cancel()
	resp, err := f.p.probe(ctx, &pb.RealityDestProbeRequest{
		Dest: cand.Target, ServerNames: []string{f.in.Keep}, TimeoutMs: int32(probeTimeout / time.Millisecond),
	})
	if err != nil {
		return false, f.p.failed(err)
	}
	if resp == nil || len(resp.Checks) != 1 {
		return false, nil
	}
	return handshakeCheck(resp.Checks[0]).OK, nil
}

// CanScan is whether the node's agent can look for targets nearby. It asks
// with a call the agent refuses as malformed before it does anything, which
// an agent from before the scan doesn't know at all: the hub's own switch
// waits for it without a failed job each day.
func (e *Env) CanScan(ctx context.Context, c *agent.Client) (bool, error) {
	ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	_, err := c.ScanRealityTargets(ctx, &pb.RealityScanRequest{})
	switch {
	case err == nil || status.Code(err) == codes.InvalidArgument:
		return true, nil
	case unknownCall(err):
		return false, nil
	}
	return false, ctxErr(ctx, probeFailure(err, c))
}

// unknownCall is an agent that doesn't know the call: Unimplemented over a
// direct link, "unknown method" over a reverse one.
func unknownCall(err error) bool {
	return agent.IsUnimplemented(err) || strings.Contains(err.Error(), "unknown method")
}

// FindTargetHere is the search for the router's own entry. The hub can't scan
// from the router yet, so it tries a random handful of the popular Iranian
// sites, through probe, keeping in.Keep working when it is set: the same
// stage 3 a node ends with, and the same errors.
func FindTargetHere(ctx context.Context, probe LocalProbe, in FindInput) (_ Found, err error) {
	defer func() { err = ctxErr(ctx, err) }()
	f := &finder{p: localProber(probe), in: in}
	return f.sites(ctx)
}

// resolve looks a node's name up the way the hub reaches the node: through
// the address everything bound for a node leaves from.
func (e *Env) resolve(ctx context.Context, host string) ([]netip.Addr, error) {
	r := &net.Resolver{PreferGo: true, Dial: func(ctx context.Context, network, address string) (net.Conn, error) {
		return e.dialer().DialContext(ctx, network, address)
	}}
	return r.LookupNetIP(ctx, "ip", host)
}
