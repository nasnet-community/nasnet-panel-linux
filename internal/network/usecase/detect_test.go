package usecase

import (
	"context"
	"encoding/json"
	"errors"
	"net"
	"net/netip"
	"os"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"gorm.io/gorm"

	"github.com/nasnet-community/nasnet-panel-linux/internal/network/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/network/system"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/starlink"
)

func init() {
	detectTick, settleStep = 5*time.Millisecond, time.Millisecond
	cableWait, addressWait, stationWait = 60*time.Millisecond, 60*time.Millisecond, 60*time.Millisecond
	detectGateMax, scanWait, listenRetry = 40*time.Millisecond, time.Millisecond, time.Millisecond
}

// roleRepo is stubIfRepo with roles that stick.
type roleRepo struct {
	*stubIfRepo
	mu sync.Mutex
}

func (r *roleRepo) List(context.Context) ([]domain.NetworkInterface, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	return append([]domain.NetworkInterface(nil), r.rows...), nil
}

func (r *roleRepo) SetRoleTx(_ context.Context, _ *gorm.DB, id uint, role domain.InterfaceRole, slot domain.UplinkSlot) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	for i := range r.rows {
		if r.rows[i].ID == id {
			r.rows[i].Role, r.rows[i].Slot = role, slot
		}
	}
	return nil
}

// Where a test's dish sits.
const (
	dishBehindRouter = "router" // the port's gateway knows the way
	dishOnCable      = "cable"  // answers only its own network
)

// world is what is on the far side of every port.
type world struct {
	mu     sync.Mutex
	dish   map[string]string
	public map[string]string
	// dialled counts the sockets per port; marked those with a table of ours.
	dialled map[string]int
	marked  map[string]int
}

type farConn struct {
	net.Conn
	ifName string
}

func (farConn) Close() error { return nil }

func (w *world) dial(_ context.Context, p *system.LinePath, ifName, _, addr string) (net.Conn, error) {
	w.mu.Lock()
	defer w.mu.Unlock()
	w.dialled[ifName]++
	if p != nil {
		w.marked[ifName]++
	}
	if addr != starlink.DefaultDishAddress {
		return farConn{ifName: ifName}, nil
	}
	near := p != nil && p.Direct.IsValid() && netip.MustParsePrefix("192.168.100.0/24").Contains(p.DirectSource)
	routed := p == nil || (p.Gateway.IsValid() && !p.Direct.IsValid())
	if (w.dish[ifName] == dishOnCable && near) || (w.dish[ifName] == dishBehindRouter && routed) {
		return farConn{ifName: ifName}, nil
	}
	return nil, errors.New("no route to host")
}

func (w *world) count(m map[string]int, ifName string) int {
	w.mu.Lock()
	defer w.mu.Unlock()
	return m[ifName]
}

func (w *world) Dish(ctx context.Context, dial lineDial) bool {
	_, err := dial(ctx, "tcp4", starlink.DefaultDishAddress)
	return err == nil
}

func (w *world) PublicAddr(ctx context.Context, dial lineDial, _ []netip.Addr) netip.Addr {
	c, err := dial(ctx, "tcp4", "api:443")
	if err != nil {
		return netip.Addr{}
	}
	w.mu.Lock()
	defer w.mu.Unlock()
	a, _ := netip.ParseAddr(w.public[c.(farConn).ifName])
	return a
}

// reach plays the probe targets per port.
type reach struct {
	domestic, foreign map[string]bool
	cfg               HealthConfig
}

func (r reach) ProbeTarget(_ context.Context, ifName string, _ uint32, t ProbeTarget) ProbeResult {
	up := r.foreign[ifName]
	for _, d := range r.cfg.TargetsDomestic {
		if d == t {
			up = r.domestic[ifName]
		}
	}
	return ProbeResult{Target: t, OK: up}
}

type detectFixture struct {
	*networkUsecase
	k     *system.FakeLineKernel
	back  *system.FakeBackend
	far   *world
	reach reach
	repo  *roleRepo
}

const browser = "192.168.1.20"

func ethRow(id uint, name string) domain.NetworkInterface {
	return domain.NetworkInterface{ID: id, Key: name, IfName: name, Source: "eth_pci", Present: true,
		Role: domain.RoleUnassigned}
}

