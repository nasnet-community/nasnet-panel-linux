package usecase

import (
	"context"
	"encoding/json"
	"errors"
	"slices"
	"testing"
	"time"

	"github.com/nasnet-community/nasnet-panel-linux/internal/network/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/network/system"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/feed"
)

type overviewFixture struct {
	*networkUsecase
	t      *testing.T
	prober *fakeProber
	flow   *system.FakeFlowSource
	rows   []domain.NetworkInterface
}

// A home with a domestic line, a second line and one VPN over it.
func newOverviewFixture(t *testing.T, o flowOpts) *overviewFixture {
	t.Helper()
	u := healthFixture(t, o, true)
	f := &overviewFixture{networkUsecase: u, t: t, prober: u.Prober.(*fakeProber), flow: u.Flow.(*system.FakeFlowSource)}
	f.rows = append(flowIfRows(), domain.NetworkInterface{ID: 9, IfName: "wlan0", PhyName: "phy0", Role: domain.RoleLANMember})
	if o.noUplinks {
		f.rows = nil
	} else {
		f.rows[0].Label, f.rows[1].Label = "Home fiber", "Starlink"
	}
	u.IfRepo = &flowIfRepo{stubIfRepo{rows: f.rows}}
	u.DoH = &fakeDoH{addr: "185.65.135.1"}
	u.traffic = newTrafficKeeper(nil)
	u.PingGateway = func(_ context.Context, ifName, gw string) (time.Duration, error) {
		if ifName == "eth0" && gw == "192.0.2.1" {
			return 1200 * time.Microsecond, nil
		}
		return 0, errors.New("no answer")
	}
	u.Devices = &system.FakeDeviceSource{Ageing: 300}
	return f
}

func (f *overviewFixture) run(n int) {
	for range n {
		f.probeOnce(context.Background())
		f.checkVPNHealth(context.Background())
		f.recordTraffic(context.Background())
	}
}

func (f *overviewFixture) see() *OverviewView {
	f.t.Helper()
	v, err := f.Overview(context.Background())
	if err != nil {
		f.t.Fatal(err)
	}
	return v
}

func (f *overviewFixture) handshake(at time.Time) {
	f.WG.(*system.FakeWGDevice).State(system.WGLinkName).Stat = &system.WGStatus{LastHandshake: at, Endpoint: "1.2.3.4:51820"}
}

func TestOverview_AllWorking(t *testing.T) {
	f := newOverviewFixture(t, flowOpts{vpnActive: true, wgFresh: true})
	f.run(8)
	f.flow.Stats = map[string]system.LinkStat{
		"eth0":            {RxBytes: 1000 + 9000, TxBytes: 2000 + 900},
		"eth1":            {RxBytes: 3000 + 50_000, TxBytes: 4000},
		system.WGLinkName: {RxBytes: 4096 + 40_000, TxBytes: 8192 + 4000},
	}
	f.run(1)
	v := f.see()

	if v.State != "working" {
		t.Errorf("state = %q", v.State)
	}
	dom, foreign := v.Paths[0], v.Paths[1]
	if dom.ID != "domestic" || dom.State != "working" || dom.Line != "Home fiber" || dom.LineIf != "eth0" ||
		dom.VPN != "" || dom.LatencyMs == nil || *dom.LatencyMs != 10 || dom.Since == nil {
		t.Errorf("domestic = %+v", dom)
	}
	if foreign.ID != "foreign" || foreign.State != "working" || foreign.Line != "Starlink" || foreign.VPN != "berlin" {
		t.Errorf("foreign = %+v", foreign)
	}
	if len(v.Lines) != 2 || v.Lines[0].IfName != "eth0" || v.Lines[0].State != "working" || v.Lines[1].Slot != "secondary" {
		t.Fatalf("lines = %+v", v.Lines)
	}
	if ms := v.Lines[0].GatewayMs; ms == nil || *ms != 1.2 {
		t.Errorf("gateway = %v, want 1.2", ms)
	}
	if v.Lines[1].GatewayMs != nil {
		t.Error("a gateway that doesn't answer pings has a time")
	}
	if v.Lines[1].TodayRx != 50_000 || v.Lines[0].TodayRx != 9000 {
		t.Errorf("lines today = %+v", v.Lines)
	}
	if v.Today.Domestic.Rx != 9000 || v.Today.Foreign.Rx != 40_000 || v.Today.Rx != 49_000 || v.Today.Tx != 4900 {
		t.Errorf("today = %+v, want the second line's own bytes left out", v.Today)
	}
	if len(v.VPNs) != 1 {
		t.Fatalf("vpns = %+v", v.VPNs)
	}
	p := v.VPNs[0]
	if p.State != "in_use" || p.Source != "own" || p.Line != "Starlink" || p.SharePct != 100 || p.LastHandshake == nil ||
		p.Since == nil || p.LossPct != 0 || p.MsLow == nil || *p.MsLow != 10 || p.TodayRx != 40_000 {
		t.Errorf("vpn = %+v", p)
	}
	if v.VPNRetry != nil || v.LastVPNDrop != nil {
		t.Errorf("retry %+v and drop %+v with nothing wrong", v.VPNRetry, v.LastVPNDrop)
	}
}

