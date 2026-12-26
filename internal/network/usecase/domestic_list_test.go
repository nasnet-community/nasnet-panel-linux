package usecase

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"slices"
	"strings"
	"testing"
	"time"

	homevpn "github.com/nasnet-community/nasnet-panel-linux/internal/homevpn/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/network/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/network/system"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/nft"
	"gorm.io/gorm"
)

// memDomestic keeps the rows in memory.
type memDomestic struct {
	rows []domain.DomesticAddr
	err  error
}

func (m *memDomestic) List(context.Context) ([]domain.DomesticAddr, error) {
	return slices.Clone(m.rows), m.err
}

func (m *memDomestic) Save(_ context.Context, a *domain.DomesticAddr) error {
	if a.ID == 0 {
		a.ID = uint(len(m.rows) + 1)
		m.rows = append(m.rows, *a)
		return nil
	}
	i := slices.IndexFunc(m.rows, func(r domain.DomesticAddr) bool { return r.ID == a.ID })
	if i < 0 {
		return gorm.ErrRecordNotFound
	}
	m.rows[i] = *a
	return nil
}

func (m *memDomestic) Delete(_ context.Context, id uint) error {
	m.rows = slices.DeleteFunc(m.rows, func(r domain.DomesticAddr) bool { return r.ID == id })
	return nil
}

func TestWithOwn_NeverOverlaps(t *testing.T) {
	own := []netip.Prefix{
		netip.MustParsePrefix("203.0.113.7/32"),  // inside the next one
		netip.MustParsePrefix("203.0.113.0/24"),  // swallows one of the list
		netip.MustParsePrefix("198.51.100.9/32"), // on the list since
		netip.MustParsePrefix("192.0.2.1/32"),
	}
	got := withOwn([]string{"5.22.0.0/17", "203.0.113.64/26", "198.51.100.0/24"}, own)
	want := []string{"5.22.0.0/17", "198.51.100.0/24", "203.0.113.0/24", "192.0.2.1/32"}
	if !slices.Equal(got, want) {
		t.Errorf("got %v, want %v", got, want)
	}
}

func ownList(t *testing.T) (*networkUsecase, *memDomestic, *nft.FakeApplier) {
	t.Helper()
	u, repo, fa := newRangesUsecase(t, nil), &memDomestic{}, &nft.FakeApplier{}
	u.DomesticRepo, u.Nft = repo, nft.NewManager(fa)
	lan := testLAN()
	u.LANRepo, u.IfRepo = &stubLANRepo{cfg: &lan}, &flowIfRepo{}
	cacheRanges(t, u, "5.22.0.0/17", "198.51.100.0/24")
	_, err := u.domesticSets(t.Context())
	setsBuilt(t, err)
	return u, repo, fa
}

func TestSaveDomesticAddr_AppliesAtOnceAndOutlivesTheList(t *testing.T) {
	u, repo, fa := ownList(t)
	ctx := t.Context()
	bank := netip.MustParseAddr("203.0.113.7")
	if u.IsDomesticAddr(ctx, bank) {
		t.Fatal("domestic before it was added")
	}
	if err := u.SaveDomesticAddr(ctx, domain.DomesticAddr{Address: "203.0.113.0/24", Note: "bank"}); err != nil {
		t.Fatal(err)
	}
	if !u.IsDomesticAddr(ctx, bank) || len(fa.Applied) == 0 || !strings.Contains(fa.Applied[len(fa.Applied)-1], "203.0.113.0/24") {
		t.Fatalf("it isn't in use: %v", fa.Applied)
	}
	// a new list doesn't know it
	cacheRanges(t, u, "5.22.0.0/17")
	if err := u.renewDomesticSets(ctx); err != nil {
		t.Fatal(err)
	}
	if !u.IsDomesticAddr(ctx, bank) {
		t.Error("a new list dropped it")
	}
	v, err := u.DomesticList(ctx)
	if err != nil || len(v.Own) != 1 {
		t.Errorf("%+v, %v", v, err)
	}
	// smaller works too, its own old range is no reason against it
	if err := u.SaveDomesticAddr(ctx, domain.DomesticAddr{ID: 1, Address: "203.0.113.64/26"}); err != nil {
		t.Fatal(err)
	}
	if u.IsDomesticAddr(ctx, bank) {
		t.Error("the old range is still in use")
	}
	if err := u.DeleteDomesticAddr(ctx, 1); err != nil || len(repo.rows) != 0 {
		t.Fatalf("%+v, %v", repo.rows, err)
	}
	if u.IsDomesticAddr(ctx, netip.MustParseAddr("203.0.113.65")) {
		t.Error("a removed range is still in use")
	}
}

