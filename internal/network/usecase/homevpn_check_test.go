package usecase

import (
	"context"
	"crypto/tls"
	"errors"
	"net"
	"net/netip"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"testing"
	"time"

	homevpn "github.com/nasnet-community/nasnet-panel-linux/internal/homevpn/domain"
	homevpnUC "github.com/nasnet-community/nasnet-panel-linux/internal/homevpn/usecase"
	"github.com/nasnet-community/nasnet-panel-linux/internal/network/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/network/system"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/nft"
)

var (
	_ homevpnUC.HomeLines       = (*networkUsecase)(nil)
	_ homevpnUC.PublicIPChecker = (*networkUsecase)(nil)
	_ homevpnUC.ModemPorts      = (*networkUsecase)(nil)
	_ homevpnUC.OutsideCaller   = (*networkUsecase)(nil)
	_ homevpnUC.AddressWatcher  = (*networkUsecase)(nil)
)

func init() { borrowWait = 2 * time.Second }

const (
	homePort, dishPort = 2, 3 // enp2s0 and enp3s0
	homePublic         = "203.0.113.57"
	dishPublic         = "198.51.100.70"
)

// checkFixture is a box before its setup, with a home internet line and a
// Starlink that both hand out the same address.
type checkFixture struct {
	*detectFixture
	modem *system.FakePortMapper
	// forward is what the modem does with a call to its public address.
	forward func(ctx context.Context) (net.Conn, error)
	calls   atomic.Int32
}

func newCheckFixture(t *testing.T) *checkFixture {
	t.Helper()
	f := &checkFixture{detectFixture: newDetectFixture(t), modem: &system.FakePortMapper{}}
	f.PortMap = f.modem
	f.plugIn("enp2s0", "192.168.1.50/24", "192.168.1.1")
	f.plugIn("enp3s0", "192.168.1.50/24", "192.168.1.1")
	f.far.public["enp2s0"], f.far.public["enp3s0"] = homePublic, dishPublic
	f.k.DialFn = func(ctx context.Context, p *system.LinePath, ifName, network, addr string) (net.Conn, error) {
		if host, _, _ := net.SplitHostPort(addr); host == homePublic {
			f.calls.Add(1)
			if f.forward == nil {
				return nil, syscall.ETIMEDOUT
			}
			return f.forward(ctx)
		}
		return f.far.dial(ctx, p, ifName, network, addr)
	}
	return f
}

func (f *checkFixture) arrive(ctx context.Context) (net.Conn, error) {
	return f.k.Arrive(ctx, "enp2s0", 443)
}

func (f *checkFixture) ask(t *testing.T, q homevpn.PublicIPQuestion) homevpn.PublicIPCheck {
	t.Helper()
	res, err := f.CheckPublicIP(bg, q)
	if err != nil {
		t.Fatal(err)
	}
	f.nothingLeft(t)
	return res
}

// nothingLeft also looks at the modem, and that the ports go back in the end.
func (f *checkFixture) nothingLeft(t *testing.T) {
	t.Helper()
	if n := f.k.Busy(); n != 0 {
		t.Errorf("%d tables, addresses or listeners were left", n)
	}
	for _, name := range []string{"enp2s0", "enp3s0"} {
		opened := 0
		for _, c := range f.k.Calls {
			if c == "close "+name {
				opened++
			}
		}
		if got := f.k.Count(f.k.Released, name); got > opened {
			t.Errorf("%s: %d leases handed back, %d lines closed", name, got, opened)
		}
	}
	if len(f.modem.Mapped) != 0 {
		t.Errorf("the modem still forwards %+v", f.modem.Mapped)
	}
	if err := f.StopDetect(bg); err != nil {
		t.Error(err)
	}
	f.clean(t)
}

func question(call bool) homevpn.PublicIPQuestion {
	return homevpn.PublicIPQuestion{Line: homevpn.LinePick{InterfaceID: homePort, Peer: browser},
		Outside: dishPort, Port: 443, Call: call}
}

func upnpModem(outside string) system.PortMapProbe {
	p := system.PortMapProbe{UPnP: true, Model: "Example modem", Line: system.PortMapLineUp}
	p.ExternalIP, _ = netip.ParseAddr(outside)
	return p
}

