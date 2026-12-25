package usecase

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/nasnet-community/nasnet-panel-linux/internal/homevpn/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/homevpn/homevpntest"
	nodeDomain "github.com/nasnet-community/nasnet-panel-linux/internal/node/domain"
	nodeUC "github.com/nasnet-community/nasnet-panel-linux/internal/node/usecase"
	subDomain "github.com/nasnet-community/nasnet-panel-linux/internal/subscription/domain"
	pb "github.com/nasnet-community/nasnet-panel-linux/pkg/agent/pb"
)

func otherWay(way domain.Way) domain.Way {
	if way == domain.WayVPS {
		return domain.WayPublicIP
	}
	return domain.WayVPS
}

// family is a VPN server with two people.
func family(t *testing.T, way domain.Way) (*world, *panel) {
	t.Helper()
	w, p := setUp(t, way)
	if _, err := p.AddPerson(t.Context(), domain.PersonRequest{Name: "Reza"}); err != nil {
		t.Fatal(err)
	}
	return w, p
}

func (w *world) keys() map[uint]string {
	w.mu.Lock()
	defer w.mu.Unlock()
	out := map[uint]string{}
	for _, a := range w.accounts {
		out[*a.SubscriptionID] = a.UUID
	}
	return out
}

func (w *world) did(what string) bool {
	return slices.ContainsFunc(append(w.List(), w.history()...), func(c string) bool { return strings.HasPrefix(c, what) })
}

func TestChangeTheWay(t *testing.T) {
	for _, from := range bothWays {
		w, p := family(t, from)
		keys, to := w.keys(), otherWay(from)
		if _, err := p.SetUp(t.Context(), p.request(to)); err != nil {
			t.Fatal(err)
		}
		if run := p.wait(); run.Phase != domain.PhaseDone {
			t.Fatalf("from %s: %s %+v", from, run.Phase, run.Error)
		}
		p.swept()
		w.sound(to, "Sara", "Reza")
		w.quiet()
		p.until("this router's config is without the old one", func() bool {
			w.mu.Lock()
			defer w.mu.Unlock()
			return from != domain.WayVPS || w.stillHas != nil && len(w.stillHas.TunnelTags) == 0
		})
		if len(p.now().NewCodes) != 2 {
			t.Errorf("from %s: new codes for %v", from, p.now().NewCodes)
		}
		for id, key := range w.keys() {
			if keys[id] != key {
				t.Errorf("from %s: person %d has another key", from, id)
			}
		}
		if gone := map[domain.Way]string{domain.WayPublicIP: "CloseModemPort", domain.WayVPS: "RemoveFromVPS"}[from]; !w.did(gone) {
			t.Errorf("from %s: no %s", from, gone)
		}
	}
}

// People stay on the old way in while the new one doesn't work.
func TestAChangeOfTheWayThatFails(t *testing.T) {
	for _, from := range bothWays {
		for _, call := range []string{"AddInbound", "MigrateInbound", "TryLink"} {
			w, p := family(t, from)
			w.fail(call, errors.New("boom"))
			if _, err := p.SetUp(t.Context(), p.request(otherWay(from))); err != nil {
				t.Fatal(err)
			}
			run := p.wait()
			if run.Phase != domain.PhaseFailed {
				t.Fatalf("from %s, %s: %s", from, call, run.Phase)
			}
			p.getIn("Sara", "Reza")
			if v, err := p.View(t.Context()); err != nil || v.State != domain.On || v.Way != from || v.People[0].NeedsNewCode {
				t.Errorf("from %s, %s: %+v %v", from, call, v, err)
			}
			if _, err := p.Retry(t.Context(), "", domain.Login{}); err != nil {
				t.Fatal(err)
			}
			if run := p.wait(); run.Phase != domain.PhaseDone {
				t.Fatalf("from %s, %s: %s %+v", from, call, run.Phase, run.Error)
			}
			p.swept()
			w.sound(otherWay(from), "Sara", "Reza")
		}
	}
}

// ready goes on after a restart that may need the login again.
func (p *panel) ready(t *testing.T) domain.Run {
	t.Helper()
	run := p.wait()
	if run.Phase == domain.PhaseNeedsLogin {
		if _, err := p.Retry(t.Context(), "root", domain.Login{Password: password}); err != nil {
			t.Fatal(err)
		}
		run = p.wait()
	}
	return run
}

