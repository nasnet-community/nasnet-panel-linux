package usecase

import (
	"context"
	"errors"
	"net/netip"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/nasnet-community/nasnet-panel-linux/internal/homevpn/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/homevpn/homevpntest"
	nodeUC "github.com/nasnet-community/nasnet-panel-linux/internal/node/usecase"
)

var (
	silent   = domain.Fail(domain.CodeVPSUnreachable, nil, nil)
	otherVPS = netip.MustParseAddr("192.0.2.46")
)

func (p *panel) onOtherVPS() domain.Request {
	req := p.overVPS()
	req.VPS.Address = otherVPS.String()
	req.VPS.LoginID = p.logins.put(domain.VPSAccess{Address: otherVPS, SSHPort: 22, User: "root", HostKey: homevpntest.HostKey, Login: domain.Login{Password: password}})
	return req
}

func (p *panel) leftNow() domain.LeftOnVPS {
	p.w.t.Helper()
	v, err := p.View(context.Background())
	if err != nil {
		p.w.t.Fatal(err)
	}
	if v.LeftOnVPS == nil {
		return domain.LeftOnVPS{}
	}
	return *v.LeftOnVPS
}

func (w *world) later(by time.Duration) {
	w.mu.Lock()
	defer w.mu.Unlock()
	w.now = w.now.Add(by)
}

// leftOver is a panel whose VPS was silent when the VPN server was removed.
func leftOver(t *testing.T) (*world, *panel) {
	t.Helper()
	w, p := setUp(t, domain.WayVPS)
	w.fail("RemoveFromVPS", silent)
	if got, err := p.Remove(t.Context(), domain.VPSClean); err != nil || got.VPS != domain.VPSSilent {
		t.Fatalf("%+v %v", got, err)
	}
	return w, p
}

// Nobody is asked to clean a VPS that the install never changed.
func TestAFailedInstallSaysWhatIsThere(t *testing.T) {
	untouched := errors.Join(silent, domain.ErrUntouched)
	noLogin := errors.Join(domain.Fail(domain.CodeVPSLogin, nil, nil), domain.ErrUntouched)
	takenBack := domain.Fail(domain.CodeInstallFailed, domain.Params{"what": "the upload"}, nil)
	for _, c := range []struct {
		name  string
		fails []error
		stays bool
	}{
		{"silent before it began", []error{untouched}, false},
		{"silent in the middle", []error{silent}, true},
		{"in the middle, then before it began", []error{silent, untouched}, true},
		{"in the middle, then another password", []error{silent, noLogin}, true},
		{"in the middle, then taken back", []error{silent, takenBack}, false},
		{"it couldn't be taken back", []error{errors.New("boom")}, true},
	} {
		w := newWorld(t)
		p := w.boot().start()
		for i, err := range c.fails {
			w.fail("InstallOnVPS", err)
			if i == 0 {
				_, err = p.SetUp(t.Context(), p.overVPS())
			} else {
				_, err = p.Retry(t.Context(), "", domain.Login{})
			}
			if err != nil {
				t.Fatalf("%s: %v", c.name, err)
			}
			if run := p.wait(); run.Error == nil || run.Error.Step != domain.StepInstall {
				t.Fatalf("%s: %s %+v", c.name, run.Phase, run.Error)
			}
		}
		if there := p.now().Job.New.there(); there != c.stays {
			t.Errorf("%s: its row is there: %v", c.name, there)
		}
		if err := p.LeaveRun(t.Context()); err != nil {
			t.Fatal(err)
		}
		p.swept()
		if asked := p.leftNow().Address != ""; asked != c.stays {
			t.Errorf("%s: asks to clean the VPS: %v", c.name, asked)
		}
		w.sound("")
	}
}