func offer(addr, gw string) *system.DHCPLease {
	return &system.DHCPLease{Addr: netip.MustParsePrefix(addr), Gateway: netip.MustParseAddr(gw),
		Server: netip.MustParseAddr(gw)}
}

// newDetectFixture is a box with four ports. The browser comes in on enp1s0.
func newDetectFixture(t *testing.T) *detectFixture {
	t.Helper()
	applier, _, p := newApplier(t)
	f := &detectFixture{k: system.NewFakeLineKernel(), back: system.NewFakeBackend(),
		far: &world{dish: map[string]string{}, public: map[string]string{}, dialled: map[string]int{}, marked: map[string]int{}},
		repo: &roleRepo{stubIfRepo: &stubIfRepo{rows: []domain.NetworkInterface{
			ethRow(4, "enp10s0"), ethRow(1, "enp1s0"), ethRow(2, "enp2s0"), ethRow(3, "enp3s0"),
			{ID: 5, Key: "wlp4s0", IfName: "wlp4s0", Source: "wifi_pci", PhyName: "phy0", Present: true,
				Role: domain.RoleUnassigned},
		}}},
	}
	f.networkUsecase = &networkUsecase{Deps: Deps{IfRepo: f.repo, WifiRepo: &memWifiRepo{}, Backend: f.back,
		Station: system.NewFakeStationClient(), Air: &system.FakeAir{}, Lines: f.k, Paths: p}}
	f.applier = applier
	f.reach = reach{domestic: map[string]bool{}, foreign: map[string]bool{}, cfg: f.healthConfigSnapshot()}
	f.Prober, f.asker, f.k.DialFn = f.reach, f.far, f.far.dial
	applier.Before = func(ctx context.Context) { _ = f.StopDetect(ctx) }
	cacheRanges(t, f.networkUsecase, "198.51.100.0/24")

	for i, name := range []string{"enp1s0", "enp2s0", "enp3s0", "enp10s0", "wlp4s0"} {
		f.k.Lines[name] = &system.FakeLine{State: system.LinkState{Index: i + 1}}
		for _, key := range []string{"net.ipv4.conf.%.arp_ignore", "net.ipv4.conf.%.arp_announce",
			"net.ipv4.conf.%.rp_filter", "net.ipv6.conf.%.disable_ipv6"} {
			f.back.Sysctls[strings.Replace(key, "%", name, 1)] = "0"
		}
	}
	f.k.Lines["enp1s0"].State = system.LinkState{Index: 1, Up: true, Carrier: true, SpeedMbit: 1000, Managed: true}
	f.back.AddrList = []system.Addr{{IfName: "enp1s0", CIDR: "192.168.1.1/24"}}
	f.back.RouteGetFn = func(string, uint32) (*system.Route, error) { return &system.Route{OifName: "enp1s0"}, nil }
	t.Cleanup(func() { _ = f.StopDetect(context.Background()) })
	return f
}

// plugIn puts a line on an idle port; its cable shows once the port is up.
func (f *detectFixture) plugIn(name, addr, gw string) {
	f.k.Lines[name].PlugsIn = true
	if addr != "" {
		f.k.Lines[name].Offer = offer(addr, gw)
	}
}

func (f *detectFixture) state(t *testing.T) *DetectView {
	t.Helper()
	v, err := f.DetectState(context.Background(), browser)
	if err != nil {
		t.Fatal(err)
	}
	return v
}

func (f *detectFixture) until(t *testing.T, what string, ok func(*DetectView) bool) *DetectView {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for {
		v := f.state(t)
		if ok(v) {
			return v
		}
		if time.Now().After(deadline) {
			b, _ := json.MarshalIndent(v, "", " ")
			t.Fatalf("never got to: %s\n%s", what, b)
		}
		time.Sleep(2 * time.Millisecond)
	}
}

// look runs one search to its end.
func (f *detectFixture) look(t *testing.T) *DetectView {
	t.Helper()
	v, err := f.StartDetect(context.Background(), true, browser)
	if err != nil {
		t.Fatal(err)
	}
	if v.State != "running" || v.SecondsLeft < 1 || v.StartedAt == nil {
		t.Fatalf("a started search says %+v", v)
	}
	return f.until(t, "done", func(v *DetectView) bool { return v.State == "done" })
}

