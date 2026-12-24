package usecase

import (
	"context"
	"net/netip"
	"testing"
	"time"

	"github.com/nasnet-community/nasnet-panel-linux/internal/network/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/network/system"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/events"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/nft"
)

var bg = context.Background()

func pmIn(wan system.PortMapWAN, ports ...uint16) pmInputs {
	in := pmInputs{wan: wan, key: "k", enabled: true}
	for _, p := range ports {
		in.desired = append(in.desired, pmDesired{key: pmLeaseKey{Proto: "udp", Port: p}, source: "wg"})
	}
	return in
}

func TestSilentModemIsAskedLessAndLessOften(t *testing.T) {
	fake := &system.FakePortMapper{} // answers nothing
	u := pmTestUsecase(fake)
	in := pmIn(pmTestWAN(), 51820)
	u.reconcilePortMapWAN(bg, in)
	u.reconcilePortMapWAN(bg, in)
	if fake.Probes() != 1 {
		t.Fatalf("asked %d times in a row", fake.Probes())
	}
	st := u.portMapStateFor("k")
	if st.verdict != PortMapVerdictNoService {
		t.Fatalf("the verdict was lost while waiting: %s", st.verdict)
	}

	var waits []time.Duration
	for r := (pmRetry{}); len(waits) < 7; {
		r = r.next()
		waits = append(waits, time.Until(r.at).Round(time.Second))
	}
	want := []time.Duration{20, 40, 80, 160, 320, 600, 600}
	for i := range want {
		if waits[i] != want[i]*time.Second {
			t.Fatalf("waits: %v", waits)
		}
	}

	// The operator switched UPnP on and pressed Check again.
	fake.Set(func(f *system.FakePortMapper) { f.ProbeRes = okProbe() })
	u.ForcePortMapProbe(bg)
	u.reconcilePortMapWAN(bg, in)
	if st.verdict != PortMapVerdictOK {
		t.Fatalf("check again waited too: %s", st.verdict)
	}
	if st.retry.fails != 0 {
		t.Fatal("a working modem is still counted as silent")
	}
}

func TestSilenceEndsThePassForThatLine(t *testing.T) {
	fake := &system.FakePortMapper{ProbeRes: okProbe(), MapErr: context.DeadlineExceeded}
	u := pmTestUsecase(fake)
	in := pmIn(pmTestWAN(), 1001, 1002, 1003)
	u.reconcilePortMapWAN(bg, in)
	u.reconcilePortMapWAN(bg, in)
	if fake.Maps() != 1 {
		t.Fatalf("a dead modem cost %d timeouts, want 1", fake.Maps())
	}
}

func TestRefusedPortWaitsAloneAndKeepsItsVerdict(t *testing.T) {
	fake := &system.FakePortMapper{ProbeRes: okProbe(), MapErr: system.ErrPortMapDenied}
	u := pmTestUsecase(fake)
	in := pmIn(pmTestWAN(), 1001, 1002)
	u.reconcilePortMapWAN(bg, in)
	u.reconcilePortMapWAN(bg, in)
	st := u.portMapStateFor("k")
	if fake.Maps() != 2 || st.verdict != PortMapVerdictDenied {
		t.Fatalf("maps %d verdict %s", fake.Maps(), st.verdict)
	}
	// Deleting the rule clears its row at once.
	in.desired = nil
	u.reconcilePortMapWAN(bg, in)
	if len(st.failed) != 0 {
		t.Fatalf("failed: %+v", st.failed)
	}
}

// slowLine blocks every probe on one interface until released.
type slowLine struct {
	*system.FakePortMapper
	ifName  string
	release chan struct{}
}

func (s slowLine) Probe(ctx context.Context, wan system.PortMapWAN) (system.PortMapProbe, error) {
	if wan.IfName == s.ifName {
		<-s.release
	}
	return s.FakePortMapper.Probe(ctx, wan)
}

