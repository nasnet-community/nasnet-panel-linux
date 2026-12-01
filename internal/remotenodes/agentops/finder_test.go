// SPDX-License-Identifier: AGPL-3.0-or-later

package agentops

import (
	"context"
	"errors"
	"math/rand/v2"
	"net"
	"net/netip"
	"slices"
	"strings"
	"sync"
	"testing"

	"github.com/nasnet-community/nasnet-panel-linux/internal/remotenodes/agentops/fakeagent"
	"github.com/nasnet-community/nasnet-panel-linux/internal/remotenodes/model"
	pb "github.com/nasnet-community/nasnet-panel-linux/pkg/agent/pb"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
)

// hit is what a scan says of one name: good gives a check that passes
// everything, with this many bytes.
func hit(addr, name string, chk *pb.RealityDestCheck) *pb.RealityScanHit {
	chk.ServerName = name
	return &pb.RealityScanHit{Address: addr, ServerName: name, Check: chk}
}

// scanner answers scans from a table by range, and remembers what was asked.
type scanner struct {
	mu     sync.Mutex
	asked  []*pb.RealityScanRequest
	byCIDR map[string][]*pb.RealityScanHit
}

func (s *scanner) scan(r *pb.RealityScanRequest) (*pb.RealityScanResponse, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.asked = append(s.asked, r)
	return &pb.RealityScanResponse{Tried: 254, Answered: 3, Hits: s.byCIDR[r.Cidr]}, nil
}

func (s *scanner) cidrs() []string {
	s.mu.Lock()
	defer s.mu.Unlock()
	var out []string
	for _, r := range s.asked {
		out = append(out, r.Cidr)
	}
	return out
}

func noH2(name string, bytes int) *pb.RealityDestCheck {
	c := good(name, bytes, 10)
	c.Alpn = "http/1.1"
	return c
}

func TestFindTargetTakesASiteNextToTheNode(t *testing.T) {
	r := newLinkRig(t)
	s := &scanner{byCIDR: map[string][]*pb.RealityScanHit{
		"185.7.172.0/24": {
			hit("185.7.172.236", "server.bamorabi.ir", good("", 3700, 3)), // a machine's name, smallest of all
			hit("185.7.172.54", "ravinodesign.ir", good("", 3800, 5)),     // a site's own name
			hit("185.7.172.60", "tiny.example.ir", noH2("", 3000)),        // no h2: not one to pick
		},
	}}
	r.ag.Configure(func(a *fakeagent.Agent) { a.OnScan = s.scan })
	var said []string
	found, err := r.env.FindTarget(context.Background(), r.connect(), FindInput{
		Node: model.Node{Host: "185.7.172.10"}, Progress: func(d string) { said = append(said, d) },
	})
	if err != nil {
		t.Fatal(err)
	}
	if found.Target != "185.7.172.54:443" || found.SNI != "ravinodesign.ir" || found.Name != "ravinodesign.ir" || found.Source != model.TargetNearby {
		t.Fatalf("found %+v", found)
	}
	if got := found.Detail(); got != "ravinodesign.ir (185.7.172.54), next to this server" {
		t.Errorf("detail %q", got)
	}
	if len(s.asked) != 1 || !slices.Equal(s.asked[0].Skip, []string{"185.7.172.10"}) || s.asked[0].Want == 0 {
		t.Errorf("asked %v", s.asked)
	}
	if len(said) != 1 || !strings.Contains(said[0], "185.7.172.0/24") {
		t.Errorf("said %q", said)
	}
}