func port(t *testing.T, v *DetectView, name string) DetectPort {
	t.Helper()
	for _, p := range v.Ports {
		if p.IfName == name {
			return p
		}
	}
	t.Fatalf("no port %s in %+v", name, v.Ports)
	return DetectPort{}
}

func idOf(p *uint) uint {
	if p == nil {
		return 0
	}
	return *p
}

// clean fails when anything of the search is still there.
func (f *detectFixture) clean(t *testing.T) {
	t.Helper()
	if n := f.k.Busy(); n != 0 {
		t.Errorf("%d tables or addresses were left: open %v, given %v", n, f.k.Open, f.k.Given)
	}
	for key, val := range f.back.Sysctls {
		if val != "0" {
			t.Errorf("%s was left at %s", key, val)
		}
	}
	for name, l := range f.k.Lines {
		if name != "enp1s0" && l.State.Up {
			t.Errorf("%s was left up", name)
		}
	}
	if _, err := os.Stat(f.leftPath()); !os.IsNotExist(err) {
		t.Errorf("the note is still there: %v", err)
	}
}

// Every dish has the same address, so two ports at once is the hard case.
func TestDetect_TwoDishesAtTheSameAddress(t *testing.T) {
	f := newDetectFixture(t)
	f.plugIn("enp2s0", "192.168.1.50/24", "192.168.1.1")
	f.far.dish["enp2s0"] = dishBehindRouter
	f.plugIn("enp3s0", "100.70.0.9/10", "100.64.0.1")
	f.far.dish["enp3s0"] = dishOnCable
	// Neither gets an answer before both are asking
	both := map[string]*sync.Once{"enp2s0": {}, "enp3s0": {}}
	var asking sync.WaitGroup
	asking.Add(len(both))
	f.k.DialFn = func(ctx context.Context, p *system.LinePath, ifName, network, addr string) (net.Conn, error) {
		if once := both[ifName]; once != nil {
			once.Do(asking.Done)
			asking.Wait()
		}
		return f.far.dial(ctx, p, ifName, network, addr)
	}

	v := f.look(t)
	if !v.DishFound || !port(t, v, "enp2s0").Dish || !port(t, v, "enp3s0").Dish {
		t.Fatalf("a dish was missed: %+v", v.Ports)
	}
	if f.k.MaxOpen < 2 {
		t.Errorf("the ports were not looked at together")
	}
	if port(t, v, "enp10s0").Dish || port(t, v, "enp1s0").Dish {
		t.Error("a dish turned up on a port without one")
	}
	if n := f.k.Busy(); n != 0 {
		t.Errorf("%d tables or addresses outlived the check", n)
	}
	if f.k.Count(f.k.Released, "enp2s0") != 1 || f.k.Count(f.k.Released, "enp3s0") != 1 {
		t.Error("an address was not handed back")
	}
	if err := f.StopDetect(context.Background()); err != nil {
		t.Fatal(err)
	}
	f.clean(t)
}

func TestDetect_ADishSettlesIt(t *testing.T) {
	f := newDetectFixture(t)
	f.plugIn("enp2s0", "10.0.0.5/24", "10.0.0.1")
	f.far.public["enp2s0"] = "198.51.100.7"
	// No signal: the dish answers but there is no internet and no address
	f.plugIn("enp3s0", "", "")
	f.far.dish["enp3s0"] = dishOnCable

	v := f.look(t)
	names := []string{}
	for _, p := range v.Ports {
		names = append(names, p.IfName)
	}
	if strings.Join(names, " ") != "enp1s0 enp2s0 enp3s0 enp10s0" {
		t.Errorf("order = %v", names)
	}
	p2, p3 := port(t, v, "enp2s0"), port(t, v, "enp3s0")
	if p2.Guess != "domestic" || p2.Reason != "domestic_address" || p2.PublicIP != "198.51.100.7" ||
		p2.Address != "10.0.0.5" || p2.Gateway != "10.0.0.1" || p2.State != "done" || !p2.Cable {
		t.Errorf("domestic port = %+v", p2)
	}
	if p3.Guess != "starlink" || p3.Reason != "dish" || p3.Address != "" {
		t.Errorf("starlink port = %+v", p3)
	}
	if p := port(t, v, "enp10s0"); p.State != "no_cable" || p.Guess != "home" || p.Cable || p.CableChangedAt != nil {
		t.Errorf("empty port = %+v", p)
	}
	s := v.Suggestion
	if s.Setup != "two_lines" || idOf(s.DomesticID) != 2 || idOf(s.StarlinkID) != 3 || !s.Sure {
		t.Errorf("suggestion = %+v", s)
	}
	if len(s.HomeIDs) != 2 || s.HomeIDs[0] != 1 || s.HomeIDs[1] != 4 {
		t.Errorf("home = %v", s.HomeIDs)
	}
	// Raising a port is not somebody plugging a cable in
	if p2.CableChangedAt != nil {
		t.Errorf("cable_changed_at = %v on a cable nobody touched", p2.CableChangedAt)
	}
}

