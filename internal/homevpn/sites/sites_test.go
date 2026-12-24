package sites

import (
	"context"
	"errors"
	"maps"
	"net"
	"net/netip"
	"slices"
	"strings"
	"sync"
	"testing"
	"testing/synctest"
	"time"

	homevpn "github.com/nasnet-community/nasnet-panel-linux/internal/homevpn/domain"
	homevpnUC "github.com/nasnet-community/nasnet-panel-linux/internal/homevpn/usecase"
	nodeDomain "github.com/nasnet-community/nasnet-panel-linux/internal/node/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/sitefinder"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/agent/pb"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/xray/realitydest"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
)

var _ homevpnUC.SiteFinder = (*Finder)(nil)

var (
	homeAddr  = netip.MustParseAddr("192.0.2.57")
	routerLAN = netip.MustParseAddr("192.168.1.34")
	modemAddr = netip.MustParseAddr("192.168.1.1")
)

// In these tests 192.0.2.0/24 and 198.51.100.0/24 are at home, 203.0.113.0/24 is abroad.
func atHome(_ context.Context, a netip.Addr) bool {
	return netip.MustParsePrefix("192.0.2.0/24").Contains(a) || netip.MustParsePrefix("198.51.100.0/24").Contains(a)
}

// fakeNodes answers from tables, and notes what was asked.
type fakeNodes struct {
	mu       sync.Mutex
	hits     map[string][]*pb.RealityScanHit
	sites    map[string]realitydest.Check // by dest
	strict   map[string]bool              // dests that refuse a name they don't host
	scanErrs []error                      // one per scan, then none
	slow     time.Duration
	scanned  []string
	checked  []string
}

func (f *fakeNodes) ScanRealityTargets(ctx context.Context, node uint, r *pb.RealityScanRequest) (*pb.RealityScanResponse, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if node != 4 {
		return nil, errors.New("not the server that was asked for")
	}
	f.scanned = append(f.scanned, r.Cidr)
	if len(f.scanErrs) > 0 {
		err := f.scanErrs[0]
		f.scanErrs = f.scanErrs[1:]
		return nil, err
	}
	if f.slow > 0 {
		select {
		case <-time.After(f.slow):
		case <-ctx.Done():
			return nil, status.FromContextError(ctx.Err()).Err()
		}
	}
	return &pb.RealityScanResponse{Tried: 62, Hits: f.hits[r.Cidr]}, nil
}

func (f *fakeNodes) CheckRealityDest(ctx context.Context, node uint, s *nodeDomain.RealitySettings) (*realitydest.Report, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if node != 4 {
		return nil, errors.New("not the server that was asked for")
	}
	f.checked = append(f.checked, s.Dest+" "+strings.Join(s.ServerNames, " "))
	out := &realitydest.Report{Dest: s.Dest}
	for _, n := range s.ServerNames {
		c, ok := f.sites[s.Dest]
		if ctx.Err() != nil || !ok || (c.ServerName != n && f.strict[s.Dest]) {
			c = realitydest.Check{Reason: realitydest.ReasonHandshakeFailed}
		}
		out.Checks = append(out.Checks, c)
	}
	return out, nil
}

func good(name string, ms int64) realitydest.Check {
	return realitydest.Check{ServerName: name, OK: true, ALPN: "h2", FlightBytes: 4000, HandshakeMs: ms}
}

// at puts a site into a range, where a scan finds it.
func (f *fakeNodes) at(cidr, addr, name string, ms int64) {
	c := good(name, ms)
	f.hits[cidr] = append(f.hits[cidr], &pb.RealityScanHit{Address: addr, ServerName: name, Check: realitydest.CheckToProto(c)})
	f.sites[addr+":443"] = c
}

func (f *fakeNodes) known(name string, ms int64) { f.sites[name+":443"] = good(name, ms) }