func TestCheckPublicIP_WhatTheModemSays(t *testing.T) {
	hidden := upnpModem("")
	hidden.NoOutsideIP = true
	offline := hidden
	offline.Line = system.PortMapLineDown
	for _, tc := range []struct {
		name   string
		line   string // the address on the cable
		modem  *system.FakePortMapper
		lookup string
		want   string // result, reason, outside, from, shared, port on the modem
	}{
		{"the router has it", homePublic + "/24", &system.FakePortMapper{}, homePublic, "direct,,203.0.113.57,line,no,unknown"},
		{"opens", "", &system.FakePortMapper{ProbeRes: upnpModem(homePublic)}, homePublic, "modem_opens,,203.0.113.57,modem,no,free"},
		{"ours already", "", &system.FakePortMapper{ProbeRes: upnpModem(homePublic),
			Entries: map[string]system.PortMapEntry{"tcp/443": {State: system.PortMapPortOurs}}}, homePublic,
			"modem_opens,,203.0.113.57,modem,no,ours"},
		{"only for good", "", &system.FakePortMapper{ProbeRes: upnpModem(homePublic), MapErr: system.ErrPortMapPermanentOnly},
			homePublic, "modem_opens,,203.0.113.57,modem,no,free"},
		{"another device has it", "", &system.FakePortMapper{ProbeRes: upnpModem(homePublic),
			Entries: map[string]system.PortMapEntry{"tcp/443": {State: system.PortMapPortTaken, Client: netip.MustParseAddr("192.168.1.60")}}},
			homePublic, "forward_needed,port_taken,203.0.113.57,modem,no,taken 192.168.1.60"},
		{"says no", "", &system.FakePortMapper{ProbeRes: upnpModem(homePublic), MapErr: system.ErrPortMapDenied},
			homePublic, "forward_needed,refused,203.0.113.57,modem,no,free"},
		{"says yes and does nothing", "", &system.FakePortMapper{ProbeRes: upnpModem(homePublic), GrantListing: system.PortMapMissing},
			homePublic, "forward_needed,refused,203.0.113.57,modem,no,free"},
		{"its line is down", "", &system.FakePortMapper{ProbeRes: offline}, "", "forward_needed,no_answer,,,unknown,free"},
		{"silent", "", &system.FakePortMapper{}, homePublic, "forward_needed,no_answer,203.0.113.57,lookup,unknown,unknown"},
		{"silent, 100.64 on the cable", "100.64.0.9/10", &system.FakePortMapper{}, homePublic,
			"forward_needed,no_answer,203.0.113.57,lookup,unknown,unknown"},
		{"silent, nobody knows the address", "", &system.FakePortMapper{}, "", "forward_needed,no_answer,,,unknown,unknown"},
		{"has a shared address", "", &system.FakePortMapper{ProbeRes: upnpModem("100.64.12.7")}, homePublic,
			"no_public_ip,,100.64.12.7,modem,yes,free"},
		{"is behind another modem", "", &system.FakePortMapper{ProbeRes: upnpModem("192.168.0.2")}, homePublic,
			"no_public_ip,,192.168.0.2,modem,yes,free"},
		{"doesn't mention its private address", "", &system.FakePortMapper{ProbeRes: hidden}, homePublic,
			"no_public_ip,,203.0.113.57,lookup,yes,free"},
		{"the internet sees another one", "", &system.FakePortMapper{ProbeRes: upnpModem("203.0.113.99")}, homePublic,
			"modem_opens,,203.0.113.99,modem,likely,free"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			f := newCheckFixture(t)
			f.modem, f.PortMap = tc.modem, tc.modem
			if outside := tc.modem.ProbeRes.ExternalIP; outside.IsValid() {
				tc.modem.GrantIP = outside
			}
			f.far.public["enp2s0"] = tc.lookup
			line := "192.168.1.50/24"
			if tc.line != "" {
				line = tc.line
				f.plugIn("enp2s0", tc.line, netip.MustParsePrefix(tc.line).Masked().Addr().Next().String())
			}
			res := f.ask(t, question(false))
			got := strings.Join([]string{string(res.Result), string(res.Reason), res.OutsideAddress, string(res.OutsideFrom),
				string(res.Shared), strings.TrimSpace(string(res.Modem.Port) + " " + res.Modem.TakenBy)}, ",")
			if got != tc.want {
				t.Errorf("got  %s\nwant %s", got, tc.want)
			}
			self := netip.MustParsePrefix(line).Addr().String()
			if res.LineAddress != self || res.Forward != (homevpn.Forward{Proto: "tcp", FromPort: 443, ToAddress: self, ToPort: 443}) {
				t.Errorf("line %s, forward %+v", res.LineAddress, res.Forward)
			}
			if res.Called || res.Call != "" || f.k.Raised["enp3s0"] != 0 {
				t.Errorf("nobody asked for a call: %+v", res)
			}
		})
	}
}

// The mapper's sockets need the line's own mark: no other table knows a way.
func TestCheckPublicIP_AsksTheModemOverTheOpenedLine(t *testing.T) {
	f := newCheckFixture(t)
	seen := make(chan system.PortMapWAN, 1)
	f.PortMap = wanSpy{f.modem, seen}
	f.ask(t, question(false))
	wan := <-seen
	if wan.IfName != "enp2s0" || wan.Mark != system.LineMark(0) || wan.SelfIP.String() != "192.168.1.50" {
		t.Errorf("asked over %+v", wan)
	}
}

type wanSpy struct {
	*system.FakePortMapper
	seen chan system.PortMapWAN
}

func (s wanSpy) Probe(ctx context.Context, wan system.PortMapWAN) (system.PortMapProbe, error) {
	select {
	case s.seen <- wan:
	default:
	}
	return s.FakePortMapper.Probe(ctx, wan)
}

// hops plays the way out of a line, one answer per number of hops.
type hops struct{ theirs, control, next system.HopAnswer }

func (h hops) try(_ context.Context, to netip.AddrPort, ttl int) system.HopAnswer {
	switch {
	case ttl == 2:
		return h.next
	case to.Addr() == hopControl:
		return h.control
	}
	return h.theirs
}

