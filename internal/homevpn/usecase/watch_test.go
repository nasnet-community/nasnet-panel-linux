package usecase

import (
	"context"
	"errors"
	"net/netip"
	"slices"
	"testing"
	"time"

	"github.com/nasnet-community/nasnet-panel-linux/internal/homevpn/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/homevpn/homevpntest"
	nodeDomain "github.com/nasnet-community/nasnet-panel-linux/internal/node/domain"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/events"
)

const movedTo = "203.0.113.99"

func TestTheAddressChanges(t *testing.T) {
	for _, c := range []struct {
		name  string
		way   domain.Way
		own   string
		leads string // where the own name points afterwards
		to    string
		host  string
		says  bool // the page tells it
		codes bool
	}{
		{name: "an address in the codes", way: domain.WayPublicIP, to: movedTo, host: movedTo, says: true, codes: true},
		{name: "a name that follows", way: domain.WayPublicIP, own: ownName, leads: movedTo, to: movedTo, host: ownName},
		{name: "a name left behind", way: domain.WayPublicIP, own: ownName, leads: "203.0.113.57", to: movedTo, host: ownName, says: true},
		{name: "over a VPS", way: domain.WayVPS, to: movedTo, host: homevpntest.VPSAddr.String()},
		{name: "not a public one", way: domain.WayPublicIP, to: "100.64.0.9", host: "203.0.113.57"},
	} {
		w := newWorld(t)
		p := w.boot().start()
		w.resolve(ownName, c.leads)
		req := p.request(c.way)
		req.Host = c.own
		if _, err := p.SetUp(t.Context(), req); err != nil {
			t.Fatal(err)
		}
		p.wait()
		if err := w.Home.MoveTo(t.Context(), netipMust(c.to)); err != nil {
			t.Errorf("%s: %v", c.name, err)
		}
		v, err := p.View(t.Context())
		if err != nil || v.Host != c.host || (v.AddressChanged != nil) != c.says || (v.Health == domain.AddressChanged) != c.says || v.People[0].NeedsNewCode != c.codes {
			t.Errorf("%s: %+v %v", c.name, v, err)
		}
		if in := w.connection(t); in.Address != c.host {
			t.Errorf("%s: the links carry %s", c.name, in.Address)
		}
		if c.to == movedTo {
			part, _ := w.Xray.Source.XrayPart(routerID)
			if len(part.OwnAddrs) != 1 || part.OwnAddrs[0] != netipMust(movedTo) || !w.did("PushConfigViaAgent 1") && !w.did("UpdateInbound 1") {
				t.Errorf("%s: the rules of this router: %+v", c.name, part)
			}
		}
	}
}

// The notice goes once somebody pointed the name here.
func TestTheNameFollowsLater(t *testing.T) {
	w := newWorld(t)
	p := w.boot().start()
	w.resolve(ownName, "203.0.113.57")
	req := publicIP()
	req.Host = ownName
	if _, err := p.SetUp(t.Context(), req); err != nil {
		t.Fatal(err)
	}
	p.wait()
	_ = w.Home.MoveTo(t.Context(), netipMust(movedTo))
	if p.lookAtNotice(t.Context(), *p.now().Server); p.now().Server.Changed == nil {
		t.Fatal("it leads to the old address")
	}
	// The dialog's "Check again" sees it as well as the watch.
	for _, look := range []func(){
		func() { p.lookAtNotice(t.Context(), *p.now().Server) },
		func() { _, _, _ = p.SetHost(t.Context(), ownName) },
	} {
		was := *p.now().Server
		w.resolve(ownName, movedTo)
		if look(); p.now().Server.Changed != nil || len(p.now().NewCodes) != 0 {
			t.Errorf("still told: %+v", p.now())
		}
		p.mustSave(t.Context(), func(v *saved) { *v.Server = was })
	}
	// Without the name everybody has a code that leads nowhere.
	if _, _, err := p.SetHost(t.Context(), ""); err != nil || len(p.now().NewCodes) != 1 || p.now().Server.Changed == nil {
		t.Errorf("%v %+v", err, p.now())
	}
}

