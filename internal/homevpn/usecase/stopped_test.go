package usecase

import (
	"context"
	"errors"
	"fmt"
	"maps"
	"testing"
	"time"

	"github.com/nasnet-community/nasnet-panel-linux/internal/homevpn/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/homevpn/homevpntest"
	networkDomain "github.com/nasnet-community/nasnet-panel-linux/internal/network/domain"
)

// A change that didn't get through is told beside the server that works, and
// can be dropped without touching it.
func TestAChangeThatStopped(t *testing.T) {
	for _, c := range []struct {
		name string
		from domain.Way
		req  func(*panel) domain.Request
		fail func(*world)
		want domain.Stopped
	}{
		{name: "nothing is on the VPS yet", from: domain.WayPublicIP, req: (*panel).overVPS,
			fail: func(w *world) { w.fail("LookAtVPS", silent) },
			want: domain.Stopped{Way: domain.WayVPS, Needs: domain.NeedsRetry}},
		{name: "it waits for the password", from: domain.WayPublicIP, req: (*panel).overVPS,
			fail: func(w *world) { w.fail("LookAtVPS", domain.Fail(domain.CodeVPSLogin, nil, nil)) },
			want: domain.Stopped{Way: domain.WayVPS, Needs: domain.NeedsLoginAgain}},
		{name: "our part is there", from: domain.WayPublicIP, req: (*panel).overVPS,
			fail: func(w *world) { w.fail("FindSite", domain.Fail(domain.CodeNoSite, nil, nil)) },
			want: domain.Stopped{Way: domain.WayVPS, Needs: domain.NeedsRetry, OnVPS: true}},
		{name: "another VPS", from: domain.WayVPS, req: (*panel).onOtherVPS,
			fail: func(w *world) { w.fail("FindSite", domain.Fail(domain.CodeNoSite, nil, nil)) },
			want: domain.Stopped{Way: domain.WayVPS, Needs: domain.NeedsRetry, OnVPS: true}},
		{name: "back to the public IP", from: domain.WayVPS, req: func(*panel) domain.Request { return publicIP() },
			fail: func(w *world) { w.fail("AddInbound", errors.New("boom")) },
			want: domain.Stopped{Way: domain.WayPublicIP, Needs: domain.NeedsRetry}},
		{name: "the same way once more", from: domain.WayVPS, req: (*panel).overVPS,
			fail: func(w *world) { w.fail("TryLink", errors.New("boom")) },
			want: domain.Stopped{Way: domain.WayVPS, Needs: domain.NeedsRetry}},
	} {
		t.Run(c.name, func(t *testing.T) {
			w, p := setUp(t, c.from)
			was := *p.now().Server
			if v, err := p.View(t.Context()); err != nil || v.Stopped != nil {
				t.Fatalf("nothing stopped: %+v %v", v.Stopped, err)
			}
			c.fail(w)
			if _, err := p.SetUp(t.Context(), c.req(p)); err != nil {
				t.Fatal(err)
			}
			p.wait()
			for _, start := range []string{"now", "after a restart"} {
				v, err := p.View(t.Context())
				if err != nil || v.State != domain.On || v.Stopped == nil || *v.Stopped != c.want {
					t.Errorf("%s: %s, %+v %v", start, v.State, v.Stopped, err)
				}
				p.stop()
				p = w.boot().start()
			}
			for range 2 { // two tabs
				if err := p.LeaveRun(t.Context()); err != nil {
					t.Fatal(err)
				}
			}
			p.swept()
			if v, err := p.View(t.Context()); err != nil || v.State != domain.On || v.Stopped != nil || v.LeftOnVPS != nil || p.now().Server.Tag != was.Tag {
				t.Errorf("left: %+v %v", v, err)
			}
			if run, err := p.Run(t.Context()); err != nil || run.Phase != domain.PhaseIdle {
				t.Errorf("the job is still there: %+v %v", run, err)
			}
			if _, held := p.logins.at(homevpntest.VPSAddr.String()); held {
				t.Error("the login is still in memory")
			}
			w.sound(c.from, "Sara")
			w.quiet()
			n := 0
			for _, a := range w.audits {
				if a.Action == string(auditLeave) {
					n++
				}
			}
			if n != 1 {
				t.Errorf("noted %d times", n)
			}
		})
	}
}

func TestLeavingAChangeWithASilentVPS(t *testing.T) {
	w, p := setUp(t, domain.WayPublicIP)
	w.fail("FindSite", domain.Fail(domain.CodeNoSite, nil, nil))
	if _, err := p.SetUp(t.Context(), p.overVPS()); err != nil {
		t.Fatal(err)
	}
	p.wait()
	w.fail("RemoveFromVPS", silent)
	if err := p.LeaveRun(t.Context()); err != nil {
		t.Fatal(err)
	}
	p.swept()
	if got := p.leftNow().Address; got != homevpntest.VPSAddr.String() {
		t.Errorf("nobody hears of it: %q", got)
	}
}