func TestPowerCutInAChangeOfTheWay(t *testing.T) {
	for _, from := range bothWays {
		for _, breaks := range []bool{false, true} {
			for _, after := range []bool{false, true} {
				for at := 1; ; at++ {
					w, p := family(t, from)
					p.until("the start is over", func() bool { p.mu.Lock(); defer p.mu.Unlock(); return p.turn == nil })
					if breaks {
						w.fail("TryLink", errors.New("boom")) // the cut may hit the way back too
					}
					w.mu.Lock()
					w.cutAt, w.cutAfter = w.ops+at, after
					w.mu.Unlock()
					req := p.request(otherWay(from))
					if !w.cutDuring(p, func() { _, _ = p.SetUp(context.Background(), req) }) {
						break
					}
					p.stop()
					w.cutAt = 0
					p = w.boot().start()
					run := p.ready(t)
					if run.Phase == domain.PhaseFailed || (at == 1 && !after) {
						p.getIn("Sara", "Reza")
						if at == 1 && !after {
							continue
						}
						if _, err := p.Retry(t.Context(), "root", domain.Login{Password: password}); err != nil {
							t.Fatal(err)
						}
						run = p.wait()
					}
					if run.Phase != domain.PhaseDone {
						t.Fatalf("from %s, broken %v, cut at %d (after %v): %s %+v", from, breaks, at, after, run.Phase, run.Error)
					}
					p.swept()
					w.sound(otherWay(from), "Sara", "Reza")
					w.quiet()
					if t.Failed() {
						t.Fatalf("from %s, broken %v, cut at %d (after %v)", from, breaks, at, after)
					}
					p.stop()
				}
			}
		}
	}
}

// The power goes while a failed first try is taken back.
func TestPowerCutWhileTakingBack(t *testing.T) {
	for _, way := range bothWays {
		for _, after := range []bool{false, true} {
			for at := 1; ; at++ {
				w := newWorld(t)
				p := w.boot().start()
				w.fail("TryLink", errors.New("boom"))
				w.cutAt, w.cutAfter = at, after
				req := p.request(way)
				if !w.cutDuring(p, func() { _, _ = p.SetUp(context.Background(), req) }) {
					break
				}
				p.stop()
				w.cutAt = 0
				p = w.boot().start()
				run := p.ready(t)
				if run.Phase == domain.PhaseIdle {
					continue
				}
				if run.Phase == domain.PhaseFailed {
					if len(w.people) != 0 {
						t.Errorf("%d people are left", len(w.people))
					}
					if _, err := p.Retry(t.Context(), "", domain.Login{}); err != nil {
						t.Fatal(err)
					}
					run = p.wait()
				}
				if run.Phase != domain.PhaseDone {
					t.Fatalf("%s, cut at %d (after %v): %s %+v", way, at, after, run.Phase, run.Error)
				}
				w.sound(way, "Sara")
				if t.Failed() {
					t.Fatalf("%s, cut at %d (after %v)", way, at, after)
				}
				p.stop()
			}
		}
	}
}

func TestAnotherPort(t *testing.T) {
	w, p := setUp(t, domain.WayPublicIP)
	req := publicIP()
	req.Port = 8443
	if _, err := p.SetUp(t.Context(), req); err != nil {
		t.Fatal(err)
	}
	if run := p.wait(); run.Phase != domain.PhaseDone || run.Result.Port != 8443 {
		t.Fatalf("%s %+v", run.Phase, run.Error)
	}
	w.sound(domain.WayPublicIP, "Sara")
	if len(p.now().NewCodes) != 1 {
		t.Error("old codes carry the old port")
	}
}