func newFinder(names map[string]string) (*Finder, *fakeNodes) {
	n := &fakeNodes{hits: map[string][]*pb.RealityScanHit{}, sites: map[string]realitydest.Check{}, strict: map[string]bool{}}
	f := New(n, atHome)
	f.pause = time.Millisecond
	f.ranges = []sitefinder.Range{{Prefix: netip.MustParsePrefix("198.51.100.0/24"), Tier: sitefinder.TierSites}}
	f.known = []string{}
	f.lookup = func(_ context.Context, host string) ([]netip.Addr, error) {
		var out []netip.Addr
		for _, a := range strings.Fields(names[host]) {
			out = append(out, netip.MustParseAddr(a))
		}
		if out == nil {
			return nil, &net.DNSError{Name: host, IsNotFound: true}
		}
		return out, nil
	}
	return f, n
}

func ask() homevpn.SiteQuery {
	return homevpn.SiteQuery{NodeID: 4, Public: homeAddr, Skip: []netip.Addr{routerLAN, modemAddr}}
}

func code(err error) homevpn.Code {
	var p *homevpn.Problem
	if errors.As(err, &p) {
		return p.Code
	}
	return ""
}

func TestTheSearchTakesASiteNearby(t *testing.T) {
	f, n := newFinder(nil)
	n.at("192.0.2.128/26", "192.0.2.154", "shop.example.org", 9)
	var told []homevpn.SiteSearch
	got, err := f.FindSite(context.Background(), ask(), func(s homevpn.SiteSearch) { told = append(told, s) })
	want := homevpn.Site{Name: "shop.example.org", Dest: "192.0.2.154:443", FoundIn: homevpn.FoundNearby, Ms: 9, Keeps: true}
	if err != nil || got != want {
		t.Fatalf("%+v, %v", got, err)
	}
	if n.scanned[0] != "192.0.2.0/26" {
		t.Errorf("scanned %v, want the closest part first", n.scanned)
	}
	if len(told) != 2 || told[0].Stage != homevpn.FoundNearby || told[0].Found == nil || len(told[0].Found) != 0 ||
		told[1].State != homevpn.WorkRunning || !slices.Equal(told[1].Found, []homevpn.FoundSite{{Name: "shop.example.org", FoundIn: homevpn.FoundNearby, Ms: 9, Keeps: true}}) {
		t.Errorf("told %+v", told)
	}
}

func TestTheStagesHaveThePagesNames(t *testing.T) {
	for stage, want := range map[sitefinder.Stage]homevpn.SiteFoundIn{
		sitefinder.Nearby: homevpn.FoundNearby, sitefinder.Hosting: homevpn.FoundHosting, sitefinder.Known: homevpn.FoundKnown,
	} {
		if homevpn.SiteFoundIn(stage) != want {
			t.Errorf("%s isn't %s", stage, want)
		}
	}
}

func TestNeighboursNeedAPublicAddressInIran(t *testing.T) {
	for name, public := range map[string]netip.Addr{
		"unknown": {}, "the modem's network": routerLAN, "shared by the provider": netip.MustParseAddr("100.64.3.4"),
		"abroad": netip.MustParseAddr("203.0.113.9"), "IPv6": netip.MustParseAddr("2001:db8::1"),
	} {
		f, n := newFinder(nil)
		n.at("198.51.100.64/26", "198.51.100.70", "host.example.org", 14)
		q := ask()
		q.Public = public
		got, err := f.FindSite(context.Background(), q, nil)
		if err != nil || got.FoundIn != homevpn.FoundHosting {
			t.Errorf("%s: %+v, %v", name, got, err)
		}
		for _, s := range n.scanned {
			if !strings.HasPrefix(s, "198.51.100.") {
				t.Errorf("%s: scanned %s", name, s)
			}
		}
	}
}