func TestDetect_NoDishIsOnlyAGuess(t *testing.T) {
	f := newDetectFixture(t)
	f.plugIn("enp2s0", "100.70.0.9/10", "100.64.0.1")
	f.far.public["enp2s0"] = "203.0.113.70"
	f.plugIn("enp3s0", "10.0.0.5/24", "10.0.0.1")
	f.far.public["enp3s0"] = "198.51.100.7"

	v := f.look(t)
	if s := v.Suggestion; s.Setup != "two_lines" || idOf(s.DomesticID) != 3 || idOf(s.StarlinkID) != 2 || s.Sure {
		t.Errorf("suggestion = %+v", s)
	}
	if v.DishFound {
		t.Error("dish_found without a dish")
	}
	if p := port(t, v, "enp2s0"); p.Reason != "foreign_address" {
		t.Errorf("reason = %q", p.Reason)
	}
}

// The port the browser came in on is looked at, never changed.
func TestDetect_LeavesTheBrowsersPortAlone(t *testing.T) {
	f := newDetectFixture(t)
	f.back.Routes = []system.Route{{Dest: "default", Gateway: "192.168.1.254", OifName: "enp1s0", Table: 254}}
	f.far.public["enp1s0"] = "198.51.100.9"
	f.far.dish["enp1s0"] = dishBehindRouter

	v := f.look(t)
	p := port(t, v, "enp1s0")
	if !p.You || p.PublicIP != "198.51.100.9" || p.Gateway != "192.168.1.254" || !p.Dish {
		t.Errorf("port = %+v", p)
	}
	if n := f.far.count(f.far.marked, "enp1s0"); n != 0 || f.far.count(f.far.dialled, "enp1s0") == 0 {
		t.Errorf("%d sockets went through a table of ours", n)
	}
	if f.k.Raised["enp1s0"] != 0 || f.k.Released["enp1s0"] != 0 || f.back.Sysctls["net.ipv4.conf.enp1s0.arp_ignore"] != "0" {
		t.Error("the browser's port was changed")
	}
	for _, other := range v.Ports {
		if other.You && other.IfName != "enp1s0" {
			t.Errorf("%s says it is the browser's too", other.IfName)
		}
	}
}

// Behind the home bridge the browser's port is the member its card is on.
func TestPeerPort_BehindTheBridge(t *testing.T) {
	f := newDetectFixture(t)
	f.LANRepo = &stubLANRepo{cfg: &domain.LANConfig{BridgeName: "lan0", Enabled: true}}
	f.back.RouteGetFn = func(string, uint32) (*system.Route, error) { return &system.Route{OifName: "lan0"}, nil }
	f.Devices = &system.FakeDeviceSource{
		NeighRows: []system.Neighbour{{IP: browser, MAC: "aa:bb:cc:00:00:01"}},
		FDBRows:   []system.FDBEntry{{MAC: "AA:BB:CC:00:00:01", Port: "enp3s0"}},
	}
	if got := f.peerPort(context.Background(), browser); got != "enp3s0" {
		t.Errorf("port = %q", got)
	}
	if got := f.peerPort(context.Background(), "fe80::1%enp2s0"); got != "enp2s0" {
		t.Errorf("link-local peer: port = %q", got)
	}
	if got := f.peerPort(context.Background(), "127.0.0.1"); got != "" {
		t.Errorf("a proxy on this box: port = %q", got)
	}
}