func TestOffAndOn(t *testing.T) {
	for _, way := range bothWays {
		w, p := family(t, way)
		for range 2 {
			v, err := p.TurnOn(t.Context(), false)
			if err != nil || v.State != domain.SwitchedOff || v.Health != "" || len(v.People) != 2 || !p.closed() {
				t.Fatalf("%s: off: %+v %v", way, v, err)
			}
		}
		if way == domain.WayPublicIP && !w.did("CloseModemPort") {
			t.Error("the modem still has the port open")
		}
		if _, err := p.AddPerson(t.Context(), domain.PersonRequest{Name: "Mina"}); !errors.Is(err, domain.ErrNotSetUp) {
			t.Errorf("%s: a new person while it is off: %v", way, err)
		}
		if _, known := w.Xray.Source.XrayPart(routerID); known {
			t.Errorf("%s: this router still has the rules", way)
		}
		w.Home.Line = domain.LineStatus{}
		var no *Refused
		if _, err := p.TurnOn(t.Context(), true); !errors.As(err, &no) || no.Verdicts[0].Message != domain.SayNoLine {
			t.Errorf("%s: on without a line: %v", way, err)
		}
		w.Home.Line = homevpntest.New().Home.Line

		w.fail("ToggleInboundDisabled", errors.New("boom"))
		if _, err := p.TurnOn(t.Context(), true); domain.ProblemOf(err).Code != domain.CodeStartFailed || !p.closed() || !p.now().Server.Off {
			t.Errorf("%s: half on: %v", way, err)
		}
		if v, err := p.TurnOn(t.Context(), true); err != nil || v.State != domain.On {
			t.Fatalf("%s: on: %+v %v", way, v, err)
		}
		w.sound(way, "Sara", "Reza")
		if len(p.now().NewCodes) != 0 {
			t.Errorf("%s: the codes still work", way)
		}
	}
	p := newWorld(t).boot().start()
	if _, err := p.TurnOn(t.Context(), true); !errors.Is(err, domain.ErrNotSetUp) {
		t.Errorf("nothing to turn on: %v", err)
	}
}

// The port may have a new owner by the time it is turned on again.
func TestThePortIsTakenMeanwhile(t *testing.T) {
	w, p := setUp(t, domain.WayPublicIP)
	if _, err := p.TurnOn(t.Context(), false); err != nil {
		t.Fatal(err)
	}
	w.holders[443] = "nginx"
	w.fail("ToggleInboundDisabled", errors.New("address already in use"))
	_, err := p.TurnOn(t.Context(), true)
	if got := domain.ProblemOf(err); got.Code != domain.CodePortTaken || got.Params["holder"] != "nginx" || got.Params["port"] != 443 {
		t.Errorf("%v %+v", err, got)
	}
}

func TestPowerCutInASwitch(t *testing.T) {
	for _, way := range bothWays {
		for _, on := range []bool{false, true} {
			for _, after := range []bool{false, true} {
				for at := 1; ; at++ {
					w, p := setUp(t, way)
					if on {
						if _, err := p.TurnOn(t.Context(), false); err != nil {
							t.Fatal(err)
						}
					}
					p.until("the start is over", func() bool { p.mu.Lock(); defer p.mu.Unlock(); return p.turn == nil })
					w.mu.Lock()
					w.cutAt, w.cutAfter = w.ops+at, after
					w.mu.Unlock()
					if !w.cutDuring(p, func() { _, _ = p.TurnOn(context.Background(), on) }) {
						break
					}
					p.stop()
					w.cutAt = 0
					p = w.boot().start()
					p.until("it is what the row says", func() bool {
						if p.now().Server.Off {
							return p.closed()
						}
						in, err := p.inboundOf(context.Background(), *p.now().Server)
						return err == nil && !in.IsDisabled && (way != domain.WayVPS || p.now().Server.TunnelID != 0)
					})
					p.stop()
				}
			}
		}
	}
}