func TestDeadLineDoesNotHoldUpTheOthers(t *testing.T) {
	fake := &system.FakePortMapper{ProbeRes: okProbe()}
	slow := slowLine{fake, "eth0", make(chan struct{})}
	row := func(name string, slot domain.UplinkSlot, gw string) domain.NetworkInterface {
		return domain.NetworkInterface{IfName: name, Key: "mac:" + name, Role: domain.RoleWAN, Slot: slot,
			Present: true, Healthy: true, LearnedGateway: gw}
	}
	backend := system.NewFakeBackend()
	backend.AddrList = []system.Addr{{IfName: "eth0", CIDR: "192.168.1.34/24"}, {IfName: "eth1", CIDR: "10.9.9.9/24"}, {IfName: "eth1", CIDR: "192.168.2.34/24"}}
	u := NewNetworkUsecase(Deps{
		RouterMode: true, PortMap: slow, Backend: backend, Nft: nft.NewManager(&nft.FakeApplier{}),
		IfRepo: &stubIfRepo{rows: []domain.NetworkInterface{
			row("eth0", domain.SlotDomestic, "192.168.1.1"), row("eth1", domain.SlotSecondary, "192.168.2.1")}},
		Inbounds: stubInbounds{specs: []InboundSpec{{Tag: "wg", Proto: "udp", Port: 51820, Enabled: true}}},
	}).(*networkUsecase)
	cfg := DefaultHealthConfig()
	cfg.PortMapEnabled = true
	u.SetHealthConfig(cfg)

	done := make(chan struct{})
	go func() { u.portMapPass(bg); close(done) }()
	second := system.PortMapWAN{IfName: "eth1"}
	for end := time.Now().Add(2 * time.Second); ; time.Sleep(5 * time.Millisecond) {
		if _, ok := fake.Held(second, "udp", 51820); ok {
			break
		}
		if time.Now().After(end) {
			t.Fatal("the second line waited for the first")
		}
	}
	close(slow.release)
	<-done
	// Two addresses on one line: the modem's own subnet is the one that counts.
	if got := u.portMapStateFor("mac:eth1").wan.SelfIP.String(); got != "192.168.2.34" {
		t.Fatalf("asked from %s", got)
	}
}

func pmEvents(t *testing.T, u *networkUsecase) func() []events.Event {
	t.Helper()
	u.EventBus = events.NewEventBus()
	sub := u.EventBus.Subscribe("test")
	return func() (out []events.Event) {
		for {
			select {
			case e := <-sub:
				out = append(out, e)
			default:
				return out
			}
		}
	}
}

func TestOutsideAddressChangeIsToldAndAskedForAgain(t *testing.T) {
	fake := &system.FakePortMapper{ProbeRes: okProbe()}
	u := pmTestUsecase(fake)
	seen := pmEvents(t, u)
	in := pmIn(pmTestWAN(), 51820)
	u.reconcilePortMapWAN(bg, in)
	for _, e := range seen() {
		if e.Type == events.EventPortMapOutsideChanged {
			t.Fatal("the first address is not a change")
		}
	}

	now := netip.MustParseAddr("203.0.113.8")
	fake.Set(func(f *system.FakePortMapper) { f.OutsideIP, f.GrantIP = now, now })
	u.reconcilePortMapWAN(bg, in)
	if fake.Maps() != 1 {
		t.Fatal("read again too soon")
	}
	st := u.portMapStateFor("k")
	st.outsideAt = time.Now().Add(-3 * time.Minute)
	u.reconcilePortMapWAN(bg, in)
	got := seen()
	if len(got) != 1 || got[0].Type != events.EventPortMapOutsideChanged {
		t.Fatalf("events: %+v", got)
	}
	if p := got[0].Payload.(map[string]any); p["old"] != "203.0.113.7" || p["external"] != "203.0.113.8" {
		t.Fatalf("payload: %+v", p)
	}
	if fake.Maps() != 2 || !fake.Requests[1].Renewal {
		t.Fatal("the forwards were not asked for again")
	}
	if ext := st.held[in.desired[0].key].lease.External.Addr(); ext != now {
		t.Fatalf("the lease still shows %s", ext)
	}
	u.reconcilePortMapWAN(bg, in)
	if len(seen()) != 0 || fake.Maps() != 2 {
		t.Fatal("one change must be told once")
	}
}

func TestOurNewAddressMovesTheForwards(t *testing.T) {
	fake := &system.FakePortMapper{ProbeRes: okProbe()}
	u := pmTestUsecase(fake)
	wan := pmTestWAN()
	u.reconcilePortMapWAN(bg, pmIn(wan, 51820))
	wan.SelfIP = netip.MustParseAddr("192.168.1.99")
	u.reconcilePortMapWAN(bg, pmIn(wan, 51820))
	if fake.Unmaps() != 1 || fake.Maps() != 2 || fake.Requests[1].Renewal {
		t.Fatalf("unmaps %d maps %d: the forward still points at our old address", fake.Unmaps(), fake.Maps())
	}
}

// Switching off after the gateway was unlearned used to release leases to no
// gateway at all, which panics in the real client.
func TestLeasesGoBackToTheGatewayTheyCameFrom(t *testing.T) {
	fake := &system.FakePortMapper{ProbeRes: okProbe()}
	u := pmTestUsecase(fake)
	u.reconcilePortMapWAN(bg, pmIn(pmTestWAN(), 51820))
	lost := pmTestWAN()
	lost.Gateway = netip.Addr{}
	u.reconcilePortMapWAN(bg, pmIn(lost, 51820))
	off := pmIn(lost)
	off.enabled = false
	u.reconcilePortMapWAN(bg, off)
	if len(fake.ReleasedTo) != 1 || fake.ReleasedTo[0] != "192.168.1.1" {
		t.Fatalf("released to %v", fake.ReleasedTo)
	}
	if err := system.NewPortMapper().Unmap(bg, lost, system.PortMapLease{Method: "natpmp", Proto: "udp"}); err == nil {
		t.Fatal("no gateway, no answer")
	}
}