func TestASiteAbroadOrInThisHomeIsRefused(t *testing.T) {
	f, n := newFinder(map[string]string{
		"abroad.example.org": "203.0.113.8", "half.example.org": "198.51.100.9 203.0.113.8", "mine.example.org": "192.0.2.57",
		"router.example.org": "192.168.1.34", "good.example.org": "198.51.100.9",
	})
	n.at("192.0.2.0/26", "203.0.113.7", "far.example.org", 3)   // an answer that was never asked for
	n.at("192.0.2.0/26", "192.0.2.57", "self.example.org", 3)   // this home
	n.at("192.0.2.0/26", "192.168.1.1", "modem.example.org", 3) // the modem's own page
	names := []string{"abroad.example.org", "half.example.org", "mine.example.org", "router.example.org", "gone.example.org"}
	for _, name := range names {
		n.known(name, 5)
		f.known = append(f.known, name+":443")
	}
	if got, err := f.FindSite(context.Background(), ask(), nil); code(err) != homevpn.CodeNoSite {
		t.Fatalf("%+v, %v", got, err)
	}
	if len(n.checked) != 0 {
		t.Errorf("shook hands with %v", n.checked)
	}
	for _, name := range names {
		if got, err := f.CheckSite(context.Background(), ask(), name); code(err) != homevpn.CodeNoSite {
			t.Errorf("typed %s: %+v, %v", name, got, err)
		}
	}
	n.known("good.example.org", 21)
	f.known = append(f.known, "good.example.org:443")
	got, err := f.FindSite(context.Background(), ask(), nil)
	want := homevpn.Site{Name: "good.example.org", Dest: "good.example.org:443", FoundIn: homevpn.FoundKnown, Ms: 21, Keeps: true}
	if err != nil || got != want {
		t.Fatalf("%+v, %v", got, err)
	}
}

func TestOldCodesAreAskedFor(t *testing.T) {
	f, n := newFinder(map[string]string{"typed.example.org": "198.51.100.9"})
	n.at("192.0.2.0/26", "192.0.2.20", "strict.example.org", 3)
	n.at("198.51.100.0/26", "198.51.100.5", "open.example.org", 14)
	n.strict["192.0.2.20:443"] = true
	q := ask()
	got, err := f.FindSite(context.Background(), q, nil)
	if err != nil || got.Name != "strict.example.org" || got.Keeps {
		t.Fatalf("the first site ever: %+v, %v", got, err)
	}
	q.Keep = []string{"old.example.org"}
	if got, err = f.FindSite(context.Background(), q, nil); err != nil || got.Name != "open.example.org" || !got.Keeps {
		t.Fatalf("with codes handed out: %+v, %v", got, err)
	}
	if !slices.Contains(n.checked, "198.51.100.5:443 old.example.org") {
		t.Errorf("checked %v", n.checked)
	}

	n.known("typed.example.org", 7)
	if got, err = f.CheckSite(context.Background(), q, "typed.example.org"); err != nil || !got.Keeps {
		t.Fatalf("typed: %+v, %v", got, err)
	}
	n.strict["typed.example.org:443"] = true
	if got, err = f.CheckSite(context.Background(), q, "typed.example.org"); err != nil || got.Keeps {
		t.Fatalf("typed, and strict: %+v, %v", got, err)
	}
}

