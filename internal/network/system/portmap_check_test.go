package system

import (
	"context"
	"errors"
	"net/netip"
	"strings"
	"testing"
	"time"
)

func TestCheckPortMap(t *testing.T) {
	self := testWAN().SelfIP.String()
	refuse := func(code int) *fakeLine {
		l := liveLine()
		l.addFault = func(string, string) int { return code }
		return l
	}
	with := func(change func(*fakeLine)) *fakeLine { l := liveLine(); change(l); return l }
	for _, tc := range []struct {
		name    string
		line    *fakeLine
		rows    map[string]fakeRow
		reason  string
		canOpen bool
		port    string
		trial   bool // a forward was really asked for
	}{
		{name: "works", line: liveLine(), reason: PortMapReasonOK, canOpen: true, port: PortMapPortFree, trial: true},
		{name: "not allowed", line: refuse(606), reason: PortMapReasonRefused, port: PortMapPortFree, trial: true},
		{name: "broken", line: refuse(501), reason: PortMapReasonFailed, port: PortMapPortFree, trial: true},
		{name: "permanent only", line: refuse(725), reason: PortMapReasonPermanentOnly, canOpen: true, port: PortMapPortFree, trial: true},
		{name: "same port on both sides", line: refuse(724), reason: PortMapReasonOK, canOpen: true, port: PortMapPortFree, trial: true},
		{name: "yes, but nothing appears", line: with(func(l *fakeLine) { l.forgets = true }),
			reason: PortMapReasonNotListed, port: PortMapPortFree, trial: true},
		{name: "cannot list, still works", line: with(func(l *fakeLine) { l.noQuery = true }),
			reason: PortMapReasonOK, canOpen: true, port: PortMapPortFree, trial: true},
		{name: "another device has it", line: liveLine(), rows: map[string]fakeRow{"TCP:443": {"192.168.1.77", "443", "0"}},
			reason: PortMapReasonPortTaken, port: PortMapPortTaken},
		{name: "already ours", line: liveLine(), rows: map[string]fakeRow{"TCP:443": {self, "443", "0"}},
			reason: PortMapReasonOK, canOpen: true, port: PortMapPortOurs},
		{name: "carrier NAT address", line: with(func(l *fakeLine) { l.extIP = "100.70.1.2" }),
			reason: PortMapReasonNotPublic, port: PortMapPortFree},
		{name: "hidden private address", line: with(func(l *fakeLine) { l.extIP = "" }),
			reason: PortMapReasonNotPublic, port: PortMapPortFree},
		{name: "modem line down", line: with(func(l *fakeLine) { l.extIP, l.status = "0.0.0.0", "Disconnected" }),
			reason: PortMapReasonModemOffline, port: PortMapPortFree},
	} {
		t.Run(tc.name, func(t *testing.T) {
			m := &fakeModem{desc: igdDesc("<device><manufacturer>ZTE</manufacturer><modelName>F670L</modelName>", [2]string{ipV1, "/ctl"}),
				lines: map[string]*fakeLine{"/ctl": tc.line}, rows: tc.rows}
			c, wan := m.start(t)
			before := len(m.rows)
			got, err := CheckPortMap(context.Background(), c, wan, "tcp", 443)
			if err != nil {
				t.Fatal(err)
			}
			if got.Reason != tc.reason || got.CanOpen != tc.canOpen || got.Port.State != tc.port || got.Leftover {
				t.Fatalf("%+v", got)
			}
			if !got.UPnP || got.PMP || got.Model != "ZTE F670L" {
				t.Fatalf("modem: %+v", got)
			}
			if len(m.rows) != before {
				t.Fatalf("left behind: %v", m.rows)
			}
			if strings.Contains(m.log(), "Add") != tc.trial || strings.Contains(m.log(), "/0") {
				t.Fatalf("calls: %s", m.log())
			}
		})
	}
}

func TestCheckPortMapWithoutAModem(t *testing.T) {
	direct := testWAN()
	direct.SelfIP = netip.MustParseAddr("203.0.113.9")
	for _, tc := range []struct {
		name   string
		wan    PortMapWAN
		fake   *FakePortMapper
		reason string
	}{
		{"nothing answers", testWAN(), &FakePortMapper{}, PortMapReasonNoAnswer},
		{"switched off", testWAN(), &FakePortMapper{ProbeRes: PortMapProbe{Denied: true}}, PortMapReasonRefused},
		{"no modem in between", direct, &FakePortMapper{}, PortMapReasonDirect},
		{"goes quiet halfway", testWAN(), &FakePortMapper{ProbeRes: PortMapProbe{PMP: true}, MapErr: context.DeadlineExceeded}, PortMapReasonNoAnswer},
	} {
		got, err := CheckPortMap(context.Background(), tc.fake, tc.wan, "udp", 443)
		if err != nil || got.Reason != tc.reason || got.CanOpen != (tc.reason == PortMapReasonDirect) {
			t.Fatalf("%s: %+v %v", tc.name, got, err)
		}
	}
}

// The trial must not point at a service that is already running here.
func TestCheckAimsTheTrialAtAnEmptyPort(t *testing.T) {
	fake := &FakePortMapper{ProbeRes: PortMapProbe{PMP: true, ExternalIP: netip.MustParseAddr("203.0.113.7")}}
	if _, err := CheckPortMap(context.Background(), fake, testWAN(), "udp", 443); err != nil {
		t.Fatal(err)
	}
	r := fake.Requests[0]
	if r.ExternalHint != 443 || r.InternalPort < 49152 || !r.Exact || !r.NoPermanent || r.Lifetime > 5*time.Minute {
		t.Fatalf("trial: %+v", r)
	}
	if len(fake.Mapped) != 0 || fake.Unmaps() != 1 {
		t.Fatalf("trial left behind: %+v", fake.Mapped)
	}
}