func TestFindTargetLeavesOtherNodesNamesForLast(t *testing.T) {
	r := newLinkRig(t)
	s := &scanner{byCIDR: map[string][]*pb.RealityScanHit{
		"185.7.172.0/24": {
			hit("185.7.172.54", "taken.ir", good("", 3000, 3)),
			hit("185.7.172.55", "free.ir", good("", 5000, 9)),
		},
	}}
	r.ag.Configure(func(a *fakeagent.Agent) { a.OnScan = s.scan })
	found, err := r.env.FindTarget(context.Background(), r.connect(), FindInput{Node: model.Node{Host: "185.7.172.10"}, Avoid: []string{"taken.ir"}})
	if err != nil || found.Name != "free.ir" {
		t.Fatalf("found %+v, %v", found, err)
	}
	// with nothing else, a taken name will do
	s.byCIDR["185.7.172.0/24"] = s.byCIDR["185.7.172.0/24"][:1]
	found, err = r.env.FindTarget(context.Background(), r.connect(), FindInput{Node: model.Node{Host: "185.7.172.10"}, Avoid: []string{"taken.ir"}})
	if err != nil || found.Name != "taken.ir" {
		t.Fatalf("found %+v, %v", found, err)
	}
}

func TestFindTargetMovesOnToTheIranianRanges(t *testing.T) {
	r := newLinkRig(t)
	ranges := []IranRange{
		{Prefix: netip.MustParsePrefix("10.1.1.0/24"), Tier: TierServers},
		{Prefix: netip.MustParsePrefix("10.2.2.0/24"), Tier: TierSites},
		{Prefix: netip.MustParsePrefix("10.3.3.0/24"), Tier: TierSites},
		{Prefix: netip.MustParsePrefix("185.7.172.0/24"), Tier: TierSites}, // the node's own: scanned once already
		{Prefix: netip.MustParsePrefix("10.4.4.0/24"), Tier: TierSites},
		{Prefix: netip.MustParsePrefix("10.5.5.0/24"), Tier: TierServers},
	}
	s := &scanner{byCIDR: map[string][]*pb.RealityScanHit{
		"10.1.1.0/24": {hit("10.1.1.9", "cp1.host.ir", good("", 3000, 3))},
	}}
	r.ag.Configure(func(a *fakeagent.Agent) { a.OnScan = s.scan })
	// nothing next to the node and nothing in the ranges searched: on to the sites
	found, err := r.env.FindTarget(context.Background(), r.connect(), FindInput{
		Node: model.Node{Host: "185.7.172.10"}, Ranges: ranges, Rand: rand.New(rand.NewPCG(1, 2)),
		Sites: []string{"site.example.ir:443"},
	})
	got := s.cidrs()
	if len(got) != 1+maxRangeScans || got[0] != "185.7.172.0/24" {
		t.Fatalf("scanned %v", got)
	}
	// every sites range before any servers range, and the node's own once
	if !slices.Contains(got[1:4], "10.2.2.0/24") || !slices.Contains(got[1:4], "10.3.3.0/24") || !slices.Contains(got[1:4], "10.4.4.0/24") ||
		(got[4] != "10.1.1.0/24" && got[4] != "10.5.5.0/24") {
		t.Errorf("order %v", got)
	}
	var nt *NoTargetError
	if !errors.As(err, &nt) {
		t.Fatalf("found %+v, %v", found, err)
	}

	// a range that has one: found there
	s = &scanner{byCIDR: map[string][]*pb.RealityScanHit{"10.3.3.0/24": {hit("10.3.3.7", "shop.example.ir", good("", 4000, 4))}}}
	r.ag.Configure(func(a *fakeagent.Agent) { a.OnScan = s.scan })
	found, err = r.env.FindTarget(context.Background(), r.connect(), FindInput{
		Node: model.Node{Host: "185.7.172.10"}, Ranges: ranges[1:3], Rand: rand.New(rand.NewPCG(1, 2)),
	})
	if err != nil || found.Target != "10.3.3.7:443" || found.Source != model.TargetRange || found.Range != "10.3.3.0/24" {
		t.Fatalf("found %+v, %v", found, err)
	}
	if !strings.HasSuffix(found.Detail(), "in 10.3.3.0/24") {
		t.Errorf("detail %q", found.Detail())
	}
}