func TestWhoHolds(t *testing.T) {
	gw, provider := netip.MustParseAddr("192.168.1.1"), netip.MustParseAddr("10.20.0.1")
	outside := netip.MustParseAddr(homePublic)
	expired := func(a netip.Addr) system.HopAnswer { return system.HopAnswer{Expired: true, From: a} }
	var silent system.HopAnswer
	answered := system.HopAnswer{Ended: true}
	for _, tc := range []struct {
		name string
		line string
		way  hops
		want homevpn.Shared
	}{
		{"the modem answers for it", "", hops{theirs: answered, control: expired(gw)}, homevpn.SharedNo},
		{"it lies behind the provider", "", hops{theirs: expired(gw), control: expired(gw), next: expired(provider)}, homevpn.SharedLikely},
		{"the provider refuses it", "", hops{theirs: expired(gw), control: expired(gw), next: system.HopAnswer{From: provider}}, homevpn.SharedLikely},
		{"the modem drops it", "", hops{theirs: silent, control: expired(gw)}, homevpn.SharedUnknown},
		{"the modem never says so", "", hops{}, homevpn.SharedUnknown},
		{"a modem that doesn't count hops", "", hops{theirs: answered, control: silent}, homevpn.SharedUnknown},
		{"a modem that answers for everybody", "", hops{theirs: answered, control: answered}, homevpn.SharedUnknown},
		// All ports go to a device at home: it dies on the way there, not outside
		{"a device at home gets it and is silent", "", hops{theirs: expired(gw), control: expired(gw), next: silent}, homevpn.SharedUnknown},
		{"a device at home gets it and says no", "", hops{theirs: expired(gw), control: expired(gw),
			next: system.HopAnswer{From: netip.MustParseAddr("192.168.1.60")}}, homevpn.SharedUnknown},
		{"a device at home answers as the modem", "", hops{theirs: expired(gw), control: expired(gw), next: answered}, homevpn.SharedUnknown},
		{"somebody else speaks for the modem", "", hops{theirs: answered, control: expired(provider)}, homevpn.SharedUnknown},
		// Without a modem the next box is the provider's own
		{"100.64 on the cable", "100.64.0.9/10", hops{theirs: answered, control: expired(netip.MustParseAddr("100.64.0.1"))}, homevpn.SharedUnknown},
		{"10.x on the cable", "10.20.30.50/24", hops{theirs: answered, control: expired(netip.MustParseAddr("10.20.30.1"))}, homevpn.SharedUnknown},
		{"172.16 on the cable", "172.16.5.50/24", hops{theirs: answered, control: expired(netip.MustParseAddr("172.16.5.1"))}, homevpn.SharedUnknown},
		{"10.x on the cable, behind another box", "10.20.30.50/24", hops{theirs: expired(netip.MustParseAddr("10.20.30.1")),
			control: expired(netip.MustParseAddr("10.20.30.1")), next: expired(provider)}, homevpn.SharedLikely},
	} {
		t.Run(tc.name, func(t *testing.T) {
			line := netip.MustParsePrefix("192.168.1.50/24")
			if tc.line != "" {
				line = netip.MustParsePrefix(tc.line)
			}
			if got := whoHolds(bg, tc.way.try, line, line.Masked().Addr().Next(), outside); got != tc.want {
				t.Errorf("got %s, want %s", got, tc.want)
			}
		})
	}
	try := func(context.Context, netip.AddrPort, int) system.HopAnswer {
		t.Error("asked for nothing")
		return silent
	}
	for _, a := range []netip.Addr{{}, gw, netip.MustParseAddr("192.168.1.50")} {
		if got := whoHolds(bg, try, netip.MustParsePrefix("192.168.1.50/24"), gw, a); got != homevpn.SharedUnknown {
			t.Errorf("%v: %s", a, got)
		}
	}
}

func TestCheckPublicIP_SharedWithASilentModem(t *testing.T) {
	f := newCheckFixture(t)
	gw := netip.MustParseAddr("192.168.1.1")
	f.k.HopFn = func(_ context.Context, p *system.LinePath, h system.HopTry) (system.HopAnswer, error) {
		if p == nil || p.IfName != "enp2s0" || h.From.String() != "192.168.1.50" || h.To.Port() < 49152 {
			t.Errorf("tried %+v over %+v", h, p)
		}
		return hops{theirs: system.HopAnswer{Ended: true}, control: system.HopAnswer{Expired: true, From: gw}}.try(nil, h.To, h.TTL), nil
	}
	if res := f.ask(t, question(false)); res.Shared != homevpn.SharedNo {
		t.Errorf("shared = %s", res.Shared)
	}
	// Two lookups, two addresses: whatever the hops say, others have them too
	f = newCheckFixture(t)
	asker := &pool{world: f.far, addrs: []string{homePublic, "203.0.113.58"}}
	f.asker = asker
	if res := f.ask(t, question(false)); res.Shared != homevpn.SharedLikely || res.OutsideAddress != homePublic {
		t.Errorf("shared = %s of %s", res.Shared, res.OutsideAddress)
	}
}

// pool gives another public address each time.
type pool struct {
	*world
	mu    sync.Mutex
	addrs []string
}

func (p *pool) PublicAddr(context.Context, lineDial, []netip.Addr) netip.Addr {
	p.mu.Lock()
	defer p.mu.Unlock()
	a := p.addrs[0]
	if len(p.addrs) > 1 {
		p.addrs = p.addrs[1:]
	}
	return netip.MustParseAddr(a)
}