func TestOverview_TheVPNStops(t *testing.T) {
	f := newOverviewFixture(t, flowOpts{vpnActive: true, wgFresh: true})
	f.run(8)
	f.handshake(time.Now().Add(-10 * time.Minute))
	f.prober.setDown(system.WGLinkName, true)
	f.run(5)
	v := f.see()
	if v.State != "vpn_down" || v.Paths[1].State != "blocked" || v.Paths[1].VPN != "berlin" || v.Paths[0].State != "working" {
		t.Fatalf("state %q, paths %+v", v.State, v.Paths)
	}
	if v.VPNs[0].State != "down" || v.VPNs[0].InternetMs != nil {
		t.Errorf("vpn = %+v", v.VPNs[0])
	}
	if v.LastVPNDrop == nil || v.LastVPNDrop.To != nil {
		t.Errorf("drop = %+v, want one going on", v.LastVPNDrop)
	}
	if r := v.VPNRetry; r == nil || r.EverySeconds != 120 || time.Until(time.Unix(r.NextTryUnix, 0)) < 115*time.Second {
		t.Errorf("retry = %+v, want about two minutes off", r)
	}
}

func TestOverview_TheVPNsLineStops(t *testing.T) {
	f := newOverviewFixture(t, flowOpts{vpnActive: true, wgFresh: true})
	f.run(8)
	f.handshake(time.Now().Add(-10 * time.Minute))
	f.prober.setDown(system.WGLinkName, true)
	f.prober.setDown("eth1", true)
	f.run(6)
	v := f.see()
	if v.State != "line_down" || v.Paths[1].State != "down" || v.Lines[1].State != "down" {
		t.Fatalf("state %q, foreign %+v, line %+v", v.State, v.Paths[1], v.Lines[1])
	}
	if v.VPNRetry != nil {
		t.Errorf("a next try over a dead line: %+v", v.VPNRetry)
	}
}

// Nothing stands in for the only second line or the only VPN, so there is no
// reason to wait a minute before saying it's back.
func TestOverview_TheOnlyOneIsBackSoon(t *testing.T) {
	f := newOverviewFixture(t, flowOpts{vpnActive: true, wgFresh: true})
	f.run(3)
	if v := f.see(); v.State != "working" {
		t.Errorf("state %q after three looks", v.State)
	}
	f.prober.setDown(system.WGLinkName, true)
	f.prober.setDown("eth1", true)
	f.run(6)
	if v := f.see(); v.State != "line_down" {
		t.Fatalf("state %q with the line down", v.State)
	}
	f.prober.setDown(system.WGLinkName, false)
	f.prober.setDown("eth1", false)
	f.run(1)
	if v := f.see(); v.State == "working" || !f.comingBack() {
		t.Errorf("one good look: state %q, coming back %v", v.State, f.comingBack())
	}
	if r := f.recoveryFor("eth1"); r == nil || r.Needed != 2 || r.DwellSecondsLeft != 0 {
		t.Errorf("recovery = %+v", r)
	}
	f.run(1)
	if v := f.see(); v.State != "working" || f.comingBack() {
		t.Errorf("state %q, foreign %+v, coming back %v", v.State, v.Paths[1], f.comingBack())
	}
}