// Whoever tells of a new address does it again until it is saved.
func TestTheNewAddressIsTriedAgain(t *testing.T) {
	w := newWorld(t)
	p := w.boot()
	p.d.Bus = events.NewEventBus()
	told := p.d.Bus.Subscribe("page")
	p.start()
	if _, err := p.SetUp(t.Context(), publicIP()); err != nil {
		t.Fatal(err)
	}
	p.wait()
	w.fail("UpdateInbound", errors.New("the network is busy"))
	if err := w.Home.MoveTo(t.Context(), netipMust(movedTo)); err == nil || p.now().Server.Home == movedTo || len(p.now().NewCodes) != 0 {
		t.Errorf("%v, saved %+v", err, p.now())
	}
	if err := w.Home.MoveTo(t.Context(), netipMust(movedTo)); err != nil {
		t.Error(err)
	}
	if p.now().Server.Home != movedTo || len(p.now().NewCodes) != 1 {
		t.Errorf("%+v", p.now())
	}
	select {
	case e := <-told:
		if e.Type != eventAddressChanged {
			t.Errorf("%+v", e)
		}
	case <-time.After(5 * time.Second):
		t.Error("the open pages hear nothing of it")
	}
	if _, err := p.TurnOn(t.Context(), false); err != nil {
		t.Fatal(err)
	}
	if p.knownAddress().IsValid() {
		t.Error("nobody cares while it is off")
	}
}

func TestLookOutside(t *testing.T) {
	w := newWorld(t)
	w.Home.Outside = domain.OutsideUnknown
	w.Home.Line.VPNUp = false
	p := w.boot().start()
	if _, err := p.SetUp(t.Context(), publicIP()); err != nil {
		t.Fatal(err)
	}
	p.wait()
	calls := func() (n int) {
		for _, c := range w.List() {
			if len(c) > 15 && c[:15] == "CallFromOutside" {
				n++
			}
		}
		return n
	}
	look := func(vpn bool, answer domain.Outside, later time.Duration) (asked bool, outside domain.Outside) {
		w.mu.Lock()
		w.now = w.now.Add(later)
		w.mu.Unlock()
		w.Home.Outside = answer
		line := w.Home.Line
		line.VPNUp = vpn
		before := calls()
		p.lookOutside(t.Context(), *p.now().Server, line)
		return calls() > before, p.now().Server.Modem.Outside
	}
	for i, c := range []struct {
		vpn    bool
		answer domain.Outside
		later  time.Duration
		asked  bool
		want   domain.Outside
	}{
		{false, domain.OutsideReached, 0, false, domain.OutsideUnknown}, // the call needs the VPN
		{true, domain.OutsideUnknown, 0, true, domain.OutsideUnknown},
		{true, domain.OutsideNotReached, 0, true, domain.OutsideNotReached},
		{true, domain.OutsideReached, time.Minute, false, domain.OutsideNotReached},
		{true, domain.OutsideUnknown, lookBroken, true, domain.OutsideNotReached}, // no answer changes nothing
		{true, domain.OutsideReached, 0, true, domain.OutsideReached},
		{true, domain.OutsideNotReached, lookBroken, false, domain.OutsideReached},
		{true, domain.OutsideNotReached, lookWorking, true, domain.OutsideNotReached},
	} {
		if asked, got := look(c.vpn, c.answer, c.later); asked != c.asked || got != c.want {
			t.Errorf("%d: asked %v, %s", i, asked, got)
		}
	}
	if v, err := p.View(t.Context()); err != nil || v.Health != domain.VPNDown {
		t.Errorf("%s %v", v.Health, err)
	}
	w.Home.Line.VPNUp = true
	if v, err := p.View(t.Context()); err != nil || v.Health != domain.PortClosed {
		t.Errorf("%s %v", v.Health, err)
	}
}