func TestSaveDomesticAddr_Refuses(t *testing.T) {
	u, repo, _ := ownList(t)
	repo.rows = []domain.DomesticAddr{{ID: 1, Address: "203.0.113.0/24"}}
	for typed, why := range map[string]string{
		"198.51.100.9":   "domestic already",
		"203.0.113.7":    "domestic already",
		"8.8.8.0/24":     "through the VPN",
		"1.1.1.1":        "through the VPN",
		"0.0.0.0/0":      "too wide",
		"192.168.1.0/24": "private",
		"bank.example":   "Enter an IPv4",
	} {
		err := u.SaveDomesticAddr(t.Context(), domain.DomesticAddr{Address: typed})
		if !errors.Is(err, ErrValidationFailed) || !strings.Contains(err.Error(), why) {
			t.Errorf("%s: %v", typed, err)
		}
	}
	if len(repo.rows) != 1 {
		t.Errorf("saved %+v", repo.rows)
	}
}

// What can't be read goes through the VPN, and is looked for again.
func TestDomesticSets_WithoutTheOwnOnes(t *testing.T) {
	u, repo, _ := ownList(t)
	repo.rows, repo.err = []domain.DomesticAddr{{ID: 1, Address: "203.0.113.7"}}, errors.New("locked")
	u.setsBuilt = false
	if !u.IsDomesticAddr(t.Context(), netip.MustParseAddr("5.22.0.1")) || u.IsDomesticAddr(t.Context(), netip.MustParseAddr("203.0.113.7")) {
		t.Error("the list itself has to stay")
	}
	repo.err = nil
	if !u.IsDomesticAddr(t.Context(), netip.MustParseAddr("203.0.113.7")) {
		t.Error("it is never looked for again")
	}
}

func TestUpdateDomesticList_SaysWhatHappened(t *testing.T) {
	body, code := "", http.StatusOK
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(code)
		_, _ = w.Write([]byte(body))
	}))
	defer srv.Close()
	u := newRangesUsecase(t, srv)
	_, err := u.domesticSets(t.Context())
	setsBuilt(t, err)

	failing := func() bool {
		v, err := u.DomesticList(t.Context())
		if err != nil {
			t.Fatal(err)
		}
		return v.Failing
	}
	body = "0.0.0.0/0\n"
	if err := u.UpdateDomesticList(t.Context()); !errors.Is(err, errListBad) {
		t.Errorf("everything as a list: %v", err)
	}
	body = "5.22.0.0/17\n"
	if err := u.UpdateDomesticList(t.Context()); !errors.Is(err, errListBad) {
		t.Errorf("half a list: %v", err)
	}
	code = http.StatusBadGateway
	if err := u.UpdateDomesticList(t.Context()); !errors.Is(err, errListDownload) {
		t.Errorf("no list: %v", err)
	}
	// whoever pressed the button knows, the card is for the weekly download
	if failing() {
		t.Error("the card says it too")
	}
	for i := range listFailsShown {
		if failing() {
			t.Errorf("the card says it after %d failures", i)
		}
		u.domesticList.weekly(errors.New("no route"))
	}
	if !failing() {
		t.Error("the card says nothing")
	}
	var full strings.Builder
	for i := range 2100 {
		fmt.Fprintf(&full, "198.%d.%d.%d/27\n", 18+i/2048, i/8%256, i%8*32)
	}
	body, code = full.String(), http.StatusOK
	if err := u.UpdateDomesticList(t.Context()); err != nil || failing() {
		t.Errorf("the line stays after a good download: %v, %v", failing(), err)
	}
}