func TestNewOutsidePortReplacesTheOldForward(t *testing.T) {
	fake := &system.FakePortMapper{ProbeRes: okProbe()}
	u := pmTestUsecase(fake)
	in := pmIn(pmTestWAN(), 2222)
	u.reconcilePortMapWAN(bg, in)
	in.desired[0].hint = 22022
	u.reconcilePortMapWAN(bg, in)
	l, ok := fake.Held(in.wan, "udp", 2222)
	if !ok || l.External.Port() != 22022 || fake.Unmaps() != 1 {
		t.Fatalf("lease %+v unmaps %d", l, fake.Unmaps())
	}
}

func TestVanishedForwardIsAskedForAgain(t *testing.T) {
	probe := okProbe()
	fake := &system.FakePortMapper{ProbeRes: probe, GrantMethod: "upnp", GrantListing: system.PortMapListed}
	u := pmTestUsecase(fake)
	in := pmIn(pmTestWAN(), 51820)
	u.reconcilePortMapWAN(bg, in)
	st := u.portMapStateFor("k")
	recheck := func(row system.PortMapEntry) int {
		fake.Set(func(f *system.FakePortMapper) { f.Entries = map[string]system.PortMapEntry{"udp/51820": row} })
		st.probed = false
		before := fake.Maps()
		u.reconcilePortMapWAN(bg, in)
		return fake.Maps() - before
	}
	for state, want := range map[string]int{
		system.PortMapPortOurs: 0, system.PortMapPortUnknown: 0, system.PortMapPortFree: 1, system.PortMapPortTaken: 1,
	} {
		if got := recheck(system.PortMapEntry{State: state}); got != want {
			t.Fatalf("%s: asked %d times, want %d", state, got, want)
		}
	}
}

// A modem that restarts within seconds is never silent, so only a look between
// the probes finds out that it forgot the ports.
func TestQuickRestartIsNoticedBetweenProbes(t *testing.T) {
	for name, restart := range map[string]func(*system.FakePortMapper){
		"it lists its ports": func(f *system.FakePortMapper) {
			f.Entries = map[string]system.PortMapEntry{"udp/51820": {State: system.PortMapPortFree}}
		},
		"it only counts its uptime": func(f *system.FakePortMapper) {
			f.OutsideEpoch = system.PortMapEpoch{Secs: 5, At: time.Now()}
			f.GrantEpoch = f.OutsideEpoch
		},
	} {
		t.Run(name, func(t *testing.T) {
			fake := &system.FakePortMapper{ProbeRes: okProbe()}
			if name == "it lists its ports" {
				fake.GrantMethod, fake.GrantListing = "upnp", system.PortMapListed
				fake.Entries = map[string]system.PortMapEntry{"udp/51820": {State: system.PortMapPortOurs}}
			}
			u := pmTestUsecase(fake)
			in := pmIn(pmTestWAN(), 51820)
			u.reconcilePortMapWAN(bg, in)
			look := func() {
				u.portMapStateFor("k").outsideAt = time.Now().Add(-3 * time.Minute)
				u.reconcilePortMapWAN(bg, in)
			}
			if look(); fake.Maps() != 1 {
				t.Fatalf("asked %d times for a port that is still there", fake.Maps())
			}
			fake.Set(restart)
			if look(); fake.Maps() != 2 || fake.Probes() != 1 {
				t.Fatalf("%d requests and %d probes after the restart, want 2 and 1", fake.Maps(), fake.Probes())
			}
		})
	}
}

func TestModemWithoutAPublicAddress(t *testing.T) {
	for line, want := range map[string]string{
		"": PortMapVerdictNestedNAT, system.PortMapLineUp: PortMapVerdictNestedNAT, system.PortMapLineDown: PortMapVerdictError,
	} {
		fake := &system.FakePortMapper{ProbeRes: system.PortMapProbe{UPnP: true, NoOutsideIP: true, Line: line, SeenAt: time.Now()}}
		u := pmTestUsecase(fake)
		u.reconcilePortMapWAN(bg, pmIn(pmTestWAN(), 51820))
		if st := u.portMapStateFor("k"); st.verdict != want || st.lastErr == "" || fake.Maps() != 0 {
			t.Fatalf("line %q: verdict %s (%s)", line, st.verdict, st.lastErr)
		}
	}
}

func TestStatusSaysWhenTheRouterDoesNotListAPort(t *testing.T) {
	fake := &system.FakePortMapper{ProbeRes: okProbe(), GrantListing: system.PortMapMissing}
	u := pmTestUsecase(fake)
	u.reconcilePortMapWAN(bg, pmIn(pmTestWAN(), 51820))
	v := u.portMapWANView("k", "eth0", "", u.portMapStateFor("k"), nil)
	if len(v.Leases) != 1 || !v.Leases[0].Unlisted {
		t.Fatalf("view: %+v", v)
	}
}