func TestHealth(t *testing.T) {
	p := newWorld(t).boot()
	up := domain.LineStatus{Up: true, VPNUp: true}
	open := server{Way: domain.WayPublicIP, Modem: &modem{Outside: domain.OutsideReached}}
	shut := server{Way: domain.WayPublicIP, Modem: &modem{Outside: domain.OutsideNotReached}, Changed: &domain.AddressChange{}}
	moved := server{Way: domain.WayPublicIP, Modem: &modem{Outside: domain.OutsideUnknown}, Changed: &domain.AddressChange{}}
	far := server{Way: domain.WayVPS, VPS: &vps{}}
	for _, c := range []struct {
		sv     server
		line   domain.LineStatus
		tunnel bool
		on     time.Duration // since it was turned on
		want   domain.Health
	}{
		{open, up, false, time.Hour, domain.Working},
		{open, domain.LineStatus{Up: true}, false, time.Hour, domain.VPNDown},
		{open, domain.LineStatus{VPNUp: true}, false, time.Hour, domain.LineDown},
		{open, domain.LineStatus{VPNUp: true, Unknown: true}, false, time.Second, domain.Starting},
		{shut, up, false, time.Hour, domain.PortClosed},
		{moved, up, false, time.Hour, domain.AddressChanged},
		{far, up, true, time.Hour, domain.Working},
		{far, up, false, time.Hour, domain.VPSDown},
		{far, up, false, time.Second, domain.Starting},
	} {
		p.since = testNow.Add(-c.on)
		if got := p.health(c.sv, c.line, c.tunnel); got != c.want {
			t.Errorf("%+v %+v: %s, want %s", c.sv, c.line, got, c.want)
		}
	}
}

// A VPS that is gone can't say so: the last sign of it gets old.
func TestASilentVPS(t *testing.T) {
	w, p := setUp(t, domain.WayVPS)
	v, err := p.View(t.Context())
	if err != nil || v.VPS == nil || v.VPS.Tunnel != domain.TunnelConnected || v.VPS.Address != homevpntest.VPSAddr.String() || v.Modem != nil {
		t.Fatalf("%+v %v", v, err)
	}
	seen := testNow
	w.mu.Lock()
	for _, t := range w.tunnels {
		t.LastSeenAt = &seen
	}
	w.now = w.now.Add(5 * time.Minute)
	w.mu.Unlock()
	if v, err = p.View(context.Background()); err != nil || v.VPS.Tunnel != domain.TunnelDown || v.Health != domain.VPSDown {
		t.Errorf("%+v %s %v", v.VPS, v.Health, err)
	}
}

// A name that takes long to look up may not hold up the page or the row.
func TestASlowNameHoldsUpNobody(t *testing.T) {
	w := newWorld(t)
	p := w.boot().start()
	w.resolve(ownName, movedTo)
	req := publicIP()
	req.Host = ownName
	if _, err := p.SetUp(t.Context(), req); err != nil {
		t.Fatal(err)
	}
	p.wait()
	asked := 0
	w.mu.Lock()
	w.resolving = func(ctx context.Context) {
		asked++
		seen := make(chan struct{})
		go func() { defer close(seen); _, _ = p.View(ctx) }()
		select {
		case <-seen:
		case <-time.After(2 * time.Second):
			t.Error("the page waits for the name")
		}
	}
	w.mu.Unlock()
	if err := w.Home.MoveTo(t.Context(), netipMust(movedTo)); err != nil || p.now().Server.Home != movedTo || p.now().Server.Changed != nil {
		t.Errorf("%v %+v", err, p.now().Server)
	}
	if asked != 1 {
		t.Errorf("looked it up %d times", asked)
	}
}

// Nobody knew the address when it was set up. It counts as soon as somebody
// does, and is no news for anybody.
func TestTheAddressIsLearnedLater(t *testing.T) {
	for _, way := range bothWays {
		w := newWorld(t)
		w.Home.Line.Outside, w.Home.Modem.Outside, w.Home.PublicIP.OutsideAddress = netip.Addr{}, netip.Addr{}, ""
		p := w.boot().start()
		req := p.request(way)
		if way == domain.WayPublicIP {
			req.Host = ownName
		}
		if _, err := p.SetUp(t.Context(), req); err != nil {
			t.Fatal(err)
		}
		if run := p.wait(); run.Phase != domain.PhaseDone || p.now().Server.Home != "" {
			t.Fatalf("%s: %s %+v, home %q", way, run.Phase, run.Error, p.now().Server.Home)
		}
		p.looked()
		w.fail("PushConfigViaAgent", errors.New("Xray is starting"))
		if err := w.Home.MoveTo(t.Context(), homevpntest.OutsideAddr); err == nil || p.now().Server.Home != "" {
			t.Errorf("%s: %v, and yet it counts as known: %q", way, err, p.now().Server.Home)
		}
		before, audits := len(w.List()), len(w.audits)
		if err := w.Home.MoveTo(t.Context(), homevpntest.OutsideAddr); err != nil {
			t.Error(err)
		}
		part, _ := p.XrayPart(routerID)
		if !slices.Equal(part.OwnAddrs, []netip.Addr{homevpntest.OutsideAddr}) || !slices.Equal(w.pushesSince(before), []string{"1"}) {
			t.Errorf("%s: %+v, configs for %q", way, part, w.pushesSince(before))
		}
		if v, err := p.View(t.Context()); err != nil || v.AddressChanged != nil || v.People[0].NeedsNewCode || len(w.audits) != audits {
			t.Errorf("%s: %+v %v, %d audits", way, v, err, len(w.audits)-audits)
		}
	}
}

