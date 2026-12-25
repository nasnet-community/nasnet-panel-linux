package usecase

import (
	"context"
	"errors"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/nasnet-community/nasnet-panel-linux/internal/homevpn/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/homevpn/homevpntest"
	networkDomain "github.com/nasnet-community/nasnet-panel-linux/internal/network/domain"
)

// begin asks again while the panel looks after itself, as the network setup does.
func (p *panel) begin(ctx context.Context, runID string) (err error) {
	for range 500 {
		if err = p.Begin(ctx, runID); !errors.Is(err, domain.ErrBusy) {
			return err
		}
		time.Sleep(time.Millisecond)
	}
	return err
}

func TestHeldUntilTheHomeNetworkIsKept(t *testing.T) {
	for _, way := range bothWays {
		w := newWorld(t)
		p := w.boot().start()
		req := p.request(way)
		if err := p.Hold(t.Context(), "s1", &req); err != nil {
			t.Fatal(err)
		}
		held, err := p.Run(t.Context())
		if err != nil || held.Phase != domain.PhaseHeld || held.Way != way || held.Attempt != 0 || len(held.Steps) == 0 {
			t.Errorf("%s: %+v %v", way, held, err)
		}
		if _, err := p.StartCheck(t.Context(), domain.CheckRequest{Kind: way}, networkDomain.Caller{}); !errors.Is(err, domain.ErrBusy) {
			t.Errorf("%s: a check may take the login away: %v", way, err)
		}
		_, err1 := p.SetUp(t.Context(), publicIP())
		_, err2 := p.Retry(t.Context(), "", domain.Login{})
		if !errors.Is(err1, domain.ErrBusy) || !errors.Is(err2, domain.ErrBusy) {
			t.Errorf("%s: another set-up gets in between: %v, %v", way, err1, err2)
		}
		if err := p.Begin(t.Context(), "another"); err != nil || p.now().Held == nil {
			t.Errorf("%s: another setup began it: %v", way, err)
		}
		if calls := slices.Compact(w.history()); !slices.Equal(calls, []string{"save"}) {
			t.Errorf("%s: something was done already: %q", way, calls)
		}
		if err := p.begin(t.Context(), "s1"); err != nil {
			t.Fatal(err)
		}
		if run := p.wait(); run.Phase != domain.PhaseDone || run.ID != held.ID {
			t.Errorf("%s: run %s is %s, held was %s", way, run.ID, run.Phase, held.ID)
		}
		if err := p.Begin(t.Context(), "s1"); err != nil || p.now().Job.Attempt != 1 {
			t.Errorf("%s: told twice: %v", way, err)
		}
		w.sound(way, "Sara")
		w.quiet()
	}
}

func TestTwoBeginsMakeOneJob(t *testing.T) {
	w := newWorld(t)
	p := w.boot().start()
	req := publicIP()
	if err := p.Hold(t.Context(), "s1", &req); err != nil {
		t.Fatal(err)
	}
	var all sync.WaitGroup
	for range 8 {
		all.Go(func() {
			if err := p.Begin(t.Context(), "s1"); err != nil && !errors.Is(err, domain.ErrBusy) {
				t.Error(err)
			}
		})
	}
	all.Wait()
	if run := p.wait(); run.Phase != domain.PhaseDone || run.Attempt != 1 {
		t.Errorf("%+v", run)
	}
	w.sound(domain.WayPublicIP, "Sara")
	n := 0
	for _, a := range w.audits {
		if a.Action == string(auditSetUp) {
			n++
		}
	}
	if n != 1 {
		t.Errorf("%d set-ups in the audit log", n)
	}
}