// A line whose traffic another way took over has to prove itself first.
func TestOverview_AReplacedLineWaits(t *testing.T) {
	f := newOverviewFixture(t, flowOpts{vpnActive: true, wgFresh: true})
	cfg := f.healthConfigSnapshot()
	cfg.FailoverToVPN = true
	f.SetHealthConfig(cfg)
	f.run(8)
	f.prober.setDown("eth0", true)
	f.run(6)
	f.prober.setDown("eth0", false)
	f.run(8)
	if v := f.see(); v.Lines[0].State != "down" || v.Paths[0].VPN != "berlin" || f.comingBack() {
		t.Errorf("line %+v, domestic %+v, coming back %v", v.Lines[0], v.Paths[0], f.comingBack())
	}
	if r := f.recoveryFor("eth0"); r == nil || r.Needed != 12 || r.Passes != 8 || r.DwellSecondsLeft <= 0 || r.DwellSecondsLeft > 120 {
		t.Errorf("recovery = %+v", r)
	}
}

func TestOverview_DomesticGoesThroughTheVPN(t *testing.T) {
	f := newOverviewFixture(t, flowOpts{vpnActive: true, wgFresh: true})
	cfg := f.healthConfigSnapshot()
	cfg.FailoverToVPN = true
	f.SetHealthConfig(cfg)
	f.run(8)
	f.prober.setDown("eth0", true)
	f.run(6)
	v := f.see()
	if d := v.Paths[0]; d.State != "working" || d.VPN != "berlin" || d.Line != "Starlink" {
		t.Errorf("domestic = %+v, want it carried by the VPN", d)
	}
	if v.State != "partly" {
		t.Errorf("state = %q with a line down", v.State)
	}
}

// only leaves one line in the home.
func (f *overviewFixture) only(ifName string) {
	f.rows = slices.DeleteFunc(f.rows, func(r domain.NetworkInterface) bool { return r.Role == domain.RoleWAN && r.IfName != ifName })
	f.IfRepo = &flowIfRepo{stubIfRepo{rows: f.rows}}
}

// What moved on a line and in the VPN over it, WireGuard's own bytes included.
func (f *overviewFixture) move(line string, direct, inTunnel uint64) {
	const packets = 100
	s := map[string]system.LinkStat{}
	for name, was := range f.flow.Stats {
		s[name] = was
	}
	add := func(name string, bytes, packets uint64) {
		l := s[name]
		l.RxBytes, l.RxPackets = l.RxBytes+bytes, l.RxPackets+packets
		s[name] = l
	}
	tunnelled := uint64(0)
	if inTunnel > 0 {
		tunnelled = inTunnel + (wgCounted+wgOnLine)*packets
		add(system.WGLinkName, inTunnel+wgCounted*packets, packets)
	}
	add(line, direct+tunnelled, packets)
	f.flow.Stats = s
}

