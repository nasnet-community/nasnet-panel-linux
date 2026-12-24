package usecase

import (
	"context"
	"net/netip"
	"strings"
	"testing"
	"time"

	homevpn "github.com/nasnet-community/nasnet-panel-linux/internal/homevpn/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/network/system"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/events"
)

func openModem() *system.FakePortMapper {
	p := upnpModem(homePublic)
	p.Epoch, p.SeenAt = system.PortMapEpoch{Secs: 100, At: time.Now(), Source: "upnp"}, time.Now()
	return &system.FakePortMapper{ProbeRes: p, GrantIP: netip.MustParseAddr(homePublic), GrantMethod: "upnp"}
}

func (f *setUpFixture) withModem(m *system.FakePortMapper) *setUpFixture {
	f.modem, f.PortMap = m, m
	return f
}

func (f *setUpFixture) open(t *testing.T, port int) homevpn.OnModem {
	t.Helper()
	res, err := f.OpenModemPort(bg, port)
	if err != nil {
		t.Fatal(err)
	}
	if res.Forward != (homevpn.Forward{Proto: "tcp", FromPort: port, ToAddress: "192.168.1.34", ToPort: port}) {
		t.Errorf("forward = %+v", res.Forward)
	}
	return res
}

func held(f *setUpFixture) (keys []string) {
	for k := range f.modem.Mapped {
		keys = append(keys, k)
	}
	return keys
}

// The mapper's switch is off: our one port is held on one line, nothing else.
func TestOpenModemPort_OnlyOursWhileTheSwitchIsOff(t *testing.T) {
	f := newSetUpFixture(t).withModem(openModem())
	res := f.open(t, 443)
	if res.OpenedBy != homevpn.OpenedByPanel || res.Reason != "" || res.Name != "Example modem" || res.Outside.String() != homePublic {
		t.Errorf("res = %+v", res)
	}
	for range 3 {
		f.portMapPass(bg)
	}
	if got := held(f); len(got) != 1 || got[0] != "enp2s0/tcp/443" || f.modem.Unmaps() != 0 {
		t.Errorf("held %v, %d taken back", got, f.modem.Unmaps())
	}
	if rules := lastRuleset(f.rules); !strings.Contains(rules, `iifname { "enp2s0" } udp dport 5350 accept`) {
		t.Errorf("the modem's answers are dropped:\n%s", rules)
	}

	// Asked twice it is still one forward, and the modem isn't bothered
	maps := f.modem.Maps()
	if again := f.open(t, 443); again != res || f.modem.Maps() != maps {
		t.Errorf("again = %+v after %d more", again, f.modem.Maps()-maps)
	}

	if err := f.CloseModemPort(bg); err != nil {
		t.Fatal(err)
	}
	f.portMapPass(bg)
	if len(held(f)) != 0 || f.modem.Maps() != maps {
		t.Errorf("after closing: held %v", held(f))
	}
	if strings.Contains(lastRuleset(f.rules), "dport 5350") {
		t.Error("the firewall still waits for the modem")
	}
	if err := f.CloseModemPort(bg); err != nil {
		t.Errorf("closing twice: %v", err)
	}
}

func TestOpenModemPort_RenewsTheSamePort(t *testing.T) {
	f := newSetUpFixture(t).withModem(openModem())
	f.open(t, 443)
	st := f.portMapStateFor("mac:enp2s0")
	h := st.held[homePortKey(443)]
	h.lease.RenewAfter = time.Now().Add(-time.Second)
	st.held[homePortKey(443)] = h
	f.portMapPass(bg)
	last := f.modem.Requests[len(f.modem.Requests)-1]
	if !last.Renewal || !last.Exact || last.ExternalHint != 443 {
		t.Errorf("renewed with %+v", last)
	}
}