func TestCheckPublicIP_CallsFromOutside(t *testing.T) {
	page := func(ctx context.Context) (net.Conn, error) { // the modem's own web page
		word, err := oneTimeWord()
		theirs, ours := net.Pipe()
		go func() { _ = tls.Server(ours, &tls.Config{Certificates: []tls.Certificate{word}}).HandshakeContext(ctx) }()
		return theirs, err
	}
	mute := func(context.Context) (net.Conn, error) { theirs, _ := net.Pipe(); return theirs, nil }
	refused := func(context.Context) (net.Conn, error) { return nil, syscall.ECONNREFUSED }
	for _, tc := range []struct {
		name  string
		setup func(f *checkFixture, q *homevpn.PublicIPQuestion)
		want  string // result, call, called
		calls int32
	}{
		{"arrives", func(f *checkFixture, _ *homevpn.PublicIPQuestion) { f.forward = f.arrive }, "reached,ok,yes", 1},
		{"is dropped", func(*checkFixture, *homevpn.PublicIPQuestion) {}, "not_reached,failed,yes", 1},
		{"is refused", func(f *checkFixture, _ *homevpn.PublicIPQuestion) { f.forward = refused }, "not_reached,failed,yes", 1},
		{"ends at the modem's page", func(f *checkFixture, _ *homevpn.PublicIPQuestion) { f.forward = page }, "not_reached,failed,yes", 1},
		{"ends at something mute", func(f *checkFixture, _ *homevpn.PublicIPQuestion) { f.forward = mute }, "not_reached,failed,yes", 1},
		// What the modem says explains more than a call that didn't arrive
		{"is dropped behind two modems", func(f *checkFixture, _ *homevpn.PublicIPQuestion) { f.modem.ProbeRes = upnpModem("192.168.0.2") },
			"no_public_ip,failed,yes", 1},
		{"arrives past two modems", func(f *checkFixture, _ *homevpn.PublicIPQuestion) {
			f.forward, f.modem.ProbeRes = f.arrive, upnpModem("192.168.0.2")
		}, "reached,ok,yes", 1},
		// The check may not leave the port open, so there is nothing to call yet
		{"the modem would open it", func(f *checkFixture, _ *homevpn.PublicIPQuestion) {
			f.modem.ProbeRes, f.modem.GrantIP = upnpModem(homePublic), netip.MustParseAddr(homePublic)
		}, "modem_opens,,no", 0},
		{"no second line", func(_ *checkFixture, q *homevpn.PublicIPQuestion) { q.Outside = 0 }, "forward_needed,no_outside_line,no", 0},
		{"no cable in the second port", func(f *checkFixture, _ *homevpn.PublicIPQuestion) { f.k.Lines["enp3s0"].PlugsIn = false },
			"forward_needed,no_outside_line,no", 0},
		{"no address on the second line", func(f *checkFixture, _ *homevpn.PublicIPQuestion) { f.k.Lines["enp3s0"].Offer = nil },
			"forward_needed,no_outside_line,no", 0},
		{"the second line is offline", func(f *checkFixture, _ *homevpn.PublicIPQuestion) { f.far.public["enp3s0"] = "" },
			"forward_needed,no_outside_line,no", 0},
		{"both cables end in one modem", func(f *checkFixture, _ *homevpn.PublicIPQuestion) { f.far.public["enp3s0"] = homePublic },
			"forward_needed,no_outside_line,no", 0},
		{"nobody knows the address", func(f *checkFixture, _ *homevpn.PublicIPQuestion) { f.far.public["enp2s0"] = "" },
			"forward_needed,no_address,no", 0},
	} {
		t.Run(tc.name, func(t *testing.T) {
			f := newCheckFixture(t)
			q := question(true)
			tc.setup(f, &q)
			res := f.ask(t, q)
			got := string(res.Result) + "," + string(res.Call) + ",no"
			if res.Called {
				got = strings.TrimSuffix(got, "no") + "yes"
			}
			if got != tc.want || f.calls.Load() != tc.calls {
				t.Errorf("got %s after %d calls, want %s after %d", got, f.calls.Load(), tc.want, tc.calls)
			}
			if q.Outside == 0 && f.far.count(f.far.dialled, "enp3s0")+f.k.Raised["enp3s0"] != 0 {
				t.Error("the other port was used without asking")
			}
		})
	}
}

// Releasing needs a way out, and closing one line may not cost the other its own.
func TestCheckPublicIP_HandsBackBeforeItCloses(t *testing.T) {
	f := newCheckFixture(t)
	f.forward = f.arrive
	if _, err := f.CheckPublicIP(bg, question(true)); err != nil {
		t.Fatal(err)
	}
	if len(f.k.Calls) != 4 || !strings.HasPrefix(f.k.Calls[1], "release") || !strings.HasPrefix(f.k.Calls[2], "close") {
		t.Errorf("order: %v", f.k.Calls)
	}
}