func TestFindTargetOnAnOldAgentTriesThePopularSites(t *testing.T) {
	r := newLinkRig(t) // OnScan unset: the agent predates the scan
	var mu sync.Mutex
	var probed []string
	r.ag.Configure(func(a *fakeagent.Agent) {
		a.OnProbe = func(req *pb.RealityDestProbeRequest) *pb.RealityDestProbeResponse {
			mu.Lock()
			probed = append(probed, req.Dest)
			mu.Unlock()
			chk := good(req.ServerNames[0], 4000, 10)
			if req.Dest == "first.example.ir:443" {
				chk = noH2(req.ServerNames[0], 4000)
			}
			return &pb.RealityDestProbeResponse{Dest: req.Dest, Checks: []*pb.RealityDestCheck{chk}}
		}
	})
	found, err := r.env.FindTarget(context.Background(), r.connect(), FindInput{
		Node: model.Node{Host: "185.7.172.10"}, Sites: []string{"first.example.ir:443", "second.example.ir:443"}, Rand: rand.New(rand.NewPCG(3, 4)),
	})
	if err != nil {
		t.Fatal(err)
	}
	if found.Target != "second.example.ir:443" || found.SNI != "" || found.Name != "second.example.ir" || found.Source != model.TargetSite {
		t.Fatalf("found %+v", found)
	}
	if found.Detail() != "second.example.ir" {
		t.Errorf("detail %q", found.Detail())
	}
	scans := 0
	for _, c := range r.ag.Calls() {
		if c == "ScanRealityTargets" {
			scans++
		}
	}
	if scans != 1 {
		t.Errorf("an agent that can't scan was asked %d times", scans)
	}
}

func TestFindTargetKeepsTheOldLinksWorking(t *testing.T) {
	r := newLinkRig(t)
	s := &scanner{byCIDR: map[string][]*pb.RealityScanHit{
		"185.7.172.0/24": {
			hit("185.7.172.54", "strict.ir", good("", 3000, 3)), // refuses a name it doesn't host
			hit("185.7.172.55", "loose.ir", good("", 5000, 9)),  // answers any name
		},
	}}
	var keepAsked []string
	r.ag.Configure(func(a *fakeagent.Agent) {
		a.OnScan = s.scan
		a.OnProbe = func(req *pb.RealityDestProbeRequest) *pb.RealityDestProbeResponse {
			keepAsked = append(keepAsked, req.Dest+" "+req.ServerNames[0])
			chk := good(req.ServerNames[0], 4000, 10)
			if req.Dest == "185.7.172.54:443" {
				chk = &pb.RealityDestCheck{ServerName: req.ServerNames[0], Reason: "handshake_failed", Message: "remote error: tls: unrecognized name"}
			}
			return &pb.RealityDestProbeResponse{Dest: req.Dest, Checks: []*pb.RealityDestCheck{chk}}
		}
	})
	found, err := r.env.FindTarget(context.Background(), r.connect(), FindInput{Node: model.Node{Host: "185.7.172.10"}, Keep: "www.google.com"})
	if err != nil || found.Name != "loose.ir" {
		t.Fatalf("found %+v, %v", found, err)
	}
	if !slices.Equal(keepAsked, []string{"185.7.172.54:443 www.google.com", "185.7.172.55:443 www.google.com"}) {
		t.Errorf("asked %v", keepAsked)
	}

	// when none keeps them, the search says so instead of breaking the links
	s.byCIDR["185.7.172.0/24"] = s.byCIDR["185.7.172.0/24"][:1]
	_, err = r.env.FindTarget(context.Background(), r.connect(), FindInput{
		Node: model.Node{Host: "185.7.172.10"}, Keep: "www.google.com", Ranges: []IranRange{}, Sites: []string{},
	})
	var ue *UnkeptError
	if !errors.Is(err, ErrUnkept) || !errors.As(err, &ue) || ue.Passed != 1 || !strings.Contains(err.Error(), "www.google.com") {
		t.Fatalf("err %v", err)
	}
}

