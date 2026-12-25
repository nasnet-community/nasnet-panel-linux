package usecase

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"sync"
	"testing"

	"github.com/nasnet-community/nasnet-panel-linux/internal/homevpn/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/homevpn/homevpntest"
	networkDomain "github.com/nasnet-community/nasnet-panel-linux/internal/network/domain"
)

func vpsCheck() domain.CheckRequest {
	return domain.CheckRequest{Kind: domain.WayVPS, Address: homevpntest.VPSAddr.String(), Login: domain.Login{Password: password}}
}

func (p *panel) checked(t *testing.T, req domain.CheckRequest) domain.Check {
	t.Helper()
	started, err := p.StartCheck(t.Context(), req, networkDomain.Caller{Peer: "192.168.1.20"})
	if err != nil {
		t.Fatal(err)
	}
	p.until("the check is over", func() bool { c, _ := p.Check(t.Context()); return c.State == domain.WorkDone })
	c, err := p.Check(t.Context())
	if err != nil || c.ID != started.ID || c.Kind != req.Kind {
		t.Fatalf("%+v %v", c, err)
	}
	if text := fmt.Sprintf("%+v %+v", c, c.VPS); strings.Contains(text, password) || logs.has(password) {
		t.Fatal("the login is in the answer or in the log")
	}
	return c
}

func TestCheckPublicIP(t *testing.T) {
	w := newWorld(t)
	p := w.boot().start()
	if c, err := p.Check(t.Context()); err != nil || c.State != domain.WorkIdle {
		t.Errorf("%+v %v", c, err)
	}
	c := p.checked(t, domain.CheckRequest{Kind: domain.WayPublicIP, Call: true})
	if c.PublicIP == nil || c.PublicIP.Result != domain.PublicIPModemOpens || c.VPS != nil || c.Error != nil || !w.did("CheckPublicIP 443 true") {
		t.Errorf("%+v %q", c, w.List())
	}
	w.fail("CheckPublicIP", errors.New("no socket"))
	if c = p.checked(t, domain.CheckRequest{Kind: domain.WayPublicIP}); c.Error == nil || c.Error.Code != domain.CodeInternal || c.PublicIP != nil {
		t.Errorf("%+v", c)
	}
	if w.saved() != "" {
		t.Errorf("a check wrote something down: %s", w.saved())
	}
	if err := p.StopCheck(t.Context()); err != nil {
		t.Error(err)
	}
	if c, _ := p.Check(t.Context()); c.State != domain.WorkIdle {
		t.Errorf("%+v", c)
	}
}

// A call from outside is news about the server that is on.
func TestACheckOfTheServerThatIsOn(t *testing.T) {
	w, p := setUp(t, domain.WayPublicIP)
	for _, c := range []struct {
		says, known domain.Outside
		call        domain.CallResult
		result      domain.PublicIPResult
	}{
		{domain.OutsideNotReached, domain.OutsideNotReached, domain.CallFailed, domain.PublicIPNotReached},
		{domain.OutsideUnknown, domain.OutsideNotReached, domain.CallNoOutsideLine, domain.PublicIPModemOpens},
		{domain.OutsideReached, domain.OutsideReached, domain.CallOK, domain.PublicIPReached},
	} {
		w.Home.Outside = c.says
		got := p.checked(t, domain.CheckRequest{Kind: domain.WayPublicIP, Call: true}).PublicIP
		if got.Call != c.call || got.Result != c.result || got.Called != (c.says != domain.OutsideUnknown) {
			t.Errorf("%s: %+v", c.says, got)
		}
		if now := p.now().Server.Modem.Outside; now != c.known {
			t.Errorf("%s: the tab says %s", c.says, now)
		}
	}
	// It holds the port, so the check can't wait there for its own call.
	if w.did("CheckPublicIP 443 true") {
		t.Errorf("%q", w.List())
	}
	p.checked(t, domain.CheckRequest{Kind: domain.WayPublicIP, Port: 8443, Call: true})
	if !w.did("CheckPublicIP 8443 true") {
		t.Errorf("another port is free to listen on: %q", w.List())
	}
}