func TestDetect_PortsWithARoleAreOnlyRead(t *testing.T) {
	f := newDetectFixture(t)
	f.repo.rows[2].Role, f.repo.rows[2].Slot = domain.RoleWAN, domain.SlotDomestic // enp2s0
	f.k.Lines["enp2s0"].State = system.LinkState{Index: 2, Up: true, Carrier: true}
	f.k.Lines["enp2s0"].Offer = offer("10.0.0.5/24", "10.0.0.1")
	f.back.AddrList = append(f.back.AddrList, system.Addr{IfName: "enp2s0", CIDR: "10.0.0.77/24"})
	f.plugIn("enp3s0", "", "")
	f.far.dish["enp3s0"] = dishOnCable

	v := f.look(t)
	p := port(t, v, "enp2s0")
	if p.Reason != "in_use" || p.Role != "wan" || p.Address != "10.0.0.77" || p.Guess != "domestic" {
		t.Errorf("port = %+v", p)
	}
	if f.k.Raised["enp2s0"] != 0 || f.k.Released["enp2s0"] != 0 || f.far.count(f.far.marked, "enp2s0") != 0 {
		t.Error("a port in use was changed")
	}
	if s := v.Suggestion; idOf(s.DomesticID) != 2 || idOf(s.StarlinkID) != 3 {
		t.Errorf("suggestion = %+v", s)
	}
	_ = f.StopDetect(context.Background())
	if f.k.Lowered["enp2s0"] != 0 {
		t.Error("a port in use was taken down")
	}
}

// networkd asks for an address on its own; a second asker would upset it.
func TestDetect_ReadsWhatNetworkdAlreadyHas(t *testing.T) {
	f := newDetectFixture(t)
	f.k.Lines["enp2s0"].State = system.LinkState{Index: 2, Up: true, Carrier: true, Managed: true}
	f.k.Lines["enp2s0"].Offer = offer("10.0.0.5/24", "10.0.0.1")
	f.back.AddrList = append(f.back.AddrList, system.Addr{IfName: "enp2s0", CIDR: "10.0.0.77/24"})
	f.back.Routes = []system.Route{{Dest: "default", Gateway: "10.0.0.1", OifName: "enp2s0", Table: 254}}
	f.far.public["enp2s0"] = "198.51.100.7"

	p := port(t, f.look(t), "enp2s0")
	if p.Address != "10.0.0.77" || p.Gateway != "10.0.0.1" || p.Guess != "domestic" {
		t.Errorf("port = %+v", p)
	}
	if f.k.Released["enp2s0"] != 0 {
		t.Error("a second address was asked for")
	}
}

func TestDetect_LiveCable(t *testing.T) {
	f := newDetectFixture(t)
	f.plugIn("enp3s0", "", "")
	f.far.dish["enp3s0"] = dishOnCable
	f.look(t)

	f.k.Plug("enp3s0", false)
	v := f.state(t)
	p := port(t, v, "enp3s0")
	if p.Cable || p.State != "no_cable" || p.CableChangedAt == nil || time.Since(*p.CableChangedAt) > 2*time.Second {
		t.Fatalf("a pulled cable shows as %+v", p)
	}
	if v.State != "done" || idOf(v.Suggestion.StarlinkID) != 3 {
		t.Errorf("pulling a cable to find its port changed the answer: %+v", v)
	}

	// Moved to another port: that one is looked at by itself
	f.far.mu.Lock()
	f.far.dish = map[string]string{"enp10s0": dishOnCable}
	f.far.mu.Unlock()
	f.k.Plug("enp10s0", true)
	v = f.until(t, "the new port checked", func(v *DetectView) bool {
		return v.State == "done" && port(t, v, "enp10s0").Dish
	})
	if s := v.Suggestion; idOf(s.StarlinkID) != 4 || !s.Sure {
		t.Errorf("suggestion = %+v", s)
	}
}

// Out and back in between two looks at the ports: whatever is on that cable now
// has to be asked again.
func TestDetect_AQuickSwapIsLookedAtAgain(t *testing.T) {
	f := newDetectFixture(t)
	f.plugIn("enp2s0", "10.0.0.5/24", "10.0.0.1")
	f.look(t)
	f.far.mu.Lock()
	f.far.dish["enp2s0"] = dishBehindRouter
	f.far.mu.Unlock()
	time.Sleep(5 * detectTick) // the watch has seen the cable by now
	f.k.Plug("enp2s0", false)
	f.k.Plug("enp2s0", true)
	f.until(t, "the port asked again", func(v *DetectView) bool { return v.State == "done" && port(t, v, "enp2s0").Dish })
}