// The notice about a new address ends with the last person who has an old code.
func TestTheNoticeEnds(t *testing.T) {
	for name, gone := range map[string]func(w *world, p *panel, id uint) error{
		"removed here": func(_ *world, p *panel, id uint) error { return p.RemovePerson(t.Context(), id) },
		"removed under Subscriptions": func(w *world, p *panel, id uint) error {
			err := plug{w, w.epoch}.DeleteSubscription(t.Context(), id)
			p.lookAtNotice(t.Context(), *p.now().Server)
			return err
		},
	} {
		w, p := family(t, domain.WayPublicIP)
		if err := w.Home.MoveTo(t.Context(), netipMust(movedTo)); err != nil {
			t.Fatal(err)
		}
		if p.lookAtNotice(t.Context(), *p.now().Server); p.now().Server.Changed == nil || len(p.now().NewCodes) != 2 {
			t.Fatalf("%s: %+v", name, p.now())
		}
		for i, id := range p.now().NewCodes {
			if err := gone(w, p, id); err != nil {
				t.Fatal(err)
			}
			if over := p.now().Server.Changed == nil; over != (i == 1) {
				t.Errorf("%s: after %d of 2 the notice is over: %v", name, i+1, over)
			}
		}
		if err := w.Home.MoveTo(t.Context(), homevpntest.OutsideAddr); err != nil || p.now().Server.Changed != nil {
			t.Errorf("%s: nobody has an old code: %v %+v", name, err, p.now().Server.Changed)
		}
	}
}

// meanwhile does something while the connection changes.
type meanwhile struct {
	Nodes
	do func()
}

func (m meanwhile) UpdateInbound(ctx context.Context, in *nodeDomain.Inbound) error {
	err := m.Nodes.UpdateInbound(ctx, in)
	m.do()
	return err
}

// The watch may look at the notice right when the address changes: who needs a
// new code is written down last.
func TestTheNoticeOfAChangeUnderWay(t *testing.T) {
	w := newWorld(t)
	p := w.boot()
	looks := 0
	p.d.Nodes = meanwhile{p.d.Nodes, func() { looks++; p.lookAtNotice(t.Context(), *p.now().Server) }}
	p.start()
	if _, err := p.SetUp(t.Context(), publicIP()); err != nil {
		t.Fatal(err)
	}
	p.wait()
	p.looked()
	if err := w.Home.MoveTo(t.Context(), netipMust(movedTo)); err != nil || looks == 0 {
		t.Fatalf("%v, %d looks", err, looks)
	}
	if v := p.now(); v.Server.Changed == nil || len(v.NewCodes) != 1 {
		t.Errorf("nobody hears of the new address: %+v, new codes for %v", v.Server.Changed, v.NewCodes)
	}
}