func TestCheckVPS(t *testing.T) {
	w := newWorld(t)
	p := w.boot().start()

	c := p.checked(t, vpsCheck())
	if c.VPS == nil || c.VPS.Result != domain.VPSReady || c.VPS.LoginID == "" || c.VPS.LoginSeconds < 1700 {
		t.Fatalf("%+v %+v", c.VPS, c.Error)
	}
	at := domain.VPSRequest{Address: homevpntest.VPSAddr.String(), LoginID: c.VPS.LoginID}
	if p.NeedsLogin(at) {
		t.Error("the login was just checked")
	}

	// Another check that fails leaves the login alone; stopping forgets it.
	for name, set := range map[string]func(*domain.CheckRequest){
		"abroad":     func(r *domain.CheckRequest) { r.Address = "198.51.100.45" },
		"no address": func(r *domain.CheckRequest) { r.Address = "vps.example.org" },
		"no login":   func(r *domain.CheckRequest) { r.Login = domain.Login{} },
	} {
		before := len(w.List())
		req := vpsCheck()
		set(&req)
		want := domain.VPSForeign
		if name == "no login" {
			want = domain.VPSLoginFailed
		}
		if c := p.checked(t, req); c.VPS == nil || c.VPS.Result != want || c.VPS.LoginID != "" {
			t.Errorf("%s: %+v %+v", name, c.VPS, c.Error)
		}
		if calls := w.List()[before:]; len(calls) != 0 {
			t.Errorf("%s: the line was used: %q", name, calls)
		}
	}
	w.fail("LookAtVPS", fmt.Errorf("ssh: tried %q with root", password))
	if c := p.checked(t, vpsCheck()); c.Error == nil || c.Error.Code != domain.CodeInternal || c.VPS != nil {
		t.Errorf("%+v", c)
	}
	w.fail("LookAtVPS", domain.Fail(domain.CodeVPSUnreachable, nil, errors.New("timeout")))
	if c := p.checked(t, vpsCheck()); c.Error == nil || c.Error.Code != domain.CodeVPSUnreachable {
		t.Errorf("%+v", c.Error)
	}
	if err := p.StopCheck(t.Context()); err != nil || !p.NeedsLogin(at) {
		t.Errorf("the login is still there: %v", err)
	}
	if w.saved() != "" || len(w.audits) != 0 {
		t.Errorf("a check left %q and %d audits", w.saved(), len(w.audits))
	}
}

// slowVPS answers when it is told to stop.
type slowVPS struct {
	*homevpntest.VPS
	asked chan struct{}
}

func (s slowVPS) LookAtVPS(ctx context.Context, _ domain.VPSAccess, _ int) (domain.VPSCheck, error) {
	s.asked <- struct{}{}
	<-ctx.Done()
	return domain.VPSCheck{Result: domain.VPSReady}, nil
}

func TestANewCheckEndsTheLastOne(t *testing.T) {
	w := newWorld(t)
	p := w.boot().start()
	slow := slowVPS{w.VPS, make(chan struct{}, 2)}
	p.p.VPS = slow
	if _, err := p.StartCheck(t.Context(), vpsCheck(), networkDomain.Caller{}); err != nil {
		t.Fatal(err)
	}
	<-slow.asked
	if c, _ := p.Check(t.Context()); c.State != domain.WorkRunning || c.SecondsLeft < 1 {
		t.Errorf("%+v", c)
	}
	first := p.check
	if c := p.checked(t, domain.CheckRequest{Kind: domain.WayPublicIP}); c.PublicIP == nil {
		t.Errorf("%+v", c)
	}
	<-first.done
	if _, held := p.logins.at(homevpntest.VPSAddr.String()); held {
		t.Error("the login of a check nobody waits for is kept")
	}
	if _, err := p.StartCheck(t.Context(), vpsCheck(), networkDomain.Caller{}); err != nil {
		t.Fatal(err)
	}
	<-slow.asked
	last := p.check
	if err := p.StopCheck(t.Context()); err != nil {
		t.Fatal(err)
	}
	<-last.done
	if _, held := p.logins.at(homevpntest.VPSAddr.String()); held {
		t.Error("stopped, and yet the login is kept")
	}
}

