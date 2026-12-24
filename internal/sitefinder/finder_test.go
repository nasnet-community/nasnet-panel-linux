// SPDX-License-Identifier: AGPL-3.0-or-later

package sitefinder

import (
	"context"
	"errors"
	"math/rand/v2"
	"net/netip"
	"slices"
	"strings"
	"sync"
	"testing"
	"testing/synctest"
	"time"

	pb "github.com/nasnet-community/nasnet-panel-linux/pkg/agent/pb"
)

// world is a Server made of tables. Ranges and sites it doesn't know have nothing.
type world struct {
	mu       sync.Mutex
	hits     map[string][]*pb.RealityScanHit // by range
	sites    map[string]*pb.RealityDestCheck // by dest
	strict   map[string]bool                 // dests that refuse a name they don't host
	takes    time.Duration                   // every scan
	probes   time.Duration                   // every probe
	fails    error                           // every scan
	scanned  []string
	skipped  []string
	asked    []string // "dest name name", for other names only
	asksFail error
}

func (w *world) ScanRealityTargets(ctx context.Context, r *pb.RealityScanRequest) (*pb.RealityScanResponse, error) {
	w.mu.Lock()
	w.scanned, w.skipped = append(w.scanned, r.Cidr), append(w.skipped, r.Skip...)
	w.mu.Unlock()
	if err := wait(ctx, w.takes); err != nil {
		return nil, err
	}
	return &pb.RealityScanResponse{Hits: w.hits[r.Cidr]}, w.fails
}

func (w *world) ProbeRealityDest(ctx context.Context, r *pb.RealityDestProbeRequest) (*pb.RealityDestProbeResponse, error) {
	own := r.ServerNames[0] != "" && strings.HasPrefix(r.Dest, r.ServerNames[0]+":")
	if !own {
		w.mu.Lock()
		w.asked = append(w.asked, r.Dest+" "+strings.Join(r.ServerNames, " "))
		w.mu.Unlock()
		if w.asksFail != nil {
			return nil, w.asksFail
		}
	}
	if err := wait(ctx, w.probes); err != nil {
		return nil, err
	}
	out := &pb.RealityDestProbeResponse{Dest: r.Dest}
	for range r.ServerNames {
		c := w.sites[r.Dest]
		if c == nil {
			c = &pb.RealityDestCheck{Reason: "no_response"}
		}
		if !own {
			c = &pb.RealityDestCheck{Ok: !w.strict[r.Dest]}
		}
		out.Checks = append(out.Checks, c)
	}
	return out, nil
}