func TestDropLeavesNoTrace(t *testing.T) {
	w := newWorld(t)
	p := w.boot().start()
	req := p.overVPS()
	if err := p.Hold(t.Context(), "s1", &req); err != nil {
		t.Fatal(err)
	}
	p.Drop("another")
	if p.NeedsLogin(*req.VPS) || p.now().Held == nil {
		t.Error("another setup dropped it")
	}
	p.Drop("s1")
	if w.saved() != "{}" {
		t.Errorf("left in the row: %s", w.saved())
	}
	if !p.NeedsLogin(*req.VPS) {
		t.Error("the login is still in memory")
	}
	if err := p.Begin(t.Context(), "s1"); err != nil {
		t.Error(err)
	}
	if calls := slices.Compact(w.history()); !slices.Equal(calls, []string{"save"}) || len(w.audits) != 0 {
		t.Errorf("done: %q, %d audits", calls, len(w.audits))
	}
	if run, err := p.Run(t.Context()); err != nil || run.Phase != domain.PhaseIdle {
		t.Errorf("%+v %v", run, err)
	}
	w.quiet()
}

// The router's own setup knows how it went while the panel was away.
func TestARestartWhileItIsHeld(t *testing.T) {
	for _, c := range []struct {
		name string
		way  domain.Way
		run  *networkDomain.SetupRun
		err  error
		want domain.Phase
		code domain.Code
	}{
		{name: "kept", way: domain.WayPublicIP, run: &networkDomain.SetupRun{ID: "s1", Phase: networkDomain.SetupKept}, want: domain.PhaseDone},
		{name: "kept, over a VPS", way: domain.WayVPS, run: &networkDomain.SetupRun{ID: "s1", Phase: networkDomain.SetupKept}, want: domain.PhaseNeedsLogin, code: domain.CodeVPSLoginGone},
		{name: "still waiting", way: domain.WayPublicIP, run: &networkDomain.SetupRun{ID: "s1", Phase: networkDomain.SetupWaiting}, want: domain.PhaseHeld},
		{name: "still working", way: domain.WayPublicIP, run: &networkDomain.SetupRun{ID: "s1", Phase: networkDomain.SetupApplying}, want: domain.PhaseHeld},
		{name: "went back", way: domain.WayPublicIP, run: &networkDomain.SetupRun{ID: "s1", Phase: networkDomain.SetupRolledBack}, want: domain.PhaseIdle},
		{name: "broke", way: domain.WayPublicIP, run: &networkDomain.SetupRun{ID: "s1", Phase: networkDomain.SetupFailed}, want: domain.PhaseIdle},
		{name: "another one since", way: domain.WayPublicIP, run: &networkDomain.SetupRun{ID: "s2", Phase: networkDomain.SetupKept}, want: domain.PhaseIdle},
		{name: "nobody knows it", way: domain.WayPublicIP, run: &networkDomain.SetupRun{Phase: networkDomain.SetupIdle}, want: domain.PhaseIdle},
		{name: "none at all", way: domain.WayPublicIP, want: domain.PhaseIdle},
		{name: "can't tell", way: domain.WayPublicIP, err: errors.New("read setup-run.json"), want: domain.PhaseHeld},
	} {
		w := newWorld(t)
		p := w.boot() // the router tells it before the rest of the panel is there
		req := p.request(c.way)
		if err := p.Hold(t.Context(), "s1", &req); err != nil {
			t.Fatal(err)
		}
		if err := p.Begin(t.Context(), "s1"); !errors.Is(err, domain.ErrBusy) {
			t.Errorf("%s: began before the panel was there: %v", c.name, err)
		}
		w.Home.LastRun = c.run
		if c.err != nil {
			w.fail("SetupRun", c.err)
		}
		p = w.boot().start()
		run := p.wait()
		if run.Phase != c.want || (c.code != "") != (run.Error != nil) || (run.Error != nil && run.Error.Code != c.code) {
			t.Errorf("%s: %s %+v, want %s", c.name, run.Phase, run.Error, c.want)
		}
		if c.want == domain.PhaseIdle && w.saved() != "{}" {
			t.Errorf("%s: left in the row: %s", c.name, w.saved())
		}
		if c.err != nil {
			p.settleHeld(t.Context()) // the watch asks again
			if run := p.wait(); run.Phase != domain.PhaseIdle {
				t.Errorf("%s: later %s", c.name, run.Phase)
			}
		}
	}
}