func TestMoreFillsAListFromEveryStage(t *testing.T) {
	f, n := newFinder(map[string]string{"news.example.org": "198.51.100.9", "one.example.org": "192.0.2.21"})
	for i, name := range []string{"one.example.org", "two.example.org", "three.example.org", "four.example.org"} {
		n.at("192.0.2.0/26", netip.AddrFrom4([4]byte{192, 0, 2, byte(21 + i)}).String(), name, int64(5+i))
	}
	n.strict["192.0.2.21:443"] = true
	n.at("198.51.100.0/26", "198.51.100.5", "clinic.example.org", 16)
	n.known("news.example.org", 21)
	n.known("one.example.org", 5) // near and well known: once on the list
	f.known = []string{"news.example.org:443", "one.example.org:443"}
	q := ask()
	q.More = true
	var last homevpn.SiteSearch
	var sizes []int
	got, err := f.FindSite(context.Background(), q, func(s homevpn.SiteSearch) { last = s; sizes = append(sizes, len(s.Found)) })
	if err != nil || got.Name != "two.example.org" {
		t.Fatalf("%+v, %v", got, err)
	}
	want := []homevpn.FoundSite{
		{Name: "two.example.org", FoundIn: homevpn.FoundNearby, Ms: 6, Keeps: true}, {Name: "three.example.org", FoundIn: homevpn.FoundNearby, Ms: 7, Keeps: true},
		{Name: "four.example.org", FoundIn: homevpn.FoundNearby, Ms: 8, Keeps: true}, {Name: "clinic.example.org", FoundIn: homevpn.FoundHosting, Ms: 16, Keeps: true},
		{Name: "news.example.org", FoundIn: homevpn.FoundKnown, Ms: 21, Keeps: true}, {Name: "one.example.org", FoundIn: homevpn.FoundKnown, Ms: 5, Keeps: true},
	}
	slices.SortStableFunc(last.Found[4:], func(a, b homevpn.FoundSite) int { return b.Ms - a.Ms }) // well-known ones come shuffled
	if last.Stage != homevpn.FoundKnown || !slices.Equal(last.Found, want) || !slices.IsSorted(sizes) {
		t.Errorf("list %+v after %v", last, sizes)
	}
}

func TestTheListSaysWhichSitesKeepOldCodes(t *testing.T) {
	f, n := newFinder(nil)
	n.at("192.0.2.0/26", "192.0.2.21", "strict.example.org", 5)
	n.at("192.0.2.0/26", "192.0.2.22", "open.example.org", 6)
	n.at("192.0.2.0/26", "192.0.2.23", "also.example.org", 7)
	n.strict["192.0.2.21:443"] = true
	for _, more := range []bool{false, true} {
		for _, keep := range [][]string{nil, {"old.example.org"}} {
			q := ask()
			q.Keep, q.More = keep, more
			var last homevpn.SiteSearch
			if _, err := f.FindSite(context.Background(), q, func(s homevpn.SiteSearch) { last = s }); err != nil {
				t.Fatal(err)
			}
			got := map[string]bool{}
			for _, s := range last.Found {
				got[s.Name] = s.Keeps
			}
			want := map[string]bool{"strict.example.org": keep == nil, "open.example.org": true, "also.example.org": true}
			if !maps.Equal(got, want) {
				t.Errorf("codes for %v, more %v: %v", keep, more, got)
			}
		}
	}
}

func TestASiteFromTheListIsCheckedWhereItWasFound(t *testing.T) {
	// its name leads abroad too, so only the address will do
	f, n := newFinder(map[string]string{"shop.example.org": "192.0.2.20 203.0.113.8"})
	n.at("192.0.2.0/26", "192.0.2.20", "shop.example.org", 9)
	if _, err := f.FindSite(context.Background(), ask(), nil); err != nil {
		t.Fatal(err)
	}
	got, err := f.CheckSite(context.Background(), ask(), " Shop.Example.org ")
	want := homevpn.Site{Name: "shop.example.org", Dest: "192.0.2.20:443", FoundIn: homevpn.FoundNearby, Ms: 9, Keeps: true}
	if err != nil || got != want {
		t.Fatalf("%+v, %v", got, err)
	}
	// somebody else has the address now: back to the name, which is no good here
	moved := good("shop.example.org", 9)
	moved.CertError = "x509: certificate is valid for other.example.org"
	n.sites["192.0.2.20:443"] = moved
	if got, err = f.CheckSite(context.Background(), ask(), "shop.example.org"); code(err) != homevpn.CodeNoSite {
		t.Fatalf("%+v, %v", got, err)
	}
	// a new search starts a new list
	n.hits = map[string][]*pb.RealityScanHit{}
	_, _ = f.FindSite(context.Background(), ask(), nil)
	if _, ok := f.recall(4, "shop.example.org"); ok {
		t.Error("the old list is still used")
	}
}