// The timer could be putting the old rules back at the same moment.
func TestDomesticList_WaitsForTheNetwork(t *testing.T) {
	u, repo, fa := ownList(t)
	unlock, err := system.TryNetworkLock(u.Paths)
	if err != nil {
		t.Fatal(err)
	}
	defer func(was time.Duration) { busyWait = was }(busyWait)
	busyWait = 200 * time.Millisecond
	own := domain.DomesticAddr{Address: "203.0.113.0/24"}
	if err := u.SaveDomesticAddr(t.Context(), own); !errors.Is(err, homevpn.ErrNetworkBusy) || len(repo.rows) != 0 {
		t.Errorf("%v, %+v", err, repo.rows)
	}
	if err := listTrouble(u.renewDomesticSets(t.Context())); !errors.Is(err, homevpn.ErrNetworkBusy) || len(fa.Applied) != 0 {
		t.Errorf("%v, %v", err, fa.Applied)
	}
	unlock()
	if err := u.SaveDomesticAddr(t.Context(), own); err != nil || len(repo.rows) != 1 {
		t.Errorf("%v, %+v", err, repo.rows)
	}
	if err := system.WriteMarker(u.Paths, system.Marker{PlanID: 3}); err != nil {
		t.Fatal(err)
	}
	if err := u.DeleteDomesticAddr(t.Context(), 1); !errors.Is(err, homevpn.ErrNetworkBusy) || len(repo.rows) != 1 {
		t.Errorf("in the middle of a change: %v, %+v", err, repo.rows)
	}
}

// 10.x is a common place for a VPN's own DNS server. Asked for by hand, it must not
// be looked for on the home line.
func TestPrivateNets_StayInTheirVPN(t *testing.T) {
	with := func(dns, addr string, allowed ...string) tunnel {
		return tunnel{Config: &domain.WireGuardConfig{DNS: dns, Address: addr, Peer: domain.WGPeerConfig{AllowedIPs: allowed}}}
	}
	pool := vpnPool{Tunnels: []tunnel{
		with("10.64.0.1", "10.66.0.2/24", "0.0.0.0/0", "172.20.0.0/16"),
		with("10.66.0.1", "10.66.0.9/32", "0.0.0.0/0"),
		with("192.0.2.53", "", "::/0"), with("", "100.64.0.2/32"),
	}}
	got := pool.RouteState()
	if want := []string{"172.20.0.0/16", "10.66.0.0/24", "10.64.0.1/32"}; !slices.Equal(got.Nets, want) {
		t.Errorf("got %v, want %v", got.Nets, want)
	}
	for ip, home := range map[string]bool{"10.64.0.1": false, "10.66.0.7": false, "172.20.3.4": false, "10.64.0.2": true, "192.168.1.1": true} {
		if overHomeLine(ip, got) != home {
			t.Errorf("%s over the home line: %v", ip, !home)
		}
	}
	lan, fa := testLAN(), &nft.FakeApplier{}
	if err := ApplyLANNftState(t.Context(), nft.NewManager(fa), &lan, twoUplinks(), nil, got); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(fa.Applied[0], "ip daddr != 192.168.100.0/24 ip daddr != { 172.20.0.0/16, 10.66.0.0/24, 10.64.0.1/32 } meta mark set") {
		t.Error(fa.Applied[0])
	}
}

func TestTrace_PrivateAddressesTakeTheHomeLine(t *testing.T) {
	u := newTraceFixture(t, traceOpts{})
	for ip, want := range map[string]uint32{"10.30.0.9": 0x10000, "192.168.100.1": 0x20000, "100.64.0.1": 0x20000, "8.8.8.8": 0x20000} {
		if got, steps := u.traceMark(t.Context(), "lan", ip); got != want {
			t.Errorf("%s has mark %#x: %+v", ip, got, steps)
		}
	}
}