// A home without a home internet line can't keep it, but the people stay.
func TestTheSetupTurnsItOff(t *testing.T) {
	w, p := setUp(t, domain.WayPublicIP)
	if err := p.Hold(t.Context(), "s2", &domain.Request{On: false}); err != nil {
		t.Fatal(err)
	}
	if run, err := p.Run(t.Context()); err != nil || run.Phase != domain.PhaseDone {
		t.Errorf("%+v %v", run, err)
	}
	w.Home.Line = domain.LineStatus{}
	if err := p.Begin(t.Context(), "s2"); err != nil {
		t.Fatal(err)
	}
	v, err := p.View(t.Context())
	if err != nil || v.State != domain.SwitchedOff || len(v.People) != 1 || v.CanSetUp || v.WhyNot != domain.WhyNoDomesticLine {
		t.Errorf("%+v %v", v, err)
	}
	p.until("the connection is closed", func() bool { return p.closed() })
	if err := p.Begin(t.Context(), "s2"); err != nil || p.now().Held != nil {
		t.Errorf("told twice: %v", err)
	}
}

// closed is whether nobody gets in any more.
func (p *panel) closed() bool {
	in, err := p.inboundOf(context.Background(), *p.now().Server)
	return err == nil && in.IsDisabled && p.now().Server.TunnelID == 0
}

// A new setup waits for the answer, so the switch itself may not hold it up. A
// restart in between, or a database that says no, only makes it later.
func TestTheSetupTurnsItOffLater(t *testing.T) {
	for _, way := range bothWays {
		w, p := setUp(t, way)
		if err := p.Hold(t.Context(), "s2", &domain.Request{On: false}); err != nil {
			t.Fatal(err)
		}
		w.fail("ToggleInboundDisabled", errors.New("database is locked"))
		if err := p.Begin(t.Context(), "s2"); err != nil {
			t.Fatalf("%s: %v", way, err)
		}
		p.until("it noticed", func() bool { p.mu.Lock(); defer p.mu.Unlock(); return p.half })
		if p.closed() {
			t.Fatalf("%s: closed already", way)
		}
		p = w.boot().start()
		p.until("the connection is closed", p.closed)
	}
}