// Ports that never answer take the longest. They may not keep a line waiting.
func TestDetect_SilentPortsDontHoldUpALine(t *testing.T) {
	f := newDetectFixture(t)
	f.k.LeaseDelay = time.Second
	want := []string{"enp2s0", "enp3s0", "enp10s0"}
	for i, name := range []string{"enp5s0", "enp6s0", "enp7s0"} {
		f.repo.rows = append(f.repo.rows, ethRow(uint(20+i), name))
		f.k.Lines[name] = &system.FakeLine{State: system.LinkState{Index: 20 + i}}
		want = append(want, name)
	}
	for _, name := range want {
		f.plugIn(name, "", "")
	}
	if _, err := f.StartDetect(context.Background(), true, browser); err != nil {
		t.Fatal(err)
	}
	f.until(t, "all of them asked at once", func(v *DetectView) bool {
		return !slices.ContainsFunc(want, func(n string) bool { return port(t, v, n).State != portChecking })
	})
}

// The browser's own cable can wobble too, and that port still isn't ours.
func TestDetect_TheBrowsersCableComesBack(t *testing.T) {
	f := newDetectFixture(t)
	f.back.Routes = []system.Route{{Dest: "default", Gateway: "192.168.1.254", OifName: "enp1s0", Table: 254}}
	f.look(t)
	asked := f.far.count(f.far.dialled, "enp1s0")
	f.k.Plug("enp1s0", false)
	f.k.Plug("enp1s0", true)
	f.until(t, "asked again", func(v *DetectView) bool {
		return v.State == "done" && f.far.count(f.far.dialled, "enp1s0") > asked
	})
	if n := f.far.count(f.far.marked, "enp1s0"); n != 0 {
		t.Errorf("%d sockets went through a table of ours", n)
	}
}

// A cable that arrives while other ports are still being asked gets its turn.
func TestDetect_ACablePluggedInDuringALook(t *testing.T) {
	f := newDetectFixture(t)
	f.plugIn("enp2s0", "10.0.0.5/24", "10.0.0.1")
	f.k.LeaseDelay = 300 * time.Millisecond
	f.far.dish["enp3s0"] = dishOnCable
	if _, err := f.StartDetect(context.Background(), true, browser); err != nil {
		t.Fatal(err)
	}
	f.until(t, "the empty port given up on", func(v *DetectView) bool {
		f.detect.mu.Lock()
		defer f.detect.mu.Unlock()
		return f.detect.checks[3].checked
	})
	f.k.Plug("enp3s0", true)
	f.until(t, "the new cable asked", func(v *DetectView) bool { return v.State == "done" && port(t, v, "enp3s0").Dish })
}

// Out and in again between two looks still counts: the kernel keeps the number.
func TestDetect_AQuickPullStillShows(t *testing.T) {
	f := newDetectFixture(t)
	if p := port(t, f.state(t), "enp1s0"); p.CableChangedAt != nil {
		t.Fatalf("changed_at = %v before anything happened", p.CableChangedAt)
	}
	f.k.Plug("enp1s0", false)
	f.k.Plug("enp1s0", true)
	if p := port(t, f.state(t), "enp1s0"); !p.Cable || p.CableChangedAt == nil {
		t.Errorf("port = %+v", p)
	}
}

func TestStartDetect_KeepsAFreshAnswer(t *testing.T) {
	f := newDetectFixture(t)
	f.plugIn("enp2s0", "10.0.0.5/24", "10.0.0.1")
	f.look(t)
	v, err := f.StartDetect(context.Background(), false, browser)
	if err != nil || v.State != "done" || f.k.Count(f.k.Released, "enp2s0") != 1 {
		t.Fatalf("a fresh answer was thrown away: %+v, %v", v, err)
	}
	f.look(t) // force
	if n := f.k.Count(f.k.Released, "enp2s0"); n != 2 {
		t.Errorf("looked %d times, want 2", n)
	}
}