func TestOpenModemPort_ByHand(t *testing.T) {
	refuses, double := openModem(), openModem()
	refuses.MapErr = system.ErrPortMapDenied
	double.ProbeRes.ExternalIP = netip.MustParseAddr("100.64.12.7")
	taken := openModem()
	taken.Entries = map[string]system.PortMapEntry{"tcp/443": {State: system.PortMapPortTaken, Client: netip.MustParseAddr("192.168.1.60")}}
	offline := openModem()
	offline.ProbeRes.NoOutsideIP, offline.ProbeRes.Line = true, system.PortMapLineDown
	for _, tc := range []struct {
		name  string
		modem *system.FakePortMapper
		want  homevpn.ForwardReason
	}{
		{"silent", &system.FakePortMapper{}, homevpn.ForwardNoAnswer},
		{"offline", offline, homevpn.ForwardNoAnswer},
		{"says no", refuses, homevpn.ForwardRefused},
		{"taken", taken, homevpn.ForwardPortTaken},
		{"behind another modem", double, homevpn.ForwardRefused},
	} {
		t.Run(tc.name, func(t *testing.T) {
			f := newSetUpFixture(t).withModem(tc.modem)
			if res := f.open(t, 443); res.OpenedBy != homevpn.OpenedByHand || res.Reason != tc.want || len(held(f)) != 0 {
				t.Errorf("res = %+v, held %v", res, held(f))
			}
		})
	}
	f := newSetUpFixture(t)
	f.back.AddrList[0].CIDR = homePublic + "/24"
	res, err := f.OpenModemPort(bg, 443)
	if err != nil || res.OpenedBy != homevpn.NoModem || res.Reason != "" || res.Outside.String() != homePublic {
		t.Errorf("without a modem: %+v, %v", res, err)
	}
}

// After a power cut the modem starts slower than we do.
func TestOpenModemPort_TheModemWakesUpLater(t *testing.T) {
	f := newSetUpFixture(t).withModem(openModem())
	f.modem.ProbeRes = system.PortMapProbe{}
	if res := f.open(t, 443); res.OpenedBy != homevpn.OpenedByHand {
		t.Fatalf("res = %+v", res)
	}
	f.modem.Set(func(m *system.FakePortMapper) { m.ProbeRes = openModem().ProbeRes })
	f.portMapPass(bg)
	if len(held(f)) != 1 {
		t.Error("nobody asked it again")
	}
	if res := f.open(t, 443); res.OpenedBy != homevpn.OpenedByPanel || res.Outside.String() != homePublic {
		t.Errorf("res = %+v", res)
	}
}

func TestOpenModemPort_AnotherPortReplacesIt(t *testing.T) {
	f := newSetUpFixture(t).withModem(openModem())
	f.open(t, 443)
	f.open(t, 8443)
	f.portMapPass(bg)
	if got := held(f); len(got) != 1 || got[0] != "enp2s0/tcp/8443" {
		t.Errorf("held %v", got)
	}
}

// Links carry the port, so the mapper's own forward to another one won't do.
func TestOpenModemPort_NeverAnotherPortOutside(t *testing.T) {
	f := newSetUpFixture(t).withModem(openModem())
	cfg := DefaultHealthConfig()
	cfg.PortMapEnabled = true
	f.SetHealthConfig(cfg)
	f.Inbounds = stubInbounds{specs: []InboundSpec{{Tag: "people", Proto: "tcp", Port: 443, Enabled: true}}}
	f.modem.GrantPort = 40443
	home := system.PortMapWAN{IfName: "enp2s0"}
	f.portMapPass(bg)
	if l, _ := f.modem.Held(home, "tcp", 443); l.External.Port() != 40443 {
		t.Fatalf("the mapper holds %+v", l)
	}
	f.modem.Set(func(m *system.FakePortMapper) { m.GrantPort = 0 })
	f.open(t, 443)
	f.portMapPass(bg)
	if l, _ := f.modem.Held(home, "tcp", 443); l.External.Port() != 443 {
		t.Errorf("held outside as %s", l.External)
	}
}

func TestOpenModemPort_GivenBackWhenThePanelStops(t *testing.T) {
	f := newSetUpFixture(t).withModem(openModem())
	ctx, cancel := context.WithCancel(bg)
	f.StartPortMapLoop(ctx, time.Hour)
	f.open(t, 443)
	cancel()
	f.StopPortMap(bg)
	if len(held(f)) != 0 {
		t.Errorf("held %v", held(f))
	}
}