func TestBeginWaitsForNothing(t *testing.T) {
	w := newWorld(t)
	p := w.boot().start()
	req := publicIP()
	if err := p.Hold(t.Context(), "s1", &req); err != nil {
		t.Fatal(err)
	}
	p.until("the start is over", func() bool { p.mu.Lock(); defer p.mu.Unlock(); return p.turn == nil })
	_, end, err := p.change(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	if err := p.Begin(t.Context(), "s1"); !errors.Is(err, domain.ErrBusy) || p.now().Held == nil {
		t.Errorf("in the middle of a change: %v", err)
	}
	end()
	if err := p.begin(t.Context(), "s1"); err != nil {
		t.Error(err)
	}
	if run := p.wait(); run.Phase != domain.PhaseDone {
		t.Errorf("%s %+v", run.Phase, run.Error)
	}
}

// A database that says no at the start must not cost the VPN server its row.
func TestARowThatCantBeRead(t *testing.T) {
	w, _ := setUp(t, domain.WayPublicIP)
	was := w.saved()
	w.failAlways("GetByKey", errors.New("disk I/O error"))
	p := w.boot().start()
	ctx := t.Context()
	req := publicIP()
	_, err := p.Answers(ctx)
	_, err2 := p.View(ctx)
	_, err3 := p.Run(ctx)
	_, err4 := p.SetUp(ctx, req)
	_, err5 := p.TurnOn(ctx, false)
	for i, err := range []error{err, err2, err3, err4, err5, p.Hold(ctx, "s2", &req), p.Begin(ctx, "s2")} {
		if err == nil || errors.Is(err, domain.ErrNotSetUp) {
			t.Errorf("%d: %v", i, err)
		}
	}
	if w.saved() != was {
		t.Errorf("written over: %s", w.saved())
	}
	w.failAlways("GetByKey", nil)
	if a, err := p.Answers(ctx); err != nil || a == nil || a.Person != "Sara" {
		t.Errorf("readable again: %+v %v", a, err)
	}
}

// Who the people are is no reason to keep the router from being set up.
func TestAnswersWithoutThePeople(t *testing.T) {
	w, p := setUp(t, domain.WayPublicIP)
	w.fail("ListAccountsByInbound", errors.New("database is locked"))
	if a, err := p.Answers(t.Context()); err != nil || a == nil || !a.On || a.Person != "" {
		t.Errorf("%+v %v", a, err)
	}
}

func TestAnswers(t *testing.T) {
	w := newWorld(t)
	p := w.boot().start()
	if a, err := p.Answers(t.Context()); a != nil || err != nil {
		t.Errorf("nothing is set up: %+v %v", a, err)
	}
	for _, way := range bothWays {
		_, p := setUp(t, way)
		a, err := p.Answers(t.Context())
		if err != nil || !a.On || a.Way != way || a.Person != "Sara" || a.Port != 443 || a.Site != "" || a.Host != "" {
			t.Fatalf("%s: %+v %v", way, a, err)
		}
		if way == domain.WayVPS {
			if a.VPS == nil || a.VPS.Address != homevpntest.VPSAddr.String() || a.VPS.User != "root" || a.VPS.SSHPort != 22 || a.VPS.LoginID != "" {
				t.Errorf("%+v", a.VPS)
			}
			if p.NeedsLogin(*a.VPS) {
				t.Error("our part is on this VPS, so it needs no login")
			}
			if !p.NeedsLogin(domain.VPSRequest{Address: "192.0.2.46"}) {
				t.Error("another VPS needs one")
			}
		}
		// The same answers again change nothing, and nobody needs a new code.
		if err := p.Hold(t.Context(), "s2", a); err != nil {
			t.Fatal(err)
		}
		if err := p.Begin(t.Context(), "s2"); err != nil {
			t.Fatal(err)
		}
		if run := p.wait(); run.Phase != domain.PhaseDone || len(p.now().NewCodes) != 0 {
			t.Errorf("%s: %+v, new codes for %v", way, run.Error, p.now().NewCodes)
		}
		p.w.sound(way, "Sara")
	}
}

// The wizard leaves a VPN server alone only when its last job went well.
func TestSettled(t *testing.T) {
	if p := newWorld(t).boot().start(); !p.Settled() {
		t.Error("nothing was ever set up")
	}
	w, p := setUp(t, domain.WayPublicIP)
	if !p.Settled() {
		t.Error("it is set up")
	}
	w.fail("TryLink", errors.New("boom"))
	if _, err := p.SetUp(t.Context(), p.overVPS()); err != nil {
		t.Fatal(err)
	}
	if run := p.wait(); run.Phase != domain.PhaseFailed || p.Settled() {
		t.Errorf("%s, settled %v", run.Phase, p.Settled())
	}
	if v, err := p.View(t.Context()); err != nil || v.State != domain.On {
		t.Errorf("the old one still works: %s %v", v.State, err)
	}
	if _, err := p.Retry(t.Context(), "", domain.Login{}); err != nil {
		t.Fatal(err)
	}
	if run := p.wait(); run.Phase != domain.PhaseDone || !p.Settled() {
		t.Errorf("after another try: %s, settled %v", run.Phase, p.Settled())
	}
}

func TestWhatIsRefused(t *testing.T) {
	w := newWorld(t)
	p := w.boot().start()
	vps := func(address string) domain.Request {
		r := p.overVPS()
		r.VPS.Address = address
		return r
	}
	for _, c := range []struct {
		name string
		req  domain.Request
		say  string
	}{
		{"no way", domain.Request{On: true, Person: "Sara"}, domain.SayNoWay},
		{"no person", domain.Request{On: true, Way: domain.WayPublicIP}, domain.SayNoPerson},
		{"a wrong port", domain.Request{On: true, Way: domain.WayPublicIP, Person: "Sara", Port: 70000}, domain.SayBadPort},
		{"a VPS abroad", vps("198.51.100.45"), domain.SayForeignVPS},
		{"another VPS than the login is for", vps("192.0.2.46"), domain.SaySignIn},
	} {
		_, err := p.SetUp(t.Context(), c.req)
		var no *Refused
		if !errors.As(err, &no) || no.Verdicts[0].Message != c.say {
			t.Errorf("%s: %v %+v", c.name, err, no)
		}
	}
	w.Home.Line = domain.LineStatus{}
	var no *Refused
	if _, err := p.SetUp(t.Context(), publicIP()); !errors.As(err, &no) || no.Verdicts[0].Message != domain.SayNoLine {
		t.Errorf("no home internet line: %v", err)
	}
	if w.saved() != "" {
		t.Errorf("a refusal was written down: %s", w.saved())
	}
	if _, err := p.Retry(t.Context(), "", domain.Login{}); !errors.Is(err, domain.ErrNotSetUp) {
		t.Errorf("nothing to try again: %v", err)
	}
	w.fail("HomeLine", domain.ErrNotReady)
	if _, err := p.SetUp(t.Context(), publicIP()); !errors.Is(err, domain.ErrNotReady) {
		t.Errorf("a part is missing: %v", err)
	}
}

// slowSites never finds anything by itself.
type slowSites struct{ asked chan struct{} }

func (s slowSites) FindSite(ctx context.Context, _ domain.SiteQuery, tell func(domain.SiteSearch)) (domain.Site, error) {
	tell(domain.SiteSearch{State: domain.WorkRunning, Stage: domain.FoundNearby, Found: []domain.FoundSite{{Name: homevpntest.SiteName, FoundIn: domain.FoundNearby, Ms: 9}}})
	close(s.asked)
	<-ctx.Done()
	return domain.Site{}, ctx.Err()
}

func (s slowSites) CheckSite(ctx context.Context, _ domain.SiteQuery, _ string) (domain.Site, error) {
	return domain.Site{}, ctx.Err()
}

func (p *panel) hang() chan struct{} {
	asked := make(chan struct{})
	p.mu.Lock()
	p.p.Sites = slowSites{asked}
	p.mu.Unlock()
	return asked
}

func TestOneJobAtATime(t *testing.T) {
	w := newWorld(t)
	p := w.boot().start()
	asked := p.hang()
	if _, err := p.SetUp(t.Context(), publicIP()); err != nil {
		t.Fatal(err)
	}
	<-asked
	if p.Settled() {
		t.Error("settled while it works")
	}
	busy := func(what string, err error) {
		t.Helper()
		if !errors.Is(err, domain.ErrBusy) {
			t.Errorf("%s: %v", what, err)
		}
	}
	ctx := t.Context()
	_, err := p.SetUp(ctx, publicIP())
	busy("set up", err)
	_, err = p.Retry(ctx, "", domain.Login{})
	busy("try again", err)
	_, err = p.TurnOn(ctx, false)
	busy("switch off", err)
	_, err = p.Remove(ctx, domain.VPSClean)
	busy("remove", err)
	_, err = p.AddPerson(ctx, domain.PersonRequest{Name: "Reza"})
	busy("add a person", err)
	_, err = p.StartCheck(ctx, domain.CheckRequest{Kind: domain.WayPublicIP}, networkDomain.Caller{})
	busy("check", err)

	v, err := p.View(ctx)
	if err != nil || v.State != domain.SettingUp || v.Host != homevpntest.OutsideAddr.String() || v.Port != 443 || v.Site != nil || v.Modem != nil || v.Line == nil {
		t.Errorf("view %+v %v", v, err)
	}

	// The panel stops: nothing is taken back, and the next one goes on.
	p.stop()
	p.Stop()
	if j := p.now().Job; j.Phase != domain.PhaseWorking || j.Broke != nil || slices.Contains(w.List(), "CloseModemPort") {
		t.Errorf("after the stop: %+v", j)
	}
	if _, err := p.SetUp(ctx, publicIP()); !errors.Is(err, domain.ErrStopping) {
		t.Errorf("a panel that stops takes a new job: %v", err)
	}
	run := w.boot().start().wait()
	if run.Phase != domain.PhaseDone || run.Attempt != 1 {
		t.Errorf("%s %+v", run.Phase, run.Error)
	}
	if n := strings.Count(strings.Join(w.List(), "\n"), "OpenModemPort"); n < 2 {
		t.Errorf("the modem was asked %d times, but it forgets the port with the panel", n)
	}
	w.sound(domain.WayPublicIP, "Sara")
}