// Looking up a name takes a while. By then the address may be another one again.
func TestTheNoticeAfterASlowLookUp(t *testing.T) {
	const next = "203.0.113.100"
	w := newWorld(t)
	p := w.boot().start()
	w.resolve(ownName, homevpntest.OutsideAddr.String())
	req := publicIP()
	req.Host = ownName
	if _, err := p.SetUp(t.Context(), req); err != nil {
		t.Fatal(err)
	}
	p.wait()
	p.looked()
	if err := w.Home.MoveTo(t.Context(), netipMust(movedTo)); err != nil {
		t.Fatal(err)
	}
	w.resolve(ownName, movedTo)
	w.mu.Lock()
	w.resolving = func(context.Context) {
		w.mu.Lock()
		w.resolving = nil // the change asks for the name too
		w.mu.Unlock()
		if err := w.Home.MoveTo(t.Context(), netipMust(next)); err != nil {
			t.Error(err)
		}
	}
	w.mu.Unlock()
	p.lookAtNotice(t.Context(), *p.now().Server)
	if c := p.now().Server.Changed; c == nil || c.To != next {
		t.Errorf("the name leads to the address before: %+v", c)
	}
}

// A line that is down for a night fails the same way every minute.
func TestTheLogSaysItOnce(t *testing.T) {
	w, p := setUp(t, domain.WayPublicIP)
	before := logs.count("nobody at ")
	settle := func(why string) {
		if why != "" {
			w.Parts.Fail("OpenModemPort", errors.New(why))
		}
		p.settle(t.Context())
	}
	for _, c := range []struct {
		why  string
		said int // so far
	}{
		{"nobody at 192.0.2.77:50001", 1},
		{"nobody at 192.0.2.77:50002", 1}, // the same, from another port
		{"nobody at 192.0.2.77:50003", 1},
		{"nobody at all", 2},
		{"", 2},
		{"nobody at all", 3},
	} {
		settle(c.why)
		if n := logs.count("nobody at ") - before; n != c.said {
			t.Errorf("%q: %d lines, want %d", c.why, n, c.said)
		}
		p.mu.Lock()
		if p.half != (c.why != "") {
			t.Errorf("%q: tries again: %v", c.why, p.half)
		}
		p.mu.Unlock()
	}
}

// After a power cut the line has no address yet when the panel starts, and the
// modem lost the port.
func TestTheModemIsAskedUntilItAnswers(t *testing.T) {
	w, p := setUp(t, domain.WayPublicIP)
	p.stop()
	w.Home.Line.Up = false
	for range 3 {
		w.Parts.Fail("OpenModemPort", errors.New("no address on enp1s0"))
	}
	before := len(w.List())
	p = w.boot()
	p.waits.look = time.Millisecond
	p.start()
	asked := func() (n int) {
		for _, c := range w.List()[before:] {
			if c == "OpenModemPort 443" {
				n++
			}
		}
		return n
	}
	p.until("the port is open", func() bool { p.mu.Lock(); defer p.mu.Unlock(); return asked() == 4 && !p.half })
	time.Sleep(10 * time.Millisecond)
	if n := asked(); n != 4 {
		t.Errorf("asked %d times", n)
	}
	// Turning it on meanwhile works too, the port follows.
	if _, err := p.TurnOn(t.Context(), false); err != nil {
		t.Fatal(err)
	}
	w.Home.SetLine(homevpntest.New().Home.Line)
	w.Parts.Fail("OpenModemPort", errors.New("no address on enp1s0"))
	if v, err := p.TurnOn(t.Context(), true); err != nil || v.State != domain.On {
		t.Errorf("%s %v", v.State, err)
	}
	p.until("the port follows", func() bool { return asked() == 6 })
}

// A modem that was silent at the start gets the port later. Then nobody has to
// open it by hand any more, and the page should know.
func TestAModemThatAnswersLater(t *testing.T) {
	w := newWorld(t)
	w.Home.Modem = domain.OnModem{OpenedBy: domain.OpenedByHand, Reason: domain.ForwardNoAnswer}
	w.Home.Outside = domain.OutsideNotReached
	p := w.boot()
	p.waits.look = time.Millisecond
	p.start()
	if _, err := p.SetUp(t.Context(), publicIP()); err != nil {
		t.Fatal(err)
	}
	p.wait()
	by := func() domain.OpenedBy { return p.now().Server.Modem.OpenedBy }
	if by() != domain.OpenedByHand {
		t.Fatal(by())
	}
	w.Home.SetModem(homevpntest.New().Home.Modem)
	time.Sleep(10 * time.Millisecond)
	if by() != domain.OpenedByHand {
		t.Error("the modem gets no rest")
	}
	w.later(lookBroken)
	p.until("the page knows", func() bool { return by() == domain.OpenedByPanel })
}