// A wrong login is forgotten at once and asked for again.
func TestAWrongLogin(t *testing.T) {
	w := newWorld(t)
	p := w.boot().start()
	req := p.overVPS()
	w.fail("InstallOnVPS", domain.Fail(domain.CodeVPSLogin, nil, fmt.Errorf("ssh: %s was not accepted", password)))
	if _, err := p.SetUp(t.Context(), req); err != nil {
		t.Fatal(err)
	}
	run := p.wait()
	if run.Phase != domain.PhaseNeedsLogin || run.Error.Code != domain.CodeVPSLogin || run.Error.Step != domain.StepInstall {
		t.Fatalf("%s %+v", run.Phase, run.Error)
	}
	if v, err := p.View(t.Context()); err != nil || v.State != domain.NeedsLogin {
		t.Errorf("%s %v", v.State, err)
	}
	if _, err := p.Retry(t.Context(), "", domain.Login{}); domain.ProblemOf(err).Code != domain.CodeVPSLoginGone {
		t.Errorf("tried with the wrong one again: %v", err)
	}
	if _, err := p.Retry(t.Context(), "admin", domain.Login{Password: password}); err != nil {
		t.Fatal(err)
	}
	if run = p.wait(); run.Phase != domain.PhaseDone || p.now().Server.VPS.User != "admin" {
		t.Errorf("%s %+v, user %q", run.Phase, run.Error, p.now().Server.VPS.User)
	}
	w.sound(domain.WayVPS, "Sara")
	w.quiet()
}

// Whatever a library puts into its error, the login stays out of the row, the
// log and the answer.
func TestTheLoginStaysOut(t *testing.T) {
	const line = "b3BlbnNzaC1rZXktdjEAAAAABG5vbmUAAAAEbm9uZQ"
	key := domain.Secret("-----BEGIN OPENSSH PRIVATE KEY-----\n" + line + "\nAAAA\n-----END OPENSSH PRIVATE KEY-----\n")
	w := newWorld(t)
	p := w.boot().start()
	req := p.overVPS()
	p.logins.put(domain.VPSAccess{Address: homevpntest.VPSAddr, SSHPort: 22, User: "root", Login: domain.Login{Key: key, KeyPassphrase: "open sesame", Password: password}})
	req.VPS.LoginID = p.logins.id
	w.fail("LookAtVPS", domain.Fail(domain.CodeInstallFailed, domain.Params{"what": "sudo with " + password, "line": 7},
		fmt.Errorf("parse %q at %q, passphrase %q, password %q", key.Reveal(), line, "open sesame", password)))
	if _, err := p.SetUp(t.Context(), req); err != nil {
		t.Fatal(err)
	}
	run := p.wait()
	if run.Error == nil || run.Error.Params["what"] != "sudo with [hidden]" {
		t.Errorf("%+v", run.Error)
	}
	for _, secret := range []string{line, "open sesame", password} {
		if logs.has(secret) || strings.Contains(strings.Join(w.rows, ""), secret) {
			t.Errorf("%q got out", secret)
		}
	}
	w.quiet()
}