func TestLeftOnASilentVPS(t *testing.T) {
	for _, c := range []struct {
		name  string
		do    func(p *panel) error
		state domain.State
	}{
		{"another way", func(p *panel) error { _, err := p.SetUp(t.Context(), publicIP()); return err }, domain.On},
		{"another VPS", func(p *panel) error { _, err := p.SetUp(t.Context(), p.onOtherVPS()); return err }, domain.On},
		{"removed", func(p *panel) error { _, err := p.Remove(t.Context(), domain.VPSClean); return err }, domain.NotSetUp},
	} {
		w, p := setUp(t, domain.WayVPS)
		w.fail("RemoveFromVPS", silent)
		if err := c.do(p); err != nil {
			t.Fatalf("%s: %v", c.name, err)
		}
		p.wait()
		p.swept()
		want := domain.LeftOnVPS{Address: homevpntest.VPSAddr.String(), Command: "sudo clean-up"}
		for _, start := range []string{"first", "next"} {
			v, err := p.View(t.Context())
			if err != nil || v.State != c.state || p.leftNow() != want {
				t.Errorf("%s, %s start: %s, left %+v %v", c.name, start, v.State, p.leftNow(), err)
			}
			p.stop()
			p = w.boot().start()
		}
		w.quiet()
		if err := errors.Join(p.ForgetLeft(t.Context()), p.ForgetLeft(t.Context())); err != nil || p.leftNow() != (domain.LeftOnVPS{}) {
			t.Errorf("%s: done, and still there: %+v %v", c.name, p.leftNow(), err)
		}
		w.mu.Lock()
		if n := len(w.audits); w.audits[n-1].Action != string(auditLeft) || w.audits[n-2].Action == string(auditLeft) {
			t.Errorf("%s: noted %+v", c.name, w.audits[n-2:])
		}
		w.mu.Unlock()
	}
}

// Two of them are shown one after the other.
func TestLeftOnTwo(t *testing.T) {
	w, p := setUp(t, domain.WayVPS)
	for _, next := range []func() domain.Request{p.onOtherVPS, publicIP} {
		w.fail("RemoveFromVPS", silent)
		if _, err := p.SetUp(t.Context(), next()); err != nil {
			t.Fatal(err)
		}
		p.wait()
		p.swept()
	}
	for _, want := range []string{homevpntest.VPSAddr.String(), otherVPS.String(), ""} {
		if got := p.leftNow().Address; got != want {
			t.Errorf("shows %q, want %q", got, want)
		}
		if err := p.ForgetLeft(t.Context()); err != nil {
			t.Fatal(err)
		}
	}
}

// A removal that has to run again finds a clean VPS as silent as a broken one.
func TestACleanVPSIsNotLeft(t *testing.T) {
	for _, call := range []string{"DeleteReverseTunnel", "DeleteNode"} {
		w, p := setUp(t, domain.WayVPS)
		w.fail(call, errors.New("boom"))
		if _, err := p.Remove(t.Context(), domain.VPSClean); err == nil {
			t.Fatalf("%s didn't fail", call)
		}
		if got, err := p.Remove(t.Context(), domain.VPSClean); err != nil || got != (domain.Removed{VPS: domain.VPSCleaned}) || w.saved() != "{}" {
			t.Errorf("%s: %+v %v, the row is %s", call, got, err, w.saved())
		}
	}
}

func TestASilentVPSIsTriedAgain(t *testing.T) {
	for _, c := range []struct {
		name  string
		first func(w *world, p *panel)
		fail  error
		asked bool
		stays bool
		over  bool // never asked again
	}{
		{name: "it answers", asked: true},
		{name: "still silent", fail: silent, asked: true, stays: true},
		{name: "it went wrong there", fail: errors.New("boom"), asked: true, stays: true},
		{name: "a day later", first: func(w *world, _ *panel) { w.later(leftFor) }, stays: true, over: true},
		{name: "the panel isn't accepted", fail: domain.Fail(domain.CodeVPSUnreachable, nil, nodeUC.ErrOldAgentRefused), asked: true, stays: true, over: true},
		{name: "somebody else's by now", fail: domain.Fail(domain.CodeVPSInUse, nil, nil), asked: true, stays: true, over: true},
		{name: "the line is down", first: func(w *world, _ *panel) { w.Home.SetLine(domain.LineStatus{InterfaceID: 3}) }, stays: true},
		{name: "an install that never got its port", first: func(_ *world, p *panel) {
			p.mustSave(context.Background(), func(v *saved) { v.Left[0].AgentPort = 0 })
		}, stays: true, over: true},
	} {
		w, p := leftOver(t)
		line := w.Home.Line
		if c.first != nil {
			c.first(w, p)
		}
		if c.fail != nil {
			w.Parts.Fail("RemoveFromVPS", c.fail)
		}
		before := len(w.List())
		p.cleanLeft(t.Context())
		calls := w.List()[before:]
		if asked := slices.ContainsFunc(calls, func(s string) bool { return strings.HasPrefix(s, "RemoveFromVPS") }); asked != c.asked || asked && !slices.Contains(calls, "OverHomeLine 0") {
			t.Errorf("%s: did %q", c.name, calls)
		}
		if left := p.leftNow().Address != ""; left != c.stays {
			t.Errorf("%s: left: %v", c.name, left)
		}
		if !c.stays && (len(w.installed) != 0 || w.saved() != "{}" || len(w.again) != 1 || w.again[0] != netip.AddrPortFrom(homevpntest.VPSAddr, 50051)) {
			t.Errorf("%s: on the VPS %v, the row is %s, asked %v", c.name, w.installed, w.saved(), w.again)
		}
		w.Home.SetLine(line)
		before = len(w.List())
		p.cleanLeft(t.Context())
		if again := len(w.List()) > before; again != (c.stays && !c.over) {
			t.Errorf("%s: once more: did %q", c.name, w.List()[before:])
		}
	}
}