// cancelOnMap is a caller who leaves while the modem is still thinking.
type cancelOnMap struct {
	*FakePortMapper
	cancel context.CancelFunc
}

func (c cancelOnMap) Map(ctx context.Context, wan PortMapWAN, p PortMapProbe, r PortMapRequest) (PortMapLease, error) {
	_, _ = c.FakePortMapper.Map(ctx, wan, p, r)
	c.cancel()
	return PortMapLease{}, context.Canceled
}

func (c cancelOnMap) Unmap(ctx context.Context, wan PortMapWAN, l PortMapLease) error {
	if ctx.Err() != nil {
		return ctx.Err() // a cleanup on the caller's clock would never leave
	}
	return c.FakePortMapper.Unmap(ctx, wan, l)
}

func TestCancelledCheckAndOpenStillCleanUp(t *testing.T) {
	probe := PortMapProbe{PMP: true, UPnP: true, ExternalIP: netip.MustParseAddr("203.0.113.7")}
	for name, run := range map[string]func(context.Context, PortMapper) error{
		"check": func(ctx context.Context, m PortMapper) error {
			_, err := CheckPortMap(ctx, m, testWAN(), "udp", 443)
			return err
		},
		"open": func(ctx context.Context, m PortMapper) error {
			_, err := OpenPortMap(ctx, m, testWAN(), "udp", 443, "x")
			return err
		},
	} {
		ctx, cancel := context.WithCancel(context.Background())
		fake := &FakePortMapper{ProbeRes: probe}
		if err := run(ctx, cancelOnMap{fake, cancel}); !errors.Is(err, context.Canceled) {
			t.Fatalf("%s: %v", name, err)
		}
		if len(fake.Mapped) != 0 {
			t.Fatalf("%s left a forward on the modem: %+v", name, fake.Mapped)
		}
	}
}

func TestCheckStopsWhenTheCallerLeaves(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 50*time.Millisecond)
	defer cancel()
	c := testClient(1, 1)
	c.probeWindow = 5 * time.Second
	start := time.Now()
	if _, err := CheckPortMap(ctx, c, testWAN(), "udp", 443); err == nil || time.Since(start) > time.Second {
		t.Fatalf("err %v after %v", err, time.Since(start))
	}
}

func TestOpenAndClosePortMap(t *testing.T) {
	for _, tc := range []struct {
		name   string
		change func(*fakeLine)
		rows   map[string]fakeRow
		reason string
		open   bool
	}{
		{name: "works", reason: PortMapReasonOK, open: true},
		{name: "permanent only", reason: PortMapReasonPermanentOnly, open: true, change: func(l *fakeLine) {
			l.addFault = func(_, lease string) int {
				if lease != "0" {
					return 725
				}
				return 0
			}
		}},
		{name: "nothing appears", reason: PortMapReasonNotListed, change: func(l *fakeLine) { l.forgets = true }},
		{name: "taken", reason: PortMapReasonPortTaken, rows: map[string]fakeRow{"UDP:443": {"192.168.1.77", "443", "0"}}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			line := liveLine()
			if tc.change != nil {
				tc.change(line)
			}
			m := &fakeModem{desc: igdDesc("<device>", [2]string{ipV1, "/ctl"}), lines: map[string]*fakeLine{"/ctl": line}, rows: tc.rows}
			c, wan := m.start(t)
			got, err := OpenPortMap(context.Background(), c, wan, "udp", 443, "nasnet:phones")
			if err != nil || got.Reason != tc.reason || got.Open != tc.open || got.Verified != tc.open {
				t.Fatalf("%+v %v", got, err)
			}
			if r, ok := m.row("UDP:443"); tc.open && (!ok || r.port != "443") {
				t.Fatalf("row: %+v", r)
			}
			if !tc.open {
				if tc.rows != nil && m.log() != "" {
					t.Fatalf("another device's forward was touched: %s", m.log())
				}
				return
			}
			for range 2 { // closing twice is not an error
				if err := ClosePortMap(context.Background(), c, wan, got.Lease); err != nil {
					t.Fatal(err)
				}
			}
			if _, ok := m.row("UDP:443"); ok {
				t.Fatal("still open")
			}
		})
	}
}

func TestPortMapOutsideChanged(t *testing.T) {
	old, now := netip.MustParseAddr("203.0.113.7"), netip.MustParseAddr("203.0.113.8")
	fake := &FakePortMapper{ProbeRes: PortMapProbe{UPnP: true, ExternalIP: old}}
	if _, changed, err := PortMapOutsideChanged(context.Background(), fake, testWAN(), old); changed || err != nil {
		t.Fatalf("changed %v err %v", changed, err)
	}
	fake.ProbeRes.ExternalIP = now
	if ip, changed, err := PortMapOutsideChanged(context.Background(), fake, testWAN(), old); !changed || ip != now || err != nil {
		t.Fatalf("ip %v changed %v err %v", ip, changed, err)
	}
	fake.ProbeRes = PortMapProbe{}
	if _, changed, err := PortMapOutsideChanged(context.Background(), fake, testWAN(), old); changed || err == nil {
		t.Fatal("silence is not a new address")
	}
}