// An apply can't wait for a slow modem, and must find nothing in its way.
func TestDetect_AnApplyStopsIt(t *testing.T) {
	f := newDetectFixture(t)
	f.plugIn("enp2s0", "10.0.0.5/24", "10.0.0.1")
	f.k.LeaseDelay = time.Minute
	if _, err := f.StartDetect(context.Background(), false, browser); err != nil {
		t.Fatal(err)
	}
	f.until(t, "checking", func(v *DetectView) bool { return port(t, v, "enp2s0").State == "checking" })

	ran := false
	began := time.Now()
	_, err := f.applier.Apply(context.Background(), system.Plan{Ops: []system.Op{{Desc: "look",
		Do: func(context.Context) error { ran = true; f.clean(t); return nil }}}}, false)
	if err != nil || !ran {
		t.Fatalf("ran = %v, err = %v", ran, err)
	}
	if took := time.Since(began); took > 3*time.Second {
		t.Errorf("the apply waited %s", took)
	}
	if v := f.state(t); v.State != "idle" {
		t.Errorf("state = %q after an apply", v.State)
	}
	// And nothing starts while that change waits to be confirmed
	if _, err := f.StartDetect(context.Background(), true, browser); !errors.Is(err, ErrDetectBusy) {
		t.Errorf("err = %v, want busy", err)
	}
	if f.k.Raised["enp2s0"] != 1 {
		t.Error("a port was raised while a change waits")
	}
}

// A panel that died mid-search left its note; the next start puts things back.
func TestCleanDetect_AfterACrash(t *testing.T) {
	f := newDetectFixture(t)
	f.plugIn("enp2s0", "10.0.0.5/24", "10.0.0.1")
	f.plugIn("enp3s0", "10.0.1.5/24", "10.0.1.1")
	f.look(t)
	if b, err := os.ReadFile(f.leftPath()); err != nil || !strings.Contains(string(b), "enp2s0") {
		t.Fatalf("no note to go by: %s, %v", b, err)
	}

	next := &networkUsecase{Deps: f.Deps}
	// It became a line in the meantime, so it isn't ours to take down
	_ = f.repo.SetRoleTx(context.Background(), nil, 3, domain.RoleWAN, domain.SlotDomestic)
	if err := next.CleanDetect(context.Background()); err != nil {
		t.Fatal(err)
	}
	if f.k.Lowered["enp2s0"] != 1 || f.back.Sysctls["net.ipv6.conf.enp2s0.disable_ipv6"] != "0" {
		t.Error("the idle port was not put back")
	}
	if f.k.Lowered["enp3s0"] != 0 {
		t.Error("a line was taken down")
	}
	if f.k.Sweeps == 0 {
		t.Error("the tables were not cleared")
	}
	if _, err := os.Stat(f.leftPath()); !os.IsNotExist(err) {
		t.Error("the note is still there")
	}
}

func TestDetect_EndsWhenNobodyLooks(t *testing.T) {
	f := newDetectFixture(t)
	f.plugIn("enp2s0", "10.0.0.5/24", "10.0.0.1")
	f.look(t)
	f.detect.mu.Lock()
	f.detect.lastPoll = time.Now().Add(-detectIdleAfter - time.Second)
	f.detect.mu.Unlock()
	deadline := time.Now().Add(3 * time.Second)
	for f.k.Count(f.k.Lowered, "enp2s0") == 0 {
		if time.Now().After(deadline) {
			t.Fatal("the ports stayed up")
		}
		time.Sleep(2 * time.Millisecond)
	}
	if v := f.until(t, "idle", func(v *DetectView) bool { return v.State == "idle" }); v.Suggestion.Setup != "" {
		t.Errorf("suggestion = %+v", v.Suggestion)
	}
}

func TestSetupWifi_Scan(t *testing.T) {
	f := newDetectFixture(t)
	f.Air = &system.FakeAir{Nets: []system.AirNetwork{
		{SSID: "STARLINK", SignalDBm: -50, Secure: true},
		{SSID: "stinky", SignalDBm: -65},
		{SSID: "STARLINK", SignalDBm: -70, Secure: true},
		{SSID: "Neighbour star", SignalDBm: -80, Secure: true},
	}}
	got, err := f.ScanSetupWifi(context.Background(), 5)
	if err != nil {
		t.Fatal(err)
	}
	want := []SetupWifiNetwork{
		{SSID: "STARLINK", Signal: "strong", Secure: true, StarlinkLike: true},
		{SSID: "stinky", Signal: "ok", StarlinkLike: true},
		{SSID: "Neighbour star", Signal: "weak", Secure: true},
	}
	if len(got) != len(want) {
		t.Fatalf("networks = %+v", got)
	}
	for i := range want {
		if got[i] != want[i] {
			t.Errorf("network %d = %+v, want %+v", i, got[i], want[i])
		}
	}
	if f.k.Raised["wlp4s0"] != 1 || f.k.Lowered["wlp4s0"] != 1 {
		t.Error("the card was not put back down after listening")
	}
	if _, err := f.ScanSetupWifi(context.Background(), 2); err == nil {
		t.Error("a cable port was scanned")
	}
	_ = f.repo.SetRoleTx(context.Background(), nil, 5, domain.RoleLAN, domain.SlotNone)
	if _, err := f.ScanSetupWifi(context.Background(), 5); err == nil {
		t.Error("the home network's own card was scanned")
	}
}