// Whatever it is in the middle of, a stop leaves nothing behind.
func TestCheckPublicIP_StoppedHalfway(t *testing.T) {
	for name, hold := range map[string]func(f *checkFixture, here func()){
		"asking for an address": func(f *checkFixture, here func()) { f.k.LeaseDelay = time.Hour; go here() },
		"asking the modem": func(f *checkFixture, here func()) {
			f.modem.ProbeRes = upnpModem(homePublic)
			f.PortMap = slowMap{f.modem, here}
		},
		"trying the hops": func(f *checkFixture, here func()) {
			f.k.HopFn = func(ctx context.Context, _ *system.LinePath, _ system.HopTry) (system.HopAnswer, error) {
				here()
				<-ctx.Done()
				return system.HopAnswer{}, ctx.Err()
			}
		},
		"calling": func(f *checkFixture, here func()) {
			f.forward = func(ctx context.Context) (net.Conn, error) { here(); <-ctx.Done(); return nil, ctx.Err() }
		},
	} {
		for _, by := range []string{"the page", "an apply", "a new look"} {
			t.Run(name+", by "+by, func(t *testing.T) {
				f := newCheckFixture(t)
				ctx, cancel := context.WithCancel(bg)
				defer cancel()
				busy, stopped := make(chan struct{}), make(chan struct{})
				hold(f, sync.OnceFunc(func() { close(busy) }))
				want := homevpn.ErrNetworkBusy
				go func() {
					defer close(stopped)
					<-busy
					time.Sleep(20 * time.Millisecond)
					switch by {
					case "the page":
						cancel()
					case "an apply":
						_ = f.StopDetect(bg)
					default:
						_, _ = f.StartDetect(bg, true, browser)
					}
				}()
				if by == "the page" {
					want = context.Canceled
				}
				start := time.Now()
				if _, err := f.CheckPublicIP(ctx, question(true)); !errors.Is(err, want) {
					t.Errorf("err = %v, want %v", err, want)
				}
				if d := time.Since(start); d > 2*time.Second {
					t.Errorf("it took %s to stop", d)
				}
				<-stopped
				if by == "a new look" {
					_ = f.StopDetect(bg) // it has the ports now
				}
				f.nothingLeft(t)
			})
		}
	}
}

// slowMap answers a trial only after the caller has gone.
type slowMap struct {
	*system.FakePortMapper
	here func()
}

func (s slowMap) Map(ctx context.Context, wan system.PortMapWAN, p system.PortMapProbe, req system.PortMapRequest) (system.PortMapLease, error) {
	_, _ = s.FakePortMapper.Map(ctx, wan, p, req) // the modem did it all the same
	s.here()
	<-ctx.Done()
	return system.PortMapLease{}, ctx.Err()
}

func TestCheckPublicIP_WaitsForTheNetwork(t *testing.T) {
	f := newCheckFixture(t)
	unlock, err := system.TryNetworkLock(f.Paths)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := f.CheckPublicIP(bg, question(false)); !errors.Is(err, homevpn.ErrNetworkBusy) {
		t.Errorf("during an apply: %v", err)
	}
	if err := f.OverHomeLine(bg, homevpn.LinePick{InterfaceID: homePort}, nil); !errors.Is(err, homevpn.ErrNetworkBusy) {
		t.Errorf("a line during an apply: %v", err)
	}
	unlock()

	// Two askers on one port would share an address, and the first to finish
	// would take it away
	f.k.LeaseDelay = 30 * time.Millisecond
	if _, err := f.StartDetect(bg, true, browser); err != nil {
		t.Fatal(err)
	}
	if _, err := f.CheckPublicIP(bg, question(false)); err != nil {
		t.Fatal(err)
	}
	if v := f.state(t); v.State != "done" || port(t, v, "enp2s0").Address != "192.168.1.50" {
		t.Errorf("the look before it ended as %s", v.State)
	}
	f.nothingLeft(t)
}

func TestCheckPublicIP_LeavesTheBrowsersPortAlone(t *testing.T) {
	f := newCheckFixture(t)
	f.back.AddrList = []system.Addr{{IfName: "enp1s0", CIDR: "192.168.1.34/24"}}
	f.back.Routes = []system.Route{{Dest: "default", Gateway: "192.168.1.1", OifName: "enp1s0", Table: 254}}
	f.far.public["enp1s0"] = homePublic
	f.forward = func(ctx context.Context) (net.Conn, error) { return f.k.Arrive(ctx, "enp1s0", 443) }
	q := question(true)
	q.Line.InterfaceID = 1
	res := f.ask(t, q)
	if res.Result != homevpn.PublicIPReached || res.LineAddress != "192.168.1.34" || res.Gateway != "192.168.1.1" {
		t.Errorf("res = %+v", res)
	}
	if n := f.far.count(f.far.marked, "enp1s0"); n != 0 || f.k.Raised["enp1s0"]+f.k.Released["enp1s0"] != 0 {
		t.Error("the browser's port was changed")
	}
}