func TestPanelAccess(t *testing.T) {
	w := newWorld(t)
	p := w.boot().start()
	w.Home.Verdicts = []networkDomain.Verdict{{Rule: domain.Rule, Level: networkDomain.LevelConfirm, Message: domain.SayHomeOnly}}
	var no *Refused
	if _, err := p.SetPanelAccess(t.Context(), true, false, networkDomain.Caller{}); !errors.As(err, &no) || len(w.audits) != 0 {
		t.Errorf("%v", err)
	}
	if got, err := p.SetPanelAccess(t.Context(), true, true, networkDomain.Caller{}); err != nil || !got.HomeOnly || len(w.audits) != 1 {
		t.Errorf("%+v %v, %d audits", got, err, len(w.audits))
	}
}

// A check that ends when a set-up already runs, or after everything was removed,
// may not bring its own login back.
func TestALateCheckBringsNoLogin(t *testing.T) {
	for name, meanwhile := range map[string]func(p *panel) error{
		"a set-up began": func(p *panel) error {
			_, err := p.SetUp(t.Context(), p.onOtherVPS())
			return err
		},
		"a set-up is held": func(p *panel) error {
			req := p.onOtherVPS()
			return p.Hold(t.Context(), "s1", &req)
		},
		"one is held in the same moment": func(p *panel) error {
			req := p.onOtherVPS()
			return p.save(t.Context(), func(v *saved) { v.Held = &held{ID: "h1", RunID: "s1", Request: *req.WithoutSecrets()} })
		},
		"all is removed": func(p *panel) error { _, err := p.Remove(t.Context(), domain.VPSClean); return err },
	} {
		w, p := setUp(t, domain.WayPublicIP)
		asked, answer := make(chan struct{}), make(chan struct{})
		var once sync.Once
		w.mu.Lock()
		w.looking = func(context.Context) {
			once.Do(func() { close(asked); <-answer }) // deaf to being stopped
		}
		w.mu.Unlock()
		if _, err := p.StartCheck(t.Context(), vpsCheck(), networkDomain.Caller{}); err != nil {
			t.Fatal(err)
		}
		<-asked
		late := p.check
		if err := meanwhile(p); err != nil {
			t.Fatalf("%s: %v", name, err)
		}
		close(answer)
		<-late.done
		if _, back := p.logins.at(homevpntest.VPSAddr.String()); back {
			t.Errorf("%s: the login of the check is in memory", name)
		}
		if run := p.wait(); run.Phase != domain.PhaseDone && run.Phase != domain.PhaseHeld && run.Phase != domain.PhaseIdle {
			t.Errorf("%s: %s %+v", name, run.Phase, run.Error)
		}
	}
}

const otherKey = "SHA256:other"

// What somebody saw in the check is the only server that gets the login, also
// when the panel starts again or the login has to be typed once more.
func TestTheFingerprintIsKept(t *testing.T) {
	typed := domain.Login{Password: password}
	begin := map[string]func(p *panel, req domain.Request) error{
		"set up at once": func(p *panel, req domain.Request) error { _, err := p.SetUp(t.Context(), req); return err },
		"held first": func(p *panel, req domain.Request) error {
			return errors.Join(p.Hold(t.Context(), "s1", &req), p.begin(t.Context(), "s1"))
		},
	}
	for name, do := range begin {
		w := newWorld(t)
		p := w.boot().start()
		w.fail("LookAtVPS", domain.Fail(domain.CodeVPSLogin, nil, nil))
		if err := do(p, p.overVPS()); err != nil {
			t.Fatal(err)
		}
		if run := p.wait(); run.Phase != domain.PhaseNeedsLogin || p.now().Job.New.VPS.HostKey != homevpntest.HostKey {
			t.Fatalf("%s: %s, kept %q", name, run.Phase, p.now().Job.New.VPS.HostKey)
		}
		p.stop()
		p = w.boot().start()
		w.VPS.Look.HostKey = otherKey
		if _, err := p.Retry(t.Context(), "", typed); err != nil {
			t.Fatal(err)
		}
		if run := p.wait(); run.Phase != domain.PhaseFailed || run.Error.Code != domain.CodeVPSHostKey || p.now().Job.New.VPS.HostKey != homevpntest.HostKey {
			t.Errorf("%s: another server: %s %+v", name, run.Phase, run.Error)
		}
		w.VPS.Look.HostKey = homevpntest.HostKey
		if _, err := p.Retry(t.Context(), "", typed); err != nil {
			t.Fatal(err)
		}
		if run := p.wait(); run.Phase != domain.PhaseDone {
			t.Errorf("%s: the same server: %s %+v", name, run.Phase, run.Error)
		}
	}

	// The power went between the wizard's answers and the kept home network.
	w := newWorld(t)
	p := w.boot().start()
	req := p.overVPS()
	if err := p.Hold(t.Context(), "s1", &req); err != nil {
		t.Fatal(err)
	}
	w.Home.LastRun = &networkDomain.SetupRun{ID: "s1", Phase: networkDomain.SetupKept}
	p.stop()
	p = w.boot().start()
	p.until("it waits for the login", func() bool { j := p.now().Job; return j != nil && j.Phase == domain.PhaseNeedsLogin })
	if got := p.now().Job.New.VPS.HostKey; got != homevpntest.HostKey {
		t.Errorf("after a restart it takes any server: %q", got)
	}
}