// A call that is stopped leaves nothing half open. The mapper goes on with the
// port until somebody closes it.
func TestOpenModemPort_StoppedHalfway(t *testing.T) {
	f := newSetUpFixture(t).withModem(openModem())
	ctx, cancel := context.WithCancel(bg)
	f.PortMap = slowMap{f.modem, cancel}
	if _, err := f.OpenModemPort(ctx, 443); err == nil {
		t.Error("a stopped call has an answer")
	}
	if len(held(f)) != 0 {
		t.Errorf("nobody knows that the modem holds %v", held(f))
	}
	f.PortMap = f.modem
	f.portMapPass(bg)
	if len(held(f)) != 1 {
		t.Error("nobody tried again")
	}
	if err := f.CloseModemPort(bg); err != nil {
		t.Fatal(err)
	}
	f.portMapPass(bg)
	if len(held(f)) != 0 || f.portOnModem() != 0 {
		t.Errorf("after closing: held %v", held(f))
	}
}

func TestOpenModemPort_TheAddressComesLater(t *testing.T) {
	f := newSetUpFixture(t).withModem(openModem())
	addrs := f.back.AddrList
	f.back.AddrList = addrs[1:]
	if _, err := f.OpenModemPort(bg, 443); err == nil {
		t.Error("opened a port on a line without an address")
	}
	if rules := lastRuleset(f.rules); !strings.Contains(rules, `iifname { "enp2s0" } udp dport 5350 accept`) {
		t.Errorf("the modem's answers will be dropped:\n%s", rules)
	}
	f.portMapPass(bg)
	if f.modem.Maps() != 0 {
		t.Error("asked the modem without an address to send people to")
	}
	f.back.AddrList = addrs
	f.portMapPass(bg)
	if got := held(f); len(got) != 1 || got[0] != "enp2s0/tcp/443" {
		t.Errorf("held %v", got)
	}
	if res := f.open(t, 443); res.OpenedBy != homevpn.OpenedByPanel {
		t.Errorf("res = %+v", res)
	}
}

// The power is back. The modem needs a moment for our address, and minutes until
// it opens ports.
func TestOpenModemPort_RouterAndModemStartTogether(t *testing.T) {
	f := newSetUpFixture(t).withModem(openModem())
	f.EventBus = events.NewEventBus()
	f.modem.ProbeRes = system.PortMapProbe{}
	addrs := f.back.AddrList
	f.back.AddrList = addrs[1:]
	if _, err := f.OpenModemPort(bg, 443); err == nil {
		t.Error("opened a port on a line without an address")
	}
	f.back.AddrList = addrs
	st := f.portMapStateFor("mac:enp2s0")
	for try := range 6 { // 20 seconds, then twice as long each time
		f.portMapPass(bg)
		if f.modem.Probes() != try+1 || !st.retry.waiting() {
			t.Fatalf("asked the silent modem %d times, not %d", f.modem.Probes(), try+1)
		}
		st.retry.at = time.Now()
	}

	st.retry = st.retry.next()
	f.modem.Set(func(m *system.FakePortMapper) { m.ProbeRes = openModem().ProbeRes })
	ctx, cancel := context.WithCancel(bg)
	f.StartPortMapLoop(ctx, time.Hour)
	defer func() { cancel(); f.StopPortMap(bg) }()
	// Its line comes up, so nobody waits those ten minutes out
	f.EventBus.Publish(events.Event{Type: events.EventWANUp, Payload: map[string]any{"if_name": "enp2s0"}})
	open := func() bool { _, ok := f.modem.Held(system.PortMapWAN{IfName: "enp2s0"}, "tcp", 443); return ok }
	for until := time.Now().Add(3 * time.Second); !open(); time.Sleep(5 * time.Millisecond) {
		if time.Now().After(until) {
			t.Fatal("the port on the modem stays closed")
		}
	}
}

func TestOpenModemPort_NeedsALine(t *testing.T) {
	f := newSetUpFixture(t)
	f.IfRepo = &stubIfRepo{rows: f.rows[1:]}
	if _, err := f.OpenModemPort(bg, 443); err == nil {
		t.Error("opened a port on no line")
	}
	if err := f.CloseModemPort(bg); err != nil {
		t.Error(err)
	}
	if _, err := newSetUpFixture(t).OpenModemPort(bg, 0); err == nil {
		t.Error("port 0 was opened")
	}
}