// Two modems of one brand hand out the same address. With it on a second port
// the page's own answers would leave there, and the page would hang.
func TestCheckPublicIP_SameAddressAsTheBrowsersPort(t *testing.T) {
	f := newCheckFixture(t)
	f.back.AddrList = []system.Addr{{IfName: "enp1s0", CIDR: "192.168.1.34/24"}}
	f.back.Routes = []system.Route{{Dest: "default", Gateway: "192.168.1.1", OifName: "enp1s0", Table: 254}}
	f.far.public["enp1s0"] = homePublic
	f.k.Lines["enp3s0"].Offer.Addr = netip.MustParsePrefix("192.168.1.34/24")
	q := question(true)
	q.Line.InterfaceID = 1
	if res := f.ask(t, q); res.Result != homevpn.PublicIPForwardNeeded || res.Call != homevpn.CallNoOutsideLine {
		t.Errorf("res = %+v", res)
	}
	if f.k.MaxOpen != 0 || f.k.Released["enp3s0"] != 1 {
		t.Errorf("%d lines opened, handed back %d times", f.k.MaxOpen, f.k.Released["enp3s0"])
	}

	// Two borrowed ports are fine with it: each has a table of its own
	f = newCheckFixture(t)
	f.forward = f.arrive
	f.k.Lines["enp3s0"].Offer.Addr = f.k.Lines["enp2s0"].Offer.Addr
	f.back.AddrList = []system.Addr{{IfName: "enp2s0", CIDR: f.k.Lines["enp2s0"].Offer.Addr.Addr().String() + "/32"}}
	if l, err := f.openLine(bg, "enp3s0", 1, system.LinkState{}, false); err != nil || !l.addr.IsValid() {
		t.Errorf("line = %+v, %v", l, err)
	}
}

func TestCheckPublicIP_NoCable(t *testing.T) {
	f := newCheckFixture(t)
	f.k.Lines["enp2s0"].PlugsIn = false
	if _, err := f.CheckPublicIP(bg, question(false)); err == nil {
		t.Error("a port without a cable has an answer")
	}
	f.nothingLeft(t)
	if _, err := f.CheckPublicIP(bg, homevpn.PublicIPQuestion{Port: 443}); err == nil {
		t.Error("no line is set up, and still an answer")
	}
}

func TestOverHomeLine_BeforeTheSetup(t *testing.T) {
	f := newCheckFixture(t)
	err := f.OverHomeLine(bg, homevpn.LinePick{InterfaceID: homePort, Peer: browser}, func(ctx context.Context, dial homevpn.DialFunc) error {
		if f.k.Busy() == 0 {
			t.Error("the line is not open")
		}
		_, err := dial(ctx, "tcp4", "192.0.2.45:22")
		return err
	})
	if err != nil || f.far.count(f.far.marked, "enp2s0") != 1 || f.k.Raised["enp3s0"] != 0 {
		t.Errorf("err %v, %d calls over the line", err, f.far.count(f.far.marked, "enp2s0"))
	}
	f.nothingLeft(t)
	failed := errors.New("no")
	if err := f.OverHomeLine(bg, homevpn.LinePick{InterfaceID: homePort}, func(context.Context, homevpn.DialFunc) error { return failed }); !errors.Is(err, failed) {
		t.Errorf("err = %v", err)
	}
	f.nothingLeft(t)
}

// A stranger who connects and says nothing can't keep the caller out.
func TestAnswerWith_Strangers(t *testing.T) {
	f := newCheckFixture(t)
	f.forward = func(ctx context.Context) (net.Conn, error) {
		for range callGuests / 2 {
			if _, err := f.arrive(ctx); err != nil {
				return nil, err
			}
		}
		return f.arrive(ctx)
	}
	if res := f.ask(t, question(true)); res.Result != homevpn.PublicIPReached {
		t.Errorf("result = %s", res.Result)
	}
}

// setUpFixture is the same home after its setup: both lines have a role.
type setUpFixture struct {
	*networkUsecase
	k       *system.FakeLineKernel
	far     *world
	modem   *system.FakePortMapper
	rules   *nft.FakeApplier
	rows    []domain.NetworkInterface
	back    *system.FakeBackend
	wg      *system.FakeWGDevice
	forward func(ctx context.Context, addr string) (net.Conn, error)
}

