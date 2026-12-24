// SPDX-License-Identifier: AGPL-3.0-or-later

package agentops

import (
	"context"
	"errors"
	"fmt"
	"math/rand/v2"
	"net"
	"net/netip"
	"strings"
	"time"

	"github.com/nasnet-community/nasnet-panel-linux/internal/remotenodes/model"
	"github.com/nasnet-community/nasnet-panel-linux/internal/sitefinder"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/agent"
	pb "github.com/nasnet-community/nasnet-panel-linux/pkg/agent/pb"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
)

// A node finds its own Reality target with internal/sitefinder: next to it, then
// in Iranian hosting ranges, then among popular Iranian sites. Here are the
// plugin's own rules and words. An agent too old to scan starts at the sites.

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
	p := agentProber(c)
	p.scan = func(ctx context.Context, req *pb.RealityScanRequest) (*pb.RealityScanResponse, error) {
		resp, err := c.ScanRealityTargets(ctx, req)
		if err == nil {
			e.log().Info("scanned for a Reality target", "range", req.GetCidr(), "tried", resp.GetTried(), "answered", resp.GetAnswered(), "usable", usable(resp))
		}
		return resp, err
	}
	s := in.search(p)
	s.Own = e.ownAddr(ctx, in)
	s.MustScan = in.RequireScan
	s.Looking = in.looking
	res, err := s.Run(ctx)
	if errors.Is(err, sitefinder.ErrCantScan) {
		return Found{}, newErr(ErrAgentOutdated, nil, "This node's agent is too old to look for a Reality target nearby. Update the agent first.")
	}
	return in.found(p, res, err)
}

func usable(resp *pb.RealityScanResponse) int {
	n := 0
	for _, h := range resp.GetHits() {
		if sitefinder.Fits(h.GetCheck()) {
			n++
		}
	}
	return n
}

func (in FindInput) search(p prober) sitefinder.Search {
	s := sitefinder.Search{Server: p, Avoid: in.Avoid, Ranges: in.Ranges, Sites: in.Sites, Rand: in.Rand}
	if in.Keep != "" {
		s.Keep = []string{in.Keep}
	}
	return s
}

func (in FindInput) looking(stage sitefinder.Stage, r netip.Prefix) {
	if in.Progress == nil {
		return
	}
	switch stage {
	case sitefinder.Nearby:
		in.Progress("Looking next to this server, in " + r.String())
	case sitefinder.Hosting:
		in.Progress("Looking in " + r.String())
	case sitefinder.Known:
		in.Progress("Trying popular Iranian sites")
	}
}

// found words the search's result. The names a node keeps are a must here.
func (in FindInput) found(p prober, res sitefinder.Result, err error) (Found, error) {
	if err != nil {
		return Found{}, p.noAnswer(err)
	}
	f := res.Found
	switch {
	case f.Dest != "" && (in.Keep == "" || f.Keeps):
		out := Found{Target: f.Dest, Name: f.Name, Check: handshakeCheck(f.Check)}
		switch f.Stage {
		case sitefinder.Known:
			out.Source = model.TargetSite
			return out, nil
		case sitefinder.Nearby:
			out.Source = model.TargetNearby
		default:
			out.Source = model.TargetRange
		}
		out.SNI, out.Range = f.Name, f.Range.String()
		return out, nil
	case res.Fit > 0:
		return Found{}, &UnkeptError{Name: in.Keep, Passed: res.Fit}
	}
	none := &NoTargetError{}
	for _, c := range res.Checked {
		none.Results = append(none.Results, TargetResult{Target: c.Dest, Check: handshakeCheck(c.Check)})
	}
	return Found{}, none
}

// ownAddr is the node's IPv4 address: its host, or what the host's name
// resolves to. Zero when there is none.
func (e *Env) ownAddr(ctx context.Context, in FindInput) netip.Addr {
	if a, err := netip.ParseAddr(in.Node.Host); err == nil {
		return onlyV4(a)
	}
	resolve := in.Resolve
	if resolve == nil {
		resolve = e.resolve
	}
	lctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	addrs, err := resolve(lctx, in.Node.Host)
	if err != nil {
		return netip.Addr{}
	}
	for _, a := range addrs {
		if a = onlyV4(a); a.IsValid() {
			return a
		}
	}
	return netip.Addr{}
}

func onlyV4(a netip.Addr) netip.Addr {
	if a = a.Unmap(); a.Is4() {
		return a
	}
	return netip.Addr{}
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
	p := localProber(probe)
	s := in.search(p)
	s.Ranges = []IranRange{} // none to scan
	res, err := s.Run(ctx)
	return in.found(p, res, err)
}

// resolve looks a node's name up the way the hub reaches the node: through
// the address everything bound for a node leaves from.
func (e *Env) resolve(ctx context.Context, host string) ([]netip.Addr, error) {
	r := &net.Resolver{PreferGo: true, Dial: func(ctx context.Context, network, address string) (net.Conn, error) {
		return e.dialer().DialContext(ctx, network, address)
	}}
	return r.LookupNetIP(ctx, "ip", host)
}