func TestOverview_TheThreeSetups(t *testing.T) {
	type want struct {
		state, domestic, domesticVPN, foreign string
		line                                  string // the one the VPN rides
		domesticRx, foreignRx                 int64
	}
	for _, c := range []struct {
		name, only, vpnLine string
		label               string
		direct              uint64
		up, vpnDown, noLine want
	}{
		{"two lines", "", "eth1", "Starlink", 0,
			want{"working", "working", "", "working", "Starlink", 0, 40_000},
			want{"vpn_down", "working", "", "blocked", "Starlink", 0, 0},
			want{"line_down", "working", "", "down", "Starlink", 0, 0}},
		{"starlink only", "eth1", "eth1", "Starlink", 700,
			want{"working", "working", "berlin", "working", "Starlink", 0, 40_000},
			want{"vpn_down", "blocked", "berlin", "blocked", "Starlink", 0, 0},
			want{"line_down", "down", "berlin", "down", "Starlink", 0, 0}},
		{"domestic only", "eth0", "eth0", "Home fiber", 9000,
			want{"working", "working", "", "working", "Home fiber", 9000, 40_000},
			want{"vpn_down", "working", "", "blocked", "Home fiber", 9000, 0},
			want{"line_down", "down", "", "down", "Home fiber", 9000, 0}},
	} {
		t.Run(c.name, func(t *testing.T) {
			check := func(when string, f *overviewFixture, w want) {
				t.Helper()
				v := f.see()
				dom, foreign := v.Paths[0], v.Paths[1]
				if v.State != w.state || dom.State != w.domestic || dom.VPN != w.domesticVPN || foreign.State != w.foreign {
					t.Errorf("%s: state %q, domestic %q by VPN %q, foreign %q", when, v.State, dom.State, dom.VPN, foreign.State)
				}
				if foreign.Line != w.line || v.VPNs[0].Line != w.line {
					t.Errorf("%s: the VPN is on %q and %q, want %q", when, foreign.Line, v.VPNs[0].Line, w.line)
				}
				if v.Today.Domestic.Rx != w.domesticRx || v.Today.Foreign.Rx != w.foreignRx || v.Today.Rx != w.domesticRx+w.foreignRx {
					t.Errorf("%s: today %+v, want %d and %d", when, v.Today, w.domesticRx, w.foreignRx)
				}
				if v.VPNs[0].TodayRx != w.foreignRx {
					t.Errorf("%s: the VPN carried %d", when, v.VPNs[0].TodayRx)
				}
				i := slices.IndexFunc(v.Lines, func(l OverviewLine) bool { return l.IfName == c.vpnLine })
				all := int64(c.direct) + w.foreignRx
				if w.foreignRx > 0 {
					all += (wgCounted + wgOnLine) * 100
				}
				if v.Lines[i].TodayRx != all {
					t.Errorf("%s: the line carried %d, want %d", when, v.Lines[i].TodayRx, all)
				}
				if (v.VPNRetry != nil) != (w.foreign == "blocked") {
					t.Errorf("%s: retry = %+v", when, v.VPNRetry)
				}
			}
			start := func() *overviewFixture {
				f := newOverviewFixture(t, flowOpts{vpnActive: true, wgFresh: true})
				if c.only != "" {
					f.only(c.only)
				}
				cfg := f.healthConfigSnapshot()
				cfg.FailoverToVPN = true
				f.SetHealthConfig(cfg)
				f.run(8)
				return f
			}
			f := start()
			f.move(c.vpnLine, c.direct, 40_000)
			f.run(1)
			check("VPN up", f, c.up)

			f = start()
			f.handshake(time.Now().Add(-10 * time.Minute))
			f.prober.setDown(system.WGLinkName, true)
			f.run(6)
			f.move(c.vpnLine, c.direct, 0)
			f.run(1)
			check("VPN down", f, c.vpnDown)

			f.prober.setDown(c.vpnLine, true)
			f.run(6)
			check("line down", f, c.noLine)

			// A USB port that was pulled out, seen before and after a restart.
			f.prober.setDown(c.vpnLine, false)
			f.rows[slices.IndexFunc(f.rows, func(r domain.NetworkInterface) bool { return r.IfName == c.vpnLine })].Present = false
			f.run(2)
			check("unplugged", f, c.noLine)
			f.lastTransport = nil
			f.run(1)
			check("unplugged since the start", f, c.noLine)
		})
	}
}

func TestOverview_NoVPNYet(t *testing.T) {
	f := newOverviewFixture(t, flowOpts{})
	f.run(8)
	if v := f.see(); v.State != "partly" || v.Paths[1].State != "not_set" || v.VPNRetry != nil {
		t.Errorf("state %q, foreign %+v", v.State, v.Paths[1])
	}
	next := time.Now().Add(80 * time.Second)
	f.NasNetRepo = &fakeNasNetRepo{st: domain.NasNetVPN{Wanted: true, Status: domain.NasNetFailed, NextTryAt: &next}}
	v := f.see()
	if v.Paths[1].State != "waiting" || v.VPNRetry == nil || v.VPNRetry.NextTryUnix != next.Unix() || v.VPNRetry.EverySeconds != 120 {
		t.Errorf("foreign %+v, retry %+v", v.Paths[1], v.VPNRetry)
	}
}

func TestOverview_ANewVPNGetsTimeToAnswer(t *testing.T) {
	f := newOverviewFixture(t, flowOpts{vpnActive: true})
	f.prober.setDown(system.WGLinkName, true)
	f.run(8)
	if v := f.see(); v.VPNs[0].State != "connecting" || v.Paths[1].State != "waiting" {
		t.Fatalf("vpn %q, foreign %q", v.VPNs[0].State, v.Paths[1].State)
	}
	f.traffic.unknown["vpn:1"] = time.Now().Add(-3 * time.Minute)
	f.run(1)
	if v := f.see(); v.VPNs[0].State != "down" || v.Paths[1].State != "blocked" || v.LastVPNDrop != nil {
		t.Fatalf("vpn %q, foreign %q, drop %+v", v.VPNs[0].State, v.Paths[1].State, v.LastVPNDrop)
	}
}