func newSetUpFixture(t *testing.T) *setUpFixture {
	t.Helper()
	row := func(id uint, name string, slot domain.UplinkSlot, gw string) domain.NetworkInterface {
		return domain.NetworkInterface{ID: id, IfName: name, Key: "mac:" + name, Role: domain.RoleWAN, Slot: slot, Source: "eth_pci",
			Present: true, Healthy: true, LearnedGateway: gw}
	}
	f := &setUpFixture{k: system.NewFakeLineKernel(), modem: &system.FakePortMapper{}, rules: &nft.FakeApplier{},
		far: &world{dish: map[string]string{}, public: map[string]string{"enp2s0": homePublic, "enp3s0": dishPublic, "": "192.0.2.200"},
			dialled: map[string]int{}, marked: map[string]int{}},
		rows: []domain.NetworkInterface{row(homePort, "enp2s0", domain.SlotDomestic, "192.168.1.1"),
			row(dishPort, "enp3s0", domain.SlotSecondary, "192.168.2.1")},
		back: system.NewFakeBackend(), wg: &system.FakeWGDevice{}}
	f.rows[0].Label = "Home fiber"
	f.back.AddrList = []system.Addr{{IfName: "enp2s0", CIDR: "192.168.1.34/24"}, {IfName: "enp3s0", CIDR: "192.168.2.34/24"}}
	f.networkUsecase = NewNetworkUsecase(Deps{
		RouterMode: true, PortMap: f.modem, Backend: f.back, Nft: nft.NewManager(f.rules), Lines: f.k, Paths: testPaths(t),
		IfRepo:   &stubIfRepo{rows: f.rows},
		LANRepo:  &stubLANRepo{cfg: &domain.LANConfig{InputFirewall: true}},
		Inbounds: stubInbounds{specs: []InboundSpec{{Tag: "wg", Proto: "udp", Port: 51820, Enabled: true}}},
		WG:       f.wg, VPNRepo: &fakeVPNRepo{rows: []domain.VPNProfile{{ID: 1, Name: "frankfurt", Enabled: true, WGSlot: new(int), Type: domain.VPNTypeWireGuard,
			Config: `{"private_key":"` + tPriv + `","address":"10.66.0.2/32","peer":{"public_key":"` + tPub +
				`","endpoint":"1.2.3.4:51820","allowed_ips":["0.0.0.0/0"]}}`}}},
	}).(*networkUsecase)
	f.asker = f.far
	f.ladders = map[string]uplinkLadder{"enp2s0": {Internet: "up"}}
	f.inetState("enp2s0").observe(true, defaultInternetLimits(), time.Now())
	f.k.DialFn = func(ctx context.Context, p *system.LinePath, ifName, network, addr string) (net.Conn, error) {
		if f.forward != nil && !strings.HasPrefix(addr, "api") {
			f.far.mu.Lock()
			f.far.dialled[ifName]++
			f.far.mu.Unlock()
			return f.forward(ctx, addr)
		}
		return f.far.dial(ctx, p, ifName, network, addr)
	}
	f.vpn(true)
	return f
}

func (f *setUpFixture) vpn(up bool) {
	at := time.Now()
	if !up {
		at = at.Add(-time.Hour)
	}
	_ = f.wg.Ensure(bg, system.WGLinkNameFor(0), system.WGApplyConfig{})
	f.wg.State(system.WGLinkNameFor(0)).Stat = &system.WGStatus{LastHandshake: at}
}

func TestCheckPublicIP_OnARouterThatIsSetUp(t *testing.T) {
	f := newSetUpFixture(t)
	var during string
	f.forward = func(ctx context.Context, _ string) (net.Conn, error) {
		during = lastRuleset(f.rules)
		return f.k.Arrive(ctx, "enp2s0", 443)
	}
	res, err := f.CheckPublicIP(bg, homevpn.PublicIPQuestion{Port: 443, Call: true})
	if err != nil || res.Result != homevpn.PublicIPReached || res.LineAddress != "192.168.1.34" {
		t.Fatalf("%+v, %v", res, err)
	}
	// The call goes through the VPN, the dish is never used in the clear
	if f.far.count(f.far.dialled, "") == 0 || f.far.count(f.far.dialled, "enp3s0") != 0 {
		t.Errorf("dialled %v", f.far.dialled)
	}
	if !strings.Contains(during, `iifname "enp2s0" tcp dport 443 accept`) {
		t.Errorf("the firewall drops the call:\n%s", during)
	}
	if after := lastRuleset(f.rules); strings.Contains(after, "dport 443") || strings.Contains(after, "dport 5350") {
		t.Error("the firewall stayed open")
	}
	if f.k.Busy() != 0 || len(f.k.Calls) != 0 {
		t.Errorf("a line with a role was changed: %v", f.k.Calls)
	}

	f.vpn(false)
	res, err = f.CheckPublicIP(bg, homevpn.PublicIPQuestion{Outside: dishPort, Port: 443, Call: true})
	if err != nil || res.Call != homevpn.CallNoOutsideLine || res.Called || f.far.count(f.far.dialled, "enp3s0") != 0 {
		t.Errorf("without the VPN: %+v, %v", res, err)
	}
}

// On a modem with NAT-PMP only, our own forward looks like somebody else's.
func TestCheckPublicIP_KnowsItsOwnForward(t *testing.T) {
	f := newSetUpFixture(t)
	f.modem.ProbeRes = okProbe()
	f.modem.GrantIP = netip.MustParseAddr(homePublic)
	if _, err := f.OpenModemPort(bg, 443); err != nil {
		t.Fatal(err)
	}
	f.modem.Set(func(m *system.FakePortMapper) { m.MapErr = system.ErrPortMapTaken })
	res, err := f.CheckPublicIP(bg, homevpn.PublicIPQuestion{Port: 443})
	if err != nil || res.Result != homevpn.PublicIPModemOpens || res.Modem.Port != homevpn.PortOurs {
		t.Errorf("%+v, %v", res, err)
	}
}