func TestRemove(t *testing.T) {
	for _, c := range []struct {
		name    string
		way     domain.Way
		vps     domain.OnVPS
		silent  bool
		want    domain.VPSAfter
		command bool
		stays   bool // our part on the VPS
	}{
		{name: "public address", way: domain.WayPublicIP, vps: domain.VPSClean},
		{name: "clean the VPS", way: domain.WayVPS, vps: domain.VPSClean, want: domain.VPSCleaned},
		{name: "leave the VPS", way: domain.WayVPS, vps: domain.VPSKeep, want: domain.VPSLeft, command: true, stays: true},
		{name: "a silent VPS", way: domain.WayVPS, vps: domain.VPSClean, silent: true, want: domain.VPSSilent, command: true, stays: true},
	} {
		w, p := family(t, c.way)
		// Somebody from Advanced is on it too, and stays a person there.
		w.mu.Lock()
		w.people[900] = &subDomain.Subscription{ID: 900, Label: "Office", Status: subDomain.SubscriptionStatusActive}
		w.join(900, p.now().Server.InboundID)
		w.mu.Unlock()
		if c.silent {
			w.fail("RemoveFromVPS", domain.Fail(domain.CodeVPSUnreachable, nil, nil))
		}
		got, err := p.Remove(t.Context(), c.vps)
		if err != nil || got.VPS != c.want || (got.Command != "") != c.command {
			t.Errorf("%s: %+v %v", c.name, got, err)
		}
		if c.vps == domain.VPSKeep && w.did("RemoveFromVPS") {
			t.Errorf("%s: it was touched", c.name)
		}
		if (len(w.installed) > 0) != c.stays {
			t.Errorf("%s: on the VPS: %v", c.name, w.installed)
		}
		if len(w.nodes) != 1 || len(w.inbounds) != 0 || len(w.tunnels) != 0 || len(w.accounts) != 0 || len(w.people) != 1 || w.people[900] == nil {
			t.Errorf("%s: left: %d servers, %d connections, %d tunnels, %d accounts, %d people", c.name, len(w.nodes), len(w.inbounds), len(w.tunnels), len(w.accounts), len(w.people))
		}
		if c.way == domain.WayPublicIP && !w.did("CloseModemPort") {
			t.Errorf("%s: the modem still has the port open", c.name)
		}
		if w.stillHas != nil {
			t.Errorf("%s: this router's config still has %+v", c.name, *w.stillHas)
		}
		if v, err := p.View(t.Context()); err != nil || (v.LeftOnVPS != nil) != c.silent || c.silent && *v.LeftOnVPS != (domain.LeftOnVPS{Address: homevpntest.VPSAddr.String(), Command: got.Command}) {
			t.Errorf("%s: the page says %+v %v", c.name, v.LeftOnVPS, err)
		}
		if err := p.ForgetLeft(t.Context()); err != nil {
			t.Fatal(err)
		}
		if w.saved() != "{}" {
			t.Errorf("%s: left in the row: %s", c.name, w.saved())
		}
		if v, err := p.View(t.Context()); err != nil || v.State != domain.NotSetUp || !v.CanSetUp {
			t.Errorf("%s: %+v %v", c.name, v, err)
		}
		if _, err := p.Remove(t.Context(), c.vps); !errors.Is(err, domain.ErrNotSetUp) {
			t.Errorf("%s: twice: %v", c.name, err)
		}
	}
}

func TestRemoveAfterAFailure(t *testing.T) {
	w := newWorld(t)
	p := w.boot().start()
	w.fail("TryLink", errors.New("boom"))
	if _, err := p.SetUp(t.Context(), p.overVPS()); err != nil {
		t.Fatal(err)
	}
	p.wait()
	if got, err := p.Remove(t.Context(), domain.VPSClean); err != nil || got.VPS != domain.VPSCleaned {
		t.Errorf("%+v %v", got, err)
	}
	w.sound("")
	if _, held := p.logins.at(homevpntest.VPSAddr.String()); held {
		t.Error("the login is still in memory")
	}
	if run, err := p.Run(t.Context()); err != nil || run.Phase != domain.PhaseIdle {
		t.Errorf("%+v %v", run, err)
	}
}

func TestPowerCutInARemove(t *testing.T) {
	for _, way := range bothWays {
		for _, after := range []bool{false, true} {
			for at := 1; ; at++ {
				w, p := family(t, way)
				p.until("the start is over", func() bool { p.mu.Lock(); defer p.mu.Unlock(); return p.turn == nil })
				w.mu.Lock()
				w.cutAt, w.cutAfter = w.ops+at, after
				w.mu.Unlock()
				if !w.cutDuring(p, func() { _, _ = p.Remove(context.Background(), domain.VPSClean) }) {
					break
				}
				p.stop()
				w.cutAt = 0
				p = w.boot().start()
				if _, err := p.Remove(t.Context(), domain.VPSClean); err != nil && !errors.Is(err, domain.ErrNotSetUp) {
					t.Fatalf("%s, cut at %d (after %v): %v", way, at, after, err)
				}
				w.sound("")
				if t.Failed() {
					t.Fatalf("%s, cut at %d (after %v)", way, at, after)
				}
				p.stop()
			}
		}
	}
}