func TestOverview_NothingSetUp(t *testing.T) {
	f := newOverviewFixture(t, flowOpts{noUplinks: true, noLAN: true})
	v := f.see()
	if v.State != "not_set_up" || v.Paths[0].State != "not_set" || v.Paths[1].State != "not_set" {
		t.Errorf("state %q, paths %+v", v.State, v.Paths)
	}
	b, _ := json.Marshal(v)
	var raw map[string]any
	_ = json.Unmarshal(b, &raw)
	for _, k := range []string{"lines", "vpns"} {
		if _, ok := raw[k].([]any); !ok {
			t.Errorf("%s = %v, want an empty list", k, raw[k])
		}
	}
	if _, ok := raw["home"].(map[string]any)["devices"].([]any); !ok {
		t.Error("devices is not a list")
	}
}

func TestOverview_AnUnpluggedLineIsStillListed(t *testing.T) {
	f := newOverviewFixture(t, flowOpts{vpnActive: true, wgFresh: true})
	f.run(8)
	f.rows[0].Present = false
	f.run(1)
	v := f.see()
	if len(v.Lines) != 2 {
		t.Fatalf("lines = %+v", v.Lines)
	}
	i := slices.IndexFunc(v.Lines, func(l OverviewLine) bool { return l.IfName == "eth0" })
	// Nothing else takes domestic traffic here: the rules drop it.
	if v.Lines[i].State != "down" || v.State != "line_down" || v.Paths[0].State != "down" || v.Paths[0].VPN != "" || v.Paths[1].State != "working" {
		t.Errorf("line %+v, state %q, paths %+v", v.Lines[i], v.State, v.Paths)
	}
}

// The web side is written against these names.
func TestOverview_Names(t *testing.T) {
	f := newOverviewFixture(t, flowOpts{vpnActive: true, wgFresh: true})
	f.Devices = &system.FakeDeviceSource{Ageing: 300, FDBRows: []system.FDBEntry{{MAC: "b8:27:eb:aa:bb:01", Port: "eth5", Updated: 1}}}
	f.run(8)
	b, err := json.Marshal(f.see())
	if err != nil {
		t.Fatal(err)
	}
	var v map[string]any
	if err := json.Unmarshal(b, &v); err != nil {
		t.Fatal(err)
	}
	first := func(m any, k string) any { return m.(map[string]any)[k].([]any)[0] }
	for name, c := range map[string]struct {
		got  any
		want []string
	}{
		"overview": {v, []string{"checked_at", "home", "last_vpn_drop", "lines", "paths", "state", "today", "vpn_retry", "vpns"}},
		"path":     {first(v, "paths"), []string{"id", "latency_ms", "line", "line_if", "since", "state", "vpn"}},
		"line": {first(v, "lines"), []string{"address", "gateway_ms", "if_name", "internet_ms", "label", "loss_pct", "ms_high", "ms_low",
			"rx_bps", "slot", "state", "today_rx", "today_tx", "tx_bps"}},
		"vpn": {first(v, "vpns"), []string{"id", "internet_ms", "last_handshake", "line", "loss_pct", "ms_high", "ms_low", "name", "place", "role",
			"rx_bps", "server", "share_pct", "since", "source", "state", "today_rx", "today_tx", "total_rx", "total_since", "total_tx", "tx_bps"}},
		"home":   {v["home"], []string{"devices", "wifi", "wifi_bps", "wifi_live", "wifi_name", "wired", "wired_bps"}},
		"wifi":   {v["home"].(map[string]any)["wifi_live"], []string{"network", "reason", "state"}},
		"device": {first(v["home"], "devices"), []string{"by", "ip", "mac", "name", "port", "rx_bps", "tx_bps"}},
	} {
		got := keys(c.got.(map[string]any))
		slices.Sort(got)
		if !slices.Equal(got, c.want) {
			t.Errorf("%s = %v, want %v", name, got, c.want)
		}
	}
}

func TestLastHour_LeavesOutTheOddOnes(t *testing.T) {
	u := &networkUsecase{}
	r := u.ring("eth0")
	for i := range 100 {
		s := HealthSample{Unix: int64(i), OKRatio: 1, RTTms: 14}
		switch i {
		case 7:
			s.RTTms = 900
		case 50:
			s.OKRatio, s.RTTms = 0.5, 0
		}
		r.push(s)
	}
	q := u.lastHour("eth0")
	if q.lossPct != 0.5 || *q.low != 14 || *q.high != 14 {
		t.Errorf("loss %v, %d to %d", q.lossPct, *q.low, *q.high)
	}
}