func TestFindTargetResolvesANodeGivenByName(t *testing.T) {
	r := newLinkRig(t)
	s := &scanner{byCIDR: map[string][]*pb.RealityScanHit{"185.7.172.0/24": {hit("185.7.172.54", "ravinodesign.ir", good("", 3800, 5))}}}
	r.ag.Configure(func(a *fakeagent.Agent) { a.OnScan = s.scan })
	found, err := r.env.FindTarget(context.Background(), r.connect(), FindInput{
		Node: model.Node{Host: "node.example.ir"},
		Resolve: func(_ context.Context, host string) ([]netip.Addr, error) {
			if host != "node.example.ir" {
				return nil, &net.DNSError{IsNotFound: true}
			}
			return []netip.Addr{netip.MustParseAddr("2001:db8::1"), netip.MustParseAddr("185.7.172.10")}, nil
		},
	})
	if err != nil || found.Source != model.TargetNearby || !slices.Equal(s.asked[0].Skip, []string{"185.7.172.10"}) {
		t.Fatalf("found %+v, %v, asked %v", found, err, s.asked)
	}
}

func TestTheIranianListsAreWellFormed(t *testing.T) {
	ranges := IranRanges()
	tiers := map[string]int{}
	seen := map[netip.Prefix]bool{}
	for _, r := range ranges {
		if r.Prefix.Bits() != 24 || seen[r.Prefix] {
			t.Errorf("%v", r)
		}
		seen[r.Prefix] = true
		tiers[r.Tier]++
	}
	if tiers[TierSites] < 10 || tiers[TierServers] == 0 {
		t.Errorf("tiers %v", tiers)
	}
	order := rangeOrder(ranges, nil)
	for i, r := range order {
		if r.Tier == TierServers && i < tiers[TierSites] {
			t.Fatalf("a servers range at %d of %v", i, order)
		}
	}
	if len(IranSites()) < 2*maxCandidates {
		t.Errorf("%d sites", len(IranSites()))
	}
}

func TestCanScanTellsAnOldAgentFromANewOne(t *testing.T) {
	r := newLinkRig(t) // OnScan unset: an agent from before the scan
	c := r.connect()
	if can, err := r.env.CanScan(context.Background(), c); err != nil || can {
		t.Fatalf("an old agent: %v, %v", can, err)
	}
	var asked *pb.RealityScanRequest
	r.ag.Configure(func(a *fakeagent.Agent) {
		a.OnScan = func(req *pb.RealityScanRequest) (*pb.RealityScanResponse, error) {
			asked = req
			return nil, status.Error(codes.InvalidArgument, "the range \"\" isn't a prefix")
		}
	})
	if can, err := r.env.CanScan(context.Background(), c); err != nil || !can {
		t.Fatalf("a new agent: %v, %v", can, err)
	}
	if asked == nil || asked.Cidr != "" {
		t.Errorf("asked %+v: it must be a call that does nothing", asked)
	}
}

func TestFindTargetHereKeepsTheOldName(t *testing.T) {
	probe := func(_ context.Context, req *pb.RealityDestProbeRequest) (*pb.RealityDestProbeResponse, error) {
		name := req.ServerNames[0]
		if req.Dest == "strict.example.ir:443" && name != "strict.example.ir" {
			return &pb.RealityDestProbeResponse{Checks: []*pb.RealityDestCheck{{ServerName: name, Reason: "handshake_failed"}}}, nil
		}
		return &pb.RealityDestProbeResponse{Checks: []*pb.RealityDestCheck{good(name, 4000, 10)}}, nil
	}
	in := FindInput{Keep: "www.google.com", Sites: []string{"strict.example.ir:443", "loose.example.ir:443"}}
	found, err := FindTargetHere(context.Background(), probe, in)
	if err != nil || found.Target != "loose.example.ir:443" || found.Source != model.TargetSite {
		t.Fatalf("found %+v, %v", found, err)
	}
	in.Sites = []string{"strict.example.ir:443"}
	if _, err := FindTargetHere(context.Background(), probe, in); !errors.Is(err, ErrUnkept) {
		t.Fatalf("with only a strict site: %v", err)
	}
}