// A VPS that was installed again before our part was on it: one warning, and
// whoever checks it once more means the new one. With our part on it, never.
func TestAVPSThatWasInstalledAgain(t *testing.T) {
	w := newWorld(t)
	p := w.boot().start()
	w.fail("InstallOnVPS", domain.Fail(domain.CodeInstallFailed, nil, nil))
	if _, err := p.SetUp(t.Context(), p.overVPS()); err != nil {
		t.Fatal(err)
	}
	p.wait()
	w.VPS.Look.HostKey = otherKey
	c := p.checked(t, vpsCheck())
	if c.VPS == nil || c.VPS.Result != domain.VPSHostKeyChanged || c.VPS.LoginID != "" {
		t.Fatalf("no warning: %+v", c.VPS)
	}
	if err := p.StopCheck(t.Context()); err != nil {
		t.Fatal(err)
	}
	// The yes was for that one only, and one without a fingerprint gets none.
	for _, key := range []string{"SHA256:third", "", "", otherKey} {
		w.VPS.Look.HostKey = key
		if c = p.checked(t, vpsCheck()); c.VPS == nil || c.VPS.Result != domain.VPSHostKeyChanged || c.VPS.HostKey != key || c.VPS.LoginID != "" {
			t.Fatalf("%q got in without a warning: %+v", key, c.VPS)
		}
	}
	if c = p.checked(t, vpsCheck()); c.VPS == nil || c.VPS.Result != domain.VPSReady || c.VPS.HostKey != otherKey {
		t.Fatalf("checked once more: %+v", c.VPS)
	}
	req := p.overVPS()
	p.logins.vps.HostKey = c.VPS.HostKey
	if _, err := p.SetUp(t.Context(), req); err != nil {
		t.Fatal(err)
	}
	if run := p.wait(); run.Phase != domain.PhaseDone || p.now().Server.VPS.HostKey != otherKey {
		t.Fatalf("%s %+v", run.Phase, run.Error)
	}
	w.VPS.Look.HostKey = homevpntest.HostKey
	for range 2 {
		if c = p.checked(t, vpsCheck()); c.VPS == nil || c.VPS.Result != domain.VPSHostKeyChanged {
			t.Errorf("the VPS in use: %+v", c.VPS)
		}
	}
}

// A network change that waits for its yes isn't the VPS's fault.
func TestACheckWhileTheNetworkChanges(t *testing.T) {
	w := newWorld(t)
	p := w.boot().start()
	p.p.Lines = &busyLine{HomeLines: w.Home, times: 1 << 30}
	if c := p.checked(t, vpsCheck()); c.Error == nil || c.Error.Code != domain.CodeInternal || c.VPS != nil {
		t.Errorf("%+v %+v", c.VPS, c.Error)
	}
}