func wait(ctx context.Context, d time.Duration) error {
	if d == 0 {
		return ctx.Err()
	}
	select {
	case <-time.After(d):
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}

func fine(bytes int32) *pb.RealityDestCheck {
	return &pb.RealityDestCheck{Ok: true, Alpn: "h2", FlightBytes: bytes, HandshakeMs: 9}
}

func hit(addr, name string, c *pb.RealityDestCheck) *pb.RealityScanHit {
	return &pb.RealityScanHit{Address: addr, ServerName: name, Check: c}
}

func hosting(cidrs ...string) []Range {
	out := []Range{}
	for _, c := range cidrs {
		out = append(out, Range{Prefix: netip.MustParsePrefix(c), Tier: TierSites})
	}
	return out
}

var own = netip.MustParseAddr("192.0.2.10")

func TestTheStagesComeInOrder(t *testing.T) {
	near := []*pb.RealityScanHit{hit("192.0.2.54", "near.example", fine(4000))}
	far := []*pb.RealityScanHit{hit("198.51.100.7", "far.example", fine(4000))}
	known := map[string]*pb.RealityDestCheck{"known.example:443": fine(4000)}
	for _, c := range []struct {
		name    string
		own     netip.Addr
		hits    map[string][]*pb.RealityScanHit
		sites   map[string]*pb.RealityDestCheck
		stage   Stage
		dest    string
		scanned []string
	}{
		{"a neighbour ends it", own, map[string][]*pb.RealityScanHit{"192.0.2.0/24": near, "198.51.100.0/24": far}, known, Nearby, "192.0.2.54:443", []string{"192.0.2.0/24"}},
		{"then hosting", own, map[string][]*pb.RealityScanHit{"198.51.100.0/24": far}, known, Hosting, "198.51.100.7:443", []string{"192.0.2.0/24", "198.51.100.0/24"}},
		{"then a well-known site", own, nil, known, Known, "known.example:443", []string{"192.0.2.0/24", "198.51.100.0/24"}},
		{"no public address, no neighbours", netip.Addr{}, map[string][]*pb.RealityScanHit{"192.0.2.0/24": near, "198.51.100.0/24": far}, known, Hosting, "198.51.100.7:443", []string{"198.51.100.0/24"}},
		{"nothing at all", own, nil, nil, "", "", []string{"192.0.2.0/24", "198.51.100.0/24"}},
	} {
		w := &world{hits: c.hits, sites: c.sites}
		res, err := Search{Server: w, Own: c.own, Ranges: hosting("198.51.100.0/24"), Sites: []string{"known.example:443"}}.Run(context.Background())
		if err != nil || res.Found.Stage != c.stage || res.Found.Dest != c.dest {
			t.Errorf("%s: %+v, %v", c.name, res.Found, err)
		}
		if !slices.Equal(w.scanned, c.scanned) {
			t.Errorf("%s: scanned %v", c.name, w.scanned)
		}
	}
}

func TestOnlyAFewHostingRangesAreScanned(t *testing.T) {
	w := &world{}
	list := hosting("198.51.100.0/24", "203.0.113.0/24", "192.0.2.0/24", "10.1.0.0/24", "10.2.0.0/24", "10.3.0.0/24")
	if _, err := (Search{Server: w, Own: own, Ranges: list, Sites: []string{}}).Run(context.Background()); err != nil {
		t.Fatal(err)
	}
	// its own range is in the list too, and isn't scanned twice
	if len(w.scanned) != 1+MaxRanges || slices.Contains(w.scanned[1:], "192.0.2.0/24") {
		t.Errorf("scanned %v", w.scanned)
	}
	if !slices.Equal(w.skipped, []string{"192.0.2.10"}) {
		t.Errorf("skipped %v", w.skipped)
	}
}

func TestWhatFits(t *testing.T) {
	noH2, badCert := fine(4000), fine(4000)
	noH2.Alpn, badCert.CertError = "http/1.1", "x509: expired"
	for _, c := range []struct {
		name        string
		check       *pb.RealityDestCheck
		works, fits bool
	}{
		{"a good one", fine(4000), true, true},
		{"exactly 8 KB", fine(8192), true, true},
		{"over 8 KB", fine(8193), false, false},
		{"no h2", noH2, true, false},
		{"a bad certificate", badCert, true, false},
		{"one that failed", &pb.RealityDestCheck{Alpn: "h2"}, false, false},
	} {
		if Works(c.check) != c.works || Fits(c.check) != c.fits {
			t.Errorf("%s: works %v, fits %v", c.name, Works(c.check), Fits(c.check))
		}
		w := &world{hits: map[string][]*pb.RealityScanHit{"192.0.2.0/24": {hit("192.0.2.54", "near.example", c.check)}}, sites: map[string]*pb.RealityDestCheck{"known.example:443": c.check}}
		res, err := Search{Server: w, Own: own, Ranges: []Range{}, Sites: []string{"known.example:443"}}.Run(context.Background())
		if err != nil || (res.Found.Dest != "") != c.fits {
			t.Errorf("%s: found %+v, %v", c.name, res.Found, err)
		}
	}
}

func TestASitesOwnNameGoesBeforeAMachines(t *testing.T) {
	w := &world{hits: map[string][]*pb.RealityScanHit{"192.0.2.0/24": {
		hit("192.0.2.51", "server1.example.net", fine(3000)),
		hit("192.0.2.52", "big.example", fine(6000)),
		hit("192.0.2.53", "small.example", fine(4000)),
		hit("192.0.2.54", "used.example", fine(3500)),
	}}}
	var names []string
	_, err := Search{Server: w, Own: own, Avoid: []string{"used.example"}, Fitting: func(fit []Found) {
		for _, f := range fit {
			names = append(names, f.Name)
		}
	}}.Run(context.Background())
	if err != nil || !slices.Equal(names, []string{"small.example", "big.example", "used.example", "server1.example.net"}) {
		t.Errorf("order %v, %v", names, err)
	}
}

func TestASiteThatAnswersAStrangerGoesFirst(t *testing.T) {
	w := &world{
		hits: map[string][]*pb.RealityScanHit{"192.0.2.0/24": {
			hit("192.0.2.51", "strict.example", fine(3000)), hit("192.0.2.52", "open.example", fine(6000)),
		}},
		strict: map[string]bool{"192.0.2.51:443": true},
	}
	s := Search{Server: w, Own: own, Stranger: "www.example.com", Ranges: hosting("198.51.100.0/24")}
	res, err := s.Run(context.Background())
	if err != nil || res.Found.Name != "open.example" || !res.Found.Keeps {
		t.Fatalf("found %+v, %v", res.Found, err)
	}
	if !slices.Equal(w.asked, []string{"192.0.2.51:443 www.example.com", "192.0.2.52:443 www.example.com"}) {
		t.Errorf("asked %v", w.asked)
	}
	// it is only nicer: a strict neighbour still ends the search
	w.strict["192.0.2.52:443"], w.scanned = true, nil
	res, err = s.Run(context.Background())
	if err != nil || res.Found.Name != "strict.example" || res.Found.Keeps || len(w.scanned) != 1 {
		t.Fatalf("found %+v after %v, %v", res.Found, w.scanned, err)
	}
}

func TestTheSearchGoesOnForNamesToKeep(t *testing.T) {
	w := &world{
		hits: map[string][]*pb.RealityScanHit{
			"192.0.2.0/24":    {hit("192.0.2.51", "strict.example", fine(3000))},
			"198.51.100.0/24": {hit("198.51.100.7", "open.example", fine(6000))},
		},
		strict: map[string]bool{"192.0.2.51:443": true},
	}
	s := Search{Server: w, Own: own, Keep: []string{"old.example", "older.example", "old.example"}, Stranger: "www.example.com", Ranges: hosting("198.51.100.0/24"), Sites: []string{}}
	res, err := s.Run(context.Background())
	if err != nil || res.Found.Name != "open.example" || !res.Found.Keeps {
		t.Fatalf("found %+v, %v", res.Found, err)
	}
	if !slices.Equal(w.asked, []string{"192.0.2.51:443 old.example older.example", "198.51.100.7:443 old.example older.example"}) {
		t.Errorf("asked %v", w.asked)
	}
	// with nothing better the first one is still there, and says what it is
	w.strict["198.51.100.7:443"] = true
	res, err = s.Run(context.Background())
	if err != nil || res.Found.Name != "strict.example" || res.Found.Keeps || res.Fit != 2 {
		t.Fatalf("found %+v of %d, %v", res.Found, res.Fit, err)
	}
	// the same site again answers its own name
	s.Keep = []string{"strict.example"}
	if res, err = s.Run(context.Background()); err != nil || res.Found.Name != "strict.example" || !res.Found.Keeps {
		t.Fatalf("found %+v, %v", res.Found, err)
	}
}

func TestMoreGoesThroughEveryStage(t *testing.T) {
	w := &world{
		hits: map[string][]*pb.RealityScanHit{
			"192.0.2.0/24":    {hit("192.0.2.51", "near.example", fine(3000))},
			"198.51.100.0/24": {hit("198.51.100.7", "far.example", fine(3000))},
		},
		sites: map[string]*pb.RealityDestCheck{"known.example:443": fine(3000)},
	}
	var stages []Stage
	res, err := Search{Server: w, Own: own, More: true, Ranges: hosting("198.51.100.0/24"), Sites: []string{"known.example:443"},
		Fitting: func(fit []Found) { stages = append(stages, fit[0].Stage) }}.Run(context.Background())
	if err != nil || res.Found.Name != "near.example" || !slices.Equal(stages, []Stage{Nearby, Hosting, Known}) {
		t.Errorf("found %+v in %v, %v", res.Found, stages, err)
	}
}

func TestARangeCanBeScannedInParts(t *testing.T) {
	w := &world{hits: map[string][]*pb.RealityScanHit{"192.0.2.192/26": {hit("192.0.2.200", "near.example", fine(3000))}}}
	res, err := Search{Server: w, Own: netip.MustParseAddr("192.0.2.70"), Slice: 26, Ranges: []Range{}, Sites: []string{}, Rand: rand.New(rand.NewPCG(1, 2))}.Run(context.Background())
	if err != nil || res.Found.Dest != "192.0.2.200:443" || res.Found.Range.String() != "192.0.2.0/24" {
		t.Fatalf("found %+v, %v", res.Found, err)
	}
	if w.scanned[0] != "192.0.2.64/26" || w.scanned[len(w.scanned)-1] != "192.0.2.192/26" {
		t.Errorf("scanned %v, want its own part first and nothing after the find", w.scanned)
	}
	w = &world{}
	if _, err = (Search{Server: w, Own: own, Slice: 26, Ranges: []Range{}, Sites: []string{}}).Run(context.Background()); err != nil {
		t.Fatal(err)
	}
	slices.Sort(w.scanned)
	if !slices.Equal(w.scanned, []string{"192.0.2.0/26", "192.0.2.128/26", "192.0.2.192/26", "192.0.2.64/26"}) {
		t.Errorf("scanned %v", w.scanned)
	}
}

func TestAServerThatCantScanStartsAtTheWellKnownSites(t *testing.T) {
	w := &world{fails: ErrCantScan, sites: map[string]*pb.RealityDestCheck{"known.example:443": fine(3000)}}
	s := Search{Server: w, Own: own, Ranges: hosting("198.51.100.0/24"), Sites: []string{"known.example:443"}}
	res, err := s.Run(context.Background())
	if err != nil || res.Found.Stage != Known || len(w.scanned) != 1 {
		t.Fatalf("found %+v after %v, %v", res.Found, w.scanned, err)
	}
	s.MustScan = true
	if _, err = s.Run(context.Background()); !errors.Is(err, ErrCantScan) {
		t.Fatalf("a search that has to scan: %v", err)
	}
}

func TestAFailureKeepsWhatWasFound(t *testing.T) {
	broken := errors.New("the line went away")
	w := &world{hits: map[string][]*pb.RealityScanHit{"192.0.2.0/24": {hit("192.0.2.51", "near.example", fine(3000))}}, asksFail: broken}
	res, err := Search{Server: w, Own: own, Stranger: "www.example.com"}.Run(context.Background())
	if !errors.Is(err, broken) || res.Found.Name != "near.example" {
		t.Fatalf("found %+v, %v", res.Found, err)
	}
	if _, err = (Search{Server: &world{fails: broken}, Own: own}).Run(context.Background()); !errors.Is(err, broken) {
		t.Fatalf("a scan that fails: %v", err)
	}
}

func TestEachStageHasItsTime(t *testing.T) {
	limits := Limits{Search: 4 * time.Minute, Nearby: 90 * time.Second, Hosting: 90 * time.Second, Scan: 50 * time.Second}
	search := func(w *world) Search {
		return Search{Server: w, Own: own, Slice: 26, AllSites: true, Limits: limits, Ranges: hosting("198.51.100.0/24", "203.0.113.0/24")}
	}
	t.Run("silence everywhere", func(t *testing.T) {
		synctest.Test(t, func(t *testing.T) {
			w := &world{takes: time.Hour, probes: time.Hour}
			start := time.Now()
			res, err := search(w).Run(context.Background())
			if took := time.Since(start); err != nil || res.Found.Dest != "" || took != 4*time.Minute {
				t.Errorf("%+v, %v after %v", res.Found, err, took)
			}
			if len(w.scanned) != 4 {
				t.Errorf("scanned %v, want two parts nearby and two of a hosting range", w.scanned)
			}
		})
	})
	t.Run("well-known sites still get a minute", func(t *testing.T) {
		synctest.Test(t, func(t *testing.T) {
			w := &world{takes: time.Hour, probes: 2 * time.Second, sites: map[string]*pb.RealityDestCheck{}}
			s := search(w)
			s.Sites = Sites()
			for _, site := range s.Sites[40:] {
				w.sites[site] = fine(3000)
			}
			s.Rand = rand.New(rand.NewPCG(1, 2))
			res, err := s.Run(context.Background())
			if err != nil || res.Found.Stage != Known {
				t.Errorf("%+v, %v", res.Found, err)
			}
		})
	})
	t.Run("the best so far when time is up", func(t *testing.T) {
		synctest.Test(t, func(t *testing.T) {
			w := &world{takes: 40 * time.Second, probes: time.Hour, hits: map[string][]*pb.RealityScanHit{
				"192.0.2.0/26": {hit("192.0.2.51", "near.example", fine(3000))},
			}}
			s := search(w)
			s.Keep = []string{"old.example"}
			start := time.Now()
			res, err := s.Run(context.Background())
			if took := time.Since(start); err != nil || res.Found.Name != "near.example" || res.Found.Keeps || took > 4*time.Minute {
				t.Errorf("%+v, %v after %v", res.Found, err, took)
			}
		})
	})
	t.Run("nobody waits any more", func(t *testing.T) {
		synctest.Test(t, func(t *testing.T) {
			ctx, cancel := context.WithTimeout(context.Background(), time.Minute)
			defer cancel()
			if _, err := search(&world{takes: time.Hour, probes: time.Hour}).Run(ctx); !errors.Is(err, context.DeadlineExceeded) {
				t.Errorf("err %v", err)
			}
		})
	})
}

func TestTheListsAreWellFormed(t *testing.T) {
	seen, tiers := map[netip.Prefix]bool{}, map[string]int{}
	for _, r := range Ranges() {
		if r.Prefix.Bits() != 24 || seen[r.Prefix] {
			t.Errorf("%v", r)
		}
		seen[r.Prefix] = true
		tiers[r.Tier]++
	}
	if tiers[TierSites] < 10 || tiers[TierServers] == 0 {
		t.Errorf("tiers %v", tiers)
	}
	for i, r := range Order(Ranges(), nil) {
		if (r.Tier == TierServers) != (i >= tiers[TierSites]) {
			t.Fatalf("a %s range at %d", r.Tier, i)
		}
	}
	list := Sites()
	if len(list) < 2*MaxSites || len(Sample(nil)) != MaxSites {
		t.Errorf("%d sites, %d in a sample", len(list), len(Sample(nil)))
	}
	list[0] = "changed"
	if Sites()[0] == "changed" {
		t.Error("the list is shared")
	}
}