func TestSetupWifi_JoinIsCheckedLikeACable(t *testing.T) {
	f := newDetectFixture(t)
	f.k.Lines["wlp4s0"].State = system.LinkState{Index: 5, Up: false, Carrier: true}
	f.k.Lines["wlp4s0"].Offer = offer("192.168.1.60/24", "192.168.1.1")
	f.far.dish["wlp4s0"] = dishBehindRouter
	for _, p := range f.state(t).Ports {
		if p.Kind == "wifi" {
			t.Fatal("a card on no network is listed as a port")
		}
	}

	if _, err := f.JoinSetupWifi(context.Background(), 5, "STARLINK", "hunter2hunter2", browser); err != nil {
		t.Fatal(err)
	}
	b, err := os.ReadFile(f.leftPath())
	if err != nil || !strings.Contains(string(b), "STARLINK") || strings.Contains(string(b), "hunter2") {
		t.Errorf("note = %s, %v", b, err)
	}
	v := f.until(t, "the joined card checked", func(v *DetectView) bool { return v.State == "done" })
	p := port(t, v, "wlp4s0")
	if !p.Cable || p.Kind != "wifi" || !p.Dish || p.Address != "192.168.1.60" {
		t.Errorf("port = %+v", p)
	}
	if idOf(v.Suggestion.StarlinkID) != 5 {
		t.Errorf("suggestion = %+v", v.Suggestion)
	}

	if err := f.LeaveSetupWifi(context.Background()); err != nil {
		t.Fatal(err)
	}
	if st := f.Station.(*system.FakeStationClient); len(st.Connected) != 0 {
		t.Errorf("still on %v", st.Connected)
	}
	if err := f.LeaveSetupWifi(context.Background()); err != nil {
		t.Errorf("leaving twice: %v", err)
	}
	_ = f.StopDetect(context.Background())
	f.clean(t)
}

func TestSetupWifi_LeftByItself(t *testing.T) {
	f := newDetectFixture(t)
	if _, err := f.JoinSetupWifi(context.Background(), 5, "STARLINK", "", browser); err != nil {
		t.Fatal(err)
	}
	f.detect.mu.Lock()
	left := time.Until(f.detect.session.join.until)
	f.detect.session.join.until = time.Now().Add(-time.Second)
	f.detect.mu.Unlock()
	if left < 14*time.Minute || left > joinLife {
		t.Errorf("kept for %s", left)
	}
	f.until(t, "left", func(v *DetectView) bool {
		state, _ := f.Station.State(context.Background(), "wlp4s0")
		return state == "disconnected" && len(v.Ports) == 4
	})
}

func TestSetupWifi_JoinRefusals(t *testing.T) {
	f := newDetectFixture(t)
	f.Station.(*system.FakeStationClient).Err = errors.New("wrong password")
	if _, err := f.JoinSetupWifi(context.Background(), 5, "STARLINK", "hunter2hunter2", browser); err == nil {
		t.Error("a failed join went through")
	}
	f.Station = system.NewFakeStationClient()
	if _, err := f.JoinSetupWifi(context.Background(), 5, "STARLINK", "short", browser); err == nil {
		t.Error("a short password went through")
	}
	if _, err := f.JoinSetupWifi(context.Background(), 2, "STARLINK", "", browser); err == nil {
		t.Error("a cable port joined a Wi-Fi network")
	}
	// Starting the Wi-Fi service would cut this browser off
	f.back.RouteGetFn = func(string, uint32) (*system.Route, error) { return &system.Route{OifName: "wlp4s0"}, nil }
	if _, err := f.JoinSetupWifi(context.Background(), 5, "STARLINK", "", "192.168.9.9"); err == nil {
		t.Error("the browser's own card was taken")
	}
}