func TestLeaveNotNow(t *testing.T) {
	w, p := setUp(t, domain.WayPublicIP)
	asked, answer := make(chan struct{}), make(chan struct{})
	w.mu.Lock()
	w.looking = func(context.Context) { close(asked); <-answer }
	w.mu.Unlock()
	if _, err := p.SetUp(t.Context(), p.overVPS()); err != nil {
		t.Fatal(err)
	}
	<-asked
	if v, err := p.View(t.Context()); err != nil || v.Stopped != nil {
		t.Errorf("it still works on it: %+v %v", v.Stopped, err)
	}
	if err := p.LeaveRun(t.Context()); !errors.Is(err, domain.ErrBusy) {
		t.Errorf("left in the middle: %v", err)
	}
	close(answer)
	if run := p.wait(); run.Phase != domain.PhaseDone {
		t.Errorf("%s %+v", run.Phase, run.Error)
	}
}

// The provider's firewall is the usual reason, so the page needs the port.
func TestATunnelThatStaysDown(t *testing.T) {
	w := newWorld(t)
	w.down = true
	p := w.boot().start()
	req := p.overVPS()
	req.Port = 8443
	if _, err := p.SetUp(t.Context(), req); err != nil {
		t.Fatal(err)
	}
	if run := p.wait(); run.Error == nil || run.Error.Code != domain.CodeTunnelDown || fmt.Sprint(run.Error.Params["port"]) != "8443" {
		t.Errorf("%s %+v", run.Phase, run.Error)
	}
}

// Whoever clicks while the panel stops hears that, not that a set-up runs.
func TestThePanelIsStopping(t *testing.T) {
	_, p := setUp(t, domain.WayPublicIP)
	p.Stop()
	_, err1 := p.SetUp(t.Context(), publicIP())
	_, err2 := p.TurnOn(t.Context(), false)
	_, err3 := p.StartCheck(t.Context(), vpsCheck(), networkDomain.Caller{})
	for i, err := range []error{err1, err2, err3, p.SearchSites(t.Context()), p.LeaveRun(t.Context())} {
		if !errors.Is(err, domain.ErrStopping) {
			t.Errorf("%d: %v", i, err)
		}
	}
}

// The database says no at the start and somebody opens the page later. The job
// that was under way goes on all the same.
func TestARowThatIsReadLater(t *testing.T) {
	w := newWorld(t)
	p := w.boot().start()
	w.cutAt = 12
	go func() { _, _ = p.SetUp(context.Background(), publicIP()) }()
	if !w.cutOr(p) {
		t.Fatal("it was over before the power went")
	}
	w.cutAt = 0
	p.stop()
	w.failAlways("GetByKey", errors.New("disk I/O error"))
	p = w.boot()
	p.waits.look = time.Millisecond
	p.start()
	time.Sleep(5 * time.Millisecond)
	w.failAlways("GetByKey", nil)
	if _, err := p.View(t.Context()); err != nil {
		t.Fatal(err)
	}
	if run := p.wait(); run.Phase != domain.PhaseDone {
		t.Errorf("%s %+v", run.Phase, run.Error)
	}
	w.sound(domain.WayPublicIP, "Sara")
}

// The way back failed too, so everybody is still on the VPS that goes away.
func TestLeavingTakesNobodyAway(t *testing.T) {
	for name, then := range map[string]func(p *panel) error{
		"nobody did anything": func(p *panel) error { p.settle(t.Context()); return nil },
		"left":                func(p *panel) error { return p.LeaveRun(t.Context()) },
		"another set-up":      func(p *panel) error { _, err := p.SetUp(t.Context(), publicIP()); return err },
	} {
		w, p := family(t, domain.WayPublicIP)
		keys := w.keys()
		w.fail("TryLink", errors.New("boom"))
		w.fail("MigrateInbound", nil)
		w.fail("MigrateInbound", errors.New("database is locked"))
		if _, err := p.SetUp(t.Context(), p.overVPS()); err != nil {
			t.Fatal(err)
		}
		if run := p.wait(); run.Phase != domain.PhaseFailed || len(w.keys()) != 2 {
			t.Fatalf("%s: %s, %d people", name, run.Phase, len(w.keys()))
		}
		if err := then(p); err != nil {
			t.Fatal(err)
		}
		p.wait()
		if name == "nobody did anything" {
			p.getIn("Sara", "Reza")
			continue
		}
		p.swept()
		p.settle(t.Context())
		w.sound(domain.WayPublicIP, "Sara", "Reza")
		if !maps.Equal(w.keys(), keys) {
			t.Errorf("%s: other keys: %v, had %v", name, w.keys(), keys)
		}
	}
}