type deleted struct {
	nodeUC.NodeUsecase
	what []uint
}

func (d *deleted) DeleteNode(_ context.Context, id uint, _ bool) error {
	d.what = append(d.what, id)
	return nil
}
func (d *deleted) Nuke(_ context.Context, id uint, _ nodeUC.NukeOptions, _ nodeUC.NukeEmitter) (*pb.NukeReport, error) {
	d.what = append(d.what, id)
	return nil, nil
}
func (d *deleted) DeleteInbound(_ context.Context, id uint) error {
	d.what = append(d.what, id)
	return nil
}
func (d *deleted) UpdateReverseTunnel(_ context.Context, id uint, _ *nodeDomain.ReverseTunnel) (*nodeUC.ReverseTunnelView, error) {
	d.what = append(d.what, id)
	return nil, nil
}
func (d *deleted) DeleteReverseTunnel(_ context.Context, id uint) error {
	d.what = append(d.what, id)
	return nil
}

func TestAdvancedCantDeleteItsParts(t *testing.T) {
	_, p := setUp(t, domain.WayVPS)
	sv := p.now().Server
	real := &deleted{}
	k := Kept(real, p.Service)
	_, wiped := k.Nuke(t.Context(), sv.NodeID, nodeUC.NukeOptions{}, nil)
	for what, err := range map[string]error{
		"wiping the VPS": wiped,
		"the VPS":        k.DeleteNode(t.Context(), sv.NodeID, true), "the connection": k.DeleteInbound(t.Context(), sv.InboundID),
		"the tunnel": k.DeleteReverseTunnel(t.Context(), sv.TunnelID),
	} {
		if !errors.Is(err, ErrKept) {
			t.Errorf("%s: %v", what, err)
		}
	}
	_, wiped = k.Nuke(t.Context(), 904, nodeUC.NukeOptions{}, nil)
	if err := errors.Join(wiped, k.DeleteNode(t.Context(), 901, false), k.DeleteInbound(t.Context(), 902), k.DeleteReverseTunnel(t.Context(), 903)); err != nil || !slices.Equal(real.what, []uint{904, 901, 902, 903}) {
		t.Errorf("other things: %v %v", real.what, err)
	}
	if Kept(real, nil) != nodeUC.NodeUsecase(real) {
		t.Error("a panel without a VPN server has nothing to keep")
	}
}

func TestAdvancedCantTakePeopleOffTheTunnel(t *testing.T) {
	_, p := setUp(t, domain.WayVPS)
	sv, real := p.now().Server, &deleted{}
	k := Kept(real, p.Service)
	other := sv.InboundID + 100
	for what, in := range map[string]nodeDomain.ReverseTunnel{
		"no inbound tags": {PortalInboundID: &sv.InboundID},
		"another inbound": {PortalInboundID: &other, InboundTags: []string{sv.Tag}},
		"no inbound":      {InboundTags: []string{sv.Tag}},
	} {
		if _, err := k.UpdateReverseTunnel(t.Context(), sv.TunnelID, &in); !errors.Is(err, ErrTunnelKept) {
			t.Errorf("%s: %v", what, err)
		}
	}
	renamed := nodeDomain.ReverseTunnel{Name: "Home", PortalInboundID: &sv.InboundID, InboundTags: []string{"more", sv.Tag}}
	_, err := k.UpdateReverseTunnel(t.Context(), sv.TunnelID, &renamed)
	_, err2 := k.UpdateReverseTunnel(t.Context(), 903, &nodeDomain.ReverseTunnel{})
	if err != nil || err2 != nil || !slices.Equal(real.what, []uint{sv.TunnelID, 903}) {
		t.Errorf("%v %v %v", err, err2, real.what)
	}
}