// The page asks for the line all the time, so that alone never asks anybody
// outside.
func TestHomeLine(t *testing.T) {
	f := newSetUpFixture(t)
	want := homevpn.LineStatus{InterfaceID: homePort, Label: "Home fiber", IfName: "enp2s0", Address: netip.MustParseAddr("192.168.1.34"),
		Gateway: netip.MustParseAddr("192.168.1.1"), Up: true, VPNUp: true}
	for range 3 {
		if st, err := f.HomeLine(bg); err != nil || st != want {
			t.Fatalf("%+v, %v", st, err)
		}
	}
	if n := f.asked(); n != 0 {
		t.Errorf("asked the internet %d times, and nobody needs the address", n)
	}

	want.Outside = netip.MustParseAddr(homePublic)
	if st, err := f.LookAtHomeLine(bg); err != nil || st != want {
		t.Errorf("a look: %+v, %v", st, err)
	}
	n := f.asked()
	if st, _ := f.HomeLine(bg); st != want || f.asked() != n {
		t.Errorf("after it: %+v, asked %d times more", st, f.asked()-n)
	}
	for _, c := range []struct {
		now     uplinkLadder
		unknown bool
	}{{uplinkLadder{}, true}, {uplinkLadder{Internet: "unknown"}, true}, {uplinkLadder{Internet: "unknown", Verdict: "no-carrier"}, false}, {uplinkLadder{Internet: "down", Verdict: "no-internet"}, false}} {
		had := f.ladders["enp2s0"]
		f.ladders["enp2s0"] = c.now
		if st, _ := f.HomeLine(bg); st.Up || st.Unknown != c.unknown {
			t.Errorf("%+v: up %v, unknown %v", c.now, st.Up, st.Unknown)
		}
		f.ladders["enp2s0"] = had
	}
	answered := f.inetStates["enp2s0"]
	f.inetStates["enp2s0"] = &internetState{}
	if st, _ := f.HomeLine(bg); st.Up || !st.Unknown {
		t.Errorf("nothing answered since the start: up %v, unknown %v", st.Up, st.Unknown)
	}
	f.inetStates["enp2s0"] = answered

	f.homeVPN.seenAt = time.Now().Add(-homeOutsideFor)
	if st, _ := f.HomeLine(bg); st.Outside.IsValid() {
		t.Errorf("%v is from long ago", st.Outside)
	}

	f.IfRepo = &stubIfRepo{rows: f.rows[1:]}
	for _, look := range []func(context.Context) (homevpn.LineStatus, error){f.HomeLine, f.LookAtHomeLine} {
		if st, err := look(bg); err != nil || st != (homevpn.LineStatus{}) {
			t.Errorf("without a home internet line: %+v, %v", st, err)
		}
	}
}

func (f *setUpFixture) asked() int { return f.far.count(f.far.dialled, "enp2s0") }

func (f *setUpFixture) look(t *testing.T) string {
	t.Helper()
	st, err := f.LookAtHomeLine(bg)
	if err != nil {
		t.Fatal(err)
	}
	if !st.Outside.IsValid() {
		return ""
	}
	return st.Outside.String()
}

// The provider may have changed the address since somebody learned it, and the
// codes would carry the old one.
func TestLookAtHomeLine_NeverAnOldAddress(t *testing.T) {
	f := newSetUpFixture(t)
	f.keepOutside("mac:enp2s0", netip.MustParseAddr(homePublic))
	f.far.public["enp2s0"] = "203.0.113.90"
	if got := f.look(t); got != "203.0.113.90" {
		t.Errorf("got %q", got)
	}
	f.far.public["enp2s0"] = ""
	if got := f.look(t); got != "" {
		t.Errorf("nobody answered, got %q", got)
	}

	f.ladders["enp2s0"] = uplinkLadder{Internet: "down"}
	n := f.asked()
	if got := f.look(t); got != "" || f.asked() != n {
		t.Errorf("the line is down: %q, asked %d times", got, f.asked()-n)
	}
	f.back.AddrList[0].CIDR = homePublic + "/24"
	if got := f.look(t); got != homePublic || f.asked() != n {
		t.Errorf("the router has it itself: %q, asked %d times", got, f.asked()-n)
	}
}

// People come in where the modem forwards the port, whatever the internet sees.
func TestLookAtHomeLine_TheModemKnowsBetter(t *testing.T) {
	f := newSetUpFixture(t).withModem(openModem())
	f.open(t, 443)
	f.far.public["enp2s0"] = "203.0.113.90"
	if got := f.look(t); got != homePublic || f.asked() != 0 {
		t.Errorf("right after opening the port: %q, asked the internet %d times", got, f.asked())
	}
	f.portMapPass(bg)
	f.modem.OutsideIP = netip.MustParseAddr("203.0.113.91") // redialled
	st := f.portMapStateFor("mac:enp2s0")
	st.saidAt = time.Now().Add(-homeJustSaid)
	if got := f.look(t); got != "203.0.113.91" {
		t.Errorf("the modem was not asked again: %q", got)
	}
	st.saidAt, f.homeVPN.seenAt = time.Now().Add(-homeOutsideFor), time.Time{}
	if st, _ := f.HomeLine(bg); st.Outside.IsValid() {
		t.Errorf("the modem said %v long ago", st.Outside)
	}
}

func TestHomeUplink_StaysTheFirst(t *testing.T) {
	ups := []Uplink{{Key: "b", Slot: domain.SlotDomestic2, UplinkIndex: 6}, {Key: "s", Slot: domain.SlotSecondary, UplinkIndex: 2},
		{Key: "a", Slot: domain.SlotDomestic, UplinkIndex: 1}}
	for range 2 {
		if up, ok := homeUplink(ups); !ok || up.Key != "a" {
			t.Errorf("home = %+v", up)
		}
		slices.Reverse(ups)
	}
	if _, ok := homeUplink(ups[1:2]); ok {
		t.Error("Starlink is no home internet line")
	}
}