func TestGatewayPings_ASilentGatewayIsNotAskedEveryTime(t *testing.T) {
	asked := 0
	u := &networkUsecase{Deps: Deps{PingGateway: func(context.Context, string, string) (time.Duration, error) {
		asked++
		return 0, errors.New("no answer")
	}}}
	rows := []domain.NetworkInterface{{IfName: "eth0", LearnedGateway: "192.0.2.1"}}
	lines := []lineNow{{Uplink: Uplink{IfName: "eth0"}}}
	for range 3 {
		if got := u.gatewayPings(context.Background(), rows, lines); len(got) != 0 {
			t.Fatalf("pings = %v", got)
		}
		p := u.pings["eth0"]
		p.at = p.at.Add(-10 * time.Second)
		u.pings["eth0"] = p
	}
	if asked != 1 {
		t.Errorf("asked %d times in half a minute", asked)
	}
}

func TestEventsFeed_TellsWhatHappened(t *testing.T) {
	f := newKeeperFixture(t)
	line := func(m map[string]spanState, s string) map[string]spanState {
		m["line:enp1s0"] = spanState{state: s}
		return m
	}
	f.step(0, nil, nil, line(vpns("working", "in_use", "spare"), "working"))
	f.step(time.Minute, nil, nil, line(vpns("blocked", "down", "spare"), "working"))
	f.step(2*time.Minute, nil, nil, line(vpns("working", "down", "in_use"), "working"))
	f.step(time.Hour/10, nil, nil, line(vpns("working", "in_use", "spare"), "down"))
	f.step(3*time.Minute, nil, nil, line(vpns("working", "in_use", "spare"), "working"))
	f.Flush(context.Background())

	u := &networkUsecase{traffic: f.trafficKeeper}
	f.trafficKeeper.lastAt = f.at
	u.IfRepo = &stubIfRepo{rows: []domain.NetworkInterface{{IfName: "enp1s0", Label: "Home fiber", Role: domain.RoleWAN}}}
	u.OtherEvents = func(context.Context, int) ([]feed.Event, error) {
		return []feed.Event{feed.New(f.at.Add(time.Minute), "signed_in", map[string]any{"name": "admin"})}, nil
	}
	spans, err := f.recent(context.Background(), f.at)
	if err != nil {
		t.Fatal(err)
	}
	got := feed.Latest(20, spanEvents(spans, u.uplinkLabels(context.Background())))
	want := []struct{ kind, key, value string }{
		{"line_back", "line", "Home fiber"},
		{"vpn_back", "vpn", "NasNet VPN"},
		{"line_stopped", "line", "Home fiber"},
		{"vpn_took_over", "vpn", "Frankfurt"},
		{"vpn_stopped", "vpn", "NasNet VPN"},
	}
	if len(got) != len(want) {
		t.Fatalf("events = %+v", got)
	}
	seen := map[string]feed.Event{}
	for _, e := range got {
		seen[e.Kind] = e
	}
	for _, w := range want {
		e := seen[w.kind]
		if e.Params[w.key] != w.value || e.TextKey != "events."+w.kind {
			t.Errorf("%s = %+v", w.kind, e)
		}
	}
	if seen["vpn_stopped"].Params["blocked"] != true || seen["vpn_took_over"].Params["instead_of"] != "NasNet VPN" {
		t.Errorf("events = %+v", got)
	}
	if got[0].Kind != "line_back" || got[len(got)-1].Kind != "vpn_stopped" {
		t.Errorf("not newest first: %+v", got)
	}
	if seen["line_back"].Params["seconds"] != int64(180) {
		t.Errorf("line_back = %+v", seen["line_back"])
	}
}

func TestEventsFeed_AddsWhatThePanelDid(t *testing.T) {
	u := &networkUsecase{traffic: newTrafficKeeper(nil)}
	u.OtherEvents = func(_ context.Context, limit int) ([]feed.Event, error) {
		return []feed.Event{feed.New(time.Now(), "backup_saved", nil)}, nil
	}
	got, err := u.EventsFeed(context.Background(), 5)
	if err != nil || len(got) != 1 || got[0].Kind != "backup_saved" {
		t.Errorf("events = %+v, %v", got, err)
	}
	u.OtherEvents = nil
	if got, _ := u.EventsFeed(context.Background(), 5); got == nil {
		t.Error("an empty list came back as null")
	}
}