func TestATypedSiteOnlyHasToWork(t *testing.T) {
	f, n := newFinder(map[string]string{"plain.example.org": "198.51.100.9", "big.example.org": "198.51.100.9", "shut.example.org": "198.51.100.9"})
	plain, big := good("plain.example.org", 5), good("big.example.org", 5)
	plain.ALPN, big.FlightBytes = "http/1.1", 9632
	n.sites["plain.example.org:443"], n.sites["big.example.org:443"] = plain, big
	got, err := f.CheckSite(context.Background(), ask(), "plain.example.org")
	if err != nil || got.FoundIn != homevpn.FoundByHand || got.Dest != "plain.example.org:443" {
		t.Errorf("without h2: %+v, %v", got, err)
	}
	for _, name := range []string{"big.example.org", "shut.example.org", "https://plain.example.org", "198.51.100.9", "plain", ""} {
		if _, err := f.CheckSite(context.Background(), ask(), name); code(err) != homevpn.CodeNoSite {
			t.Errorf("%q: %v", name, err)
		}
	}
}

func TestAnotherScanAndOneFailureAreWaitedOut(t *testing.T) {
	busy := status.Error(codes.ResourceExhausted, "another scan is running on this node")
	lost := status.Error(codes.Unavailable, "connection reset")
	f, n := newFinder(nil)
	n.at("192.0.2.0/26", "192.0.2.20", "shop.example.org", 9)
	n.scanErrs = []error{busy, busy, lost, busy}
	if got, err := f.FindSite(context.Background(), ask(), nil); err != nil || got.Name != "shop.example.org" {
		t.Fatalf("%+v, %v", got, err)
	}
	// twice in a row is a failure, and no reason to say that no site fits
	n.scanErrs = []error{lost, lost}
	if _, err := f.FindSite(context.Background(), ask(), nil); err == nil || code(err) != "" || !errors.Is(err, lost) {
		t.Fatalf("err %v", err)
	}
	if len(n.scanErrs) != 0 {
		t.Errorf("gave up early, %d left", len(n.scanErrs))
	}
}

func TestAServerThatCantScanUsesAWellKnownSite(t *testing.T) {
	f, n := newFinder(map[string]string{"news.example.org": "198.51.100.9"})
	n.known("news.example.org", 21)
	f.known = []string{"news.example.org:443"}
	n.scanErrs = []error{status.Error(codes.Unimplemented, "unknown")}
	if got, err := f.FindSite(context.Background(), ask(), nil); err != nil || got.FoundIn != homevpn.FoundKnown || len(n.scanned) != 1 {
		t.Fatalf("%+v after %v, %v", got, n.scanned, err)
	}
}

func TestTheSearchEndsAfterFourMinutes(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		f, n := newFinder(nil)
		n.slow = time.Hour
		start := time.Now()
		_, err := f.FindSite(context.Background(), ask(), nil)
		if took := time.Since(start); code(err) != homevpn.CodeNoSite || took > 4*time.Minute {
			t.Errorf("%v after %v", err, took)
		}
	})
	synctest.Test(t, func(t *testing.T) {
		f, n := newFinder(nil)
		n.slow = 20 * time.Second
		n.at("192.0.2.0/26", "192.0.2.20", "strict.example.org", 3)
		n.strict["192.0.2.20:443"] = true
		q := ask()
		q.Keep = []string{"old.example.org"}
		if got, err := f.FindSite(context.Background(), q, nil); err != nil || got.Name != "strict.example.org" || got.Keeps {
			t.Errorf("the best so far: %+v, %v", got, err)
		}
	})
	synctest.Test(t, func(t *testing.T) {
		f, n := newFinder(nil)
		n.slow = time.Hour
		ctx, cancel := context.WithCancel(context.Background())
		time.AfterFunc(time.Minute, cancel)
		if _, err := f.FindSite(ctx, ask(), nil); !errors.Is(err, context.Canceled) {
			t.Errorf("stopped by hand: %v", err)
		}
	})
}