// pushesSince is which nodes got a config after the first n calls.
func (w *world) pushesSince(n int) (to []string) {
	for _, c := range w.List()[n:] {
		if id, ok := strings.CutPrefix(c, "PushConfigViaAgent "); ok {
			to = append(to, id)
		}
	}
	return to
}

// The world looks at every config the VPS gets: with people on it and no tunnel
// they would leave from there. So the connection and the tunnel come and go in
// one, and the VPS hears it first.
func TestTheVPSGetsBothInOneConfig(t *testing.T) {
	w, p := family(t, domain.WayVPS)
	want := []string{fmt.Sprint(p.now().Server.NodeID), fmt.Sprint(routerID)}
	for _, on := range []bool{false, true} {
		before := len(w.List())
		if _, err := p.TurnOn(t.Context(), on); err != nil {
			t.Fatal(err)
		}
		if got := w.pushesSince(before); !slices.Equal(got, want) {
			t.Errorf("on %v: configs for %q, want %q", on, got, want)
		}
	}
	w.sound(domain.WayVPS, "Sara", "Reza")

	// Setting it up again turns it on too.
	if _, err := p.TurnOn(t.Context(), false); err != nil {
		t.Fatal(err)
	}
	req := p.overVPS()
	req.Port = 8443
	if _, err := p.SetUp(t.Context(), req); err != nil {
		t.Fatal(err)
	}
	if run := p.wait(); run.Phase != domain.PhaseDone {
		t.Fatalf("%s %+v", run.Phase, run.Error)
	}
	w.sound(domain.WayVPS, "Sara", "Reza")
	if part, _ := p.XrayPart(p.now().Server.NodeID); !slices.Equal(part.TunnelTags, []string{p.now().Server.PortalTag}) {
		t.Errorf("%+v", part)
	}
}

// Whatever fails in between, nobody is let out at the VPS and the next try works.
func TestTurningOnOverAVPSFails(t *testing.T) {
	boom := errors.New("boom")
	for _, call := range []string{"LookAtHomeLine", "ToggleInboundDisabled", "CreateReverseTunnel", "PushConfigViaAgent"} {
		w, p := family(t, domain.WayVPS)
		if _, err := p.TurnOn(t.Context(), false); err != nil {
			t.Fatal(err)
		}
		w.fail(call, boom)
		if _, err := p.TurnOn(t.Context(), true); err == nil || !p.closed() || !p.now().Server.Off {
			t.Errorf("%s: %v, closed %v", call, err, p.closed())
		}
		if _, err := p.TurnOn(t.Context(), true); err != nil {
			t.Fatalf("%s: once more: %v", call, err)
		}
		w.sound(domain.WayVPS, "Sara", "Reza")
	}
}

// A VPS that is silent doesn't keep the server on: this router's end is closed.
func TestTurningOffWithASilentVPS(t *testing.T) {
	w, p := setUp(t, domain.WayVPS)
	w.fail("PushConfigViaAgent", errors.New("no answer"))
	before := len(w.List())
	if v, err := p.TurnOn(t.Context(), false); err != nil || v.State != domain.SwitchedOff || len(w.pushesSince(before)) != 2 {
		t.Errorf("%s %v, configs for %q", v.State, err, w.pushesSince(before))
	}
	for range 2 {
		w.fail("PushConfigViaAgent", errors.New("no answer"))
	}
	if _, err := p.TurnOn(t.Context(), false); err == nil {
		t.Error("both ends are open, and nobody hears of it")
	}
	p.until("it is tried again", func() bool { p.mu.Lock(); defer p.mu.Unlock(); return p.half })
}

func TestTurningOffThatStopsHalfway(t *testing.T) {
	for _, way := range bothWays {
		w := newWorld(t)
		p := w.boot()
		p.waits.look = 2 * time.Millisecond
		p.start()
		if _, err := p.SetUp(t.Context(), p.request(way)); err != nil {
			t.Fatal(err)
		}
		p.wait()
		w.failAlways("ToggleInboundDisabled", errors.New("database is locked"))
		if _, err := p.TurnOn(t.Context(), false); err == nil || p.closed() {
			t.Fatalf("%s: %v", way, err)
		}
		w.failAlways("ToggleInboundDisabled", nil)
		p.until("the connection is closed", p.closed)
	}
}