// What a new set-up uses is not for cleaning, and nobody waits for an old VPS.
func TestAnOldVPSInUseAgain(t *testing.T) {
	w, p := leftOver(t)
	before := len(w.List())
	w.fail("InstallOnVPS", silent)
	if _, err := p.SetUp(t.Context(), p.overVPS()); err != nil {
		t.Fatal(err)
	}
	if run := p.wait(); run.Phase != domain.PhaseFailed || p.leftNow().Address == "" {
		t.Fatalf("%s, left %+v", run.Phase, p.leftNow())
	}
	p.cleanLeft(t.Context())
	if _, err := p.Retry(t.Context(), "", domain.Login{}); err != nil {
		t.Fatal(err)
	}
	if run := p.wait(); run.Phase != domain.PhaseDone || p.leftNow().Address != "" {
		t.Errorf("%s %+v, left %+v", run.Phase, run.Error, p.leftNow())
	}
	p.cleanLeft(t.Context())
	if calls := w.List()[before:]; slices.ContainsFunc(calls, func(s string) bool { return strings.HasPrefix(s, "RemoveFromVPS") }) {
		t.Errorf("did %q", calls)
	}
	w.sound(domain.WayVPS, "Sara")
}

func TestTheWatchCleansAnOldVPS(t *testing.T) {
	w, p := leftOver(t)
	p.stop()
	p = w.boot()
	p.waits.look = time.Millisecond
	p.start()
	time.Sleep(20 * time.Millisecond)
	if p.leftNow().Address == "" {
		t.Fatal("asked again at once")
	}
	w.later(lookBroken)
	p.until("the old VPS is clean", func() bool { return p.leftNow().Address == "" })
}

// A silent VPS takes its time. Only a set-up on that VPS waits for it.
func TestCleaningHoldsUpNobody(t *testing.T) {
	w, p := leftOver(t)
	asked, answer := make(chan struct{}), make(chan struct{})
	w.mu.Lock()
	w.cleaning = func(context.Context) { close(asked); <-answer }
	w.mu.Unlock()
	over := make(chan struct{})
	go func() { defer close(over); p.cleanLeft(context.Background()) }()
	<-asked
	w.mu.Lock()
	w.cleaning = nil
	w.mu.Unlock()
	if _, err := p.SetUp(t.Context(), publicIP()); err != nil {
		t.Fatal(err)
	}
	if run := p.wait(); run.Phase != domain.PhaseDone {
		t.Fatalf("%s %+v", run.Phase, run.Error)
	}
	clicked := make(chan error, 1)
	go func() { _, err := p.TurnOn(context.Background(), false); clicked <- err }()
	select {
	case err := <-clicked:
		if err != nil {
			t.Error(err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("a click waits for the old VPS")
	}

	before := len(w.List())
	if _, err := p.SetUp(t.Context(), p.overVPS()); err != nil {
		t.Fatal(err)
	}
	time.Sleep(10 * time.Millisecond)
	if calls := w.List()[before:]; slices.ContainsFunc(calls, func(s string) bool { return strings.HasPrefix(s, "LookAtVPS") }) {
		t.Errorf("signs in on a VPS that is being cleaned: %q", calls)
	}
	close(answer)
	<-over
	if run := p.wait(); run.Phase != domain.PhaseDone || p.leftNow().Address != "" {
		t.Errorf("%s %+v, left %+v", run.Phase, run.Error, p.leftNow())
	}
	p.swept()
	w.sound(domain.WayVPS, "Sara")
}
