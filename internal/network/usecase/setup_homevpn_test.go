package usecase

import (
	"context"
	"encoding/json"
	"errors"
	"net/netip"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	homevpn "github.com/nasnet-community/nasnet-panel-linux/internal/homevpn/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/network/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/network/repository"
	"github.com/nasnet-community/nasnet-panel-linux/internal/network/system"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/logger"
	"github.com/sirupsen/logrus"
	logtest "github.com/sirupsen/logrus/hooks/test"
)

const loginID = "login-that-stays-in-memory"

// fakeHomeVPN is the VPN server's own job. It outlives a panel in these tests.
type fakeHomeVPN struct {
	mu        sync.Mutex
	calls     []string
	asked     *domain.VPNServerRequest
	holdErr   error
	beginErr  error
	now       *domain.VPNServerRequest
	noLogin   bool
	installed string        // the VPS that has our part
	broken    bool          // its last job failed
	gate      chan struct{} // a start waits here, when there is one
}

func (f *fakeHomeVPN) Hold(_ context.Context, id string, req *domain.VPNServerRequest) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.calls = append(f.calls, "hold "+id)
	if f.holdErr != nil {
		return f.holdErr
	}
	f.asked, f.noLogin = req, true // the job has the login now, nobody else
	return nil
}

func (f *fakeHomeVPN) Begin(ctx context.Context, id string) error {
	f.mu.Lock()
	f.calls = append(f.calls, "begin "+id)
	err, gate := f.beginErr, f.gate
	f.mu.Unlock()
	if gate != nil {
		<-gate
	}
	return errors.Join(err, ctx.Err())
}

func (f *fakeHomeVPN) Drop(id string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.calls = append(f.calls, "drop "+id)
}

func (f *fakeHomeVPN) Answers(context.Context) (*domain.VPNServerRequest, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.now, nil
}

func (f *fakeHomeVPN) NeedsLogin(vps homevpn.VPSRequest) bool {
	f.mu.Lock()
	defer f.mu.Unlock()
	return vps.Address != f.installed && (f.noLogin || vps.LoginID != loginID)
}

func (f *fakeHomeVPN) Settled() bool {
	f.mu.Lock()
	defer f.mu.Unlock()
	return !f.broken
}

func (f *fakeHomeVPN) got() []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	return slices.Clone(f.calls)
}

func (f *fakeHomeVPN) failBegin(err error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.beginErr = err
}

func newHomeVPNBox(t *testing.T) (*setupBox, *fakeHomeVPN) {
	b, f := newSetupBox(t), &fakeHomeVPN{}
	b.deps.HomeVPN, b.deps.HomeVPNState = f, f
	b.uc = b.start()
	return b, f
}

// sampleIran makes the documentation's own range the one in Iran.
func (b *setupBox) sampleIran() {
	b.t.Helper()
	if _, _, err := b.uc.domesticSets(context.Background()); err != nil {
		b.t.Fatal(err)
	}
	b.uc.domesticPrefixes = []netip.Prefix{netip.MustParsePrefix("192.0.2.0/24")}
}

func (b *setupBox) withVPNServer() domain.SetupRequest {
	req := b.request()
	req.VPNServer = &domain.VPNServerRequest{On: true, Way: homevpn.WayPublicIP, Person: "Ali"}
	return req
}

func (b *setupBox) confirm() {
	b.t.Helper()
	b.until("waiting", inPhase(domain.SetupWaiting))
	if err := b.uc.ConfirmSetup(context.Background(), 0); err != nil {
		b.t.Fatal(err)
	}
}

func inState(s homevpn.HoldState) func(*domain.SetupRun) bool {
	return func(r *domain.SetupRun) bool { return r.VPNServer.State == s }
}

// A run from before the VPN server has no word about it, which means none.
func TestSetupRun_AnOlderRunHasNoVPNServer(t *testing.T) {
	b, f := newHomeVPNBox(t)
	old := `{"run":{"id":"r0","phase":"kept","setup":"two_lines","steps":[]},"marked":true}`
	if err := os.WriteFile(filepath.Join(b.uc.Paths.StateDir, "setup-run.json"), []byte(old), 0o600); err != nil {
		t.Fatal(err)
	}
	run, err := b.uc.SetupRun(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if run.ID != "r0" || run.Phase != domain.SetupKept || run.VPNServer != (homevpn.Hold{State: homevpn.HoldNone}) {
		t.Errorf("run = %+v", run)
	}
	b.uc.watchSetup(context.Background())
	if got := f.got(); len(got) != 0 {
		t.Errorf("an older run told the VPN server: %v", got)
	}
}

func TestSetup_TheVPNServerStartsOnceTheHomeIsKept(t *testing.T) {
	for name, keep := range map[string]func(*setupBox, *domain.SetupRun) error{
		"in the wizard": func(b *setupBox, _ *domain.SetupRun) error { return b.uc.ConfirmSetup(context.Background(), 0) },
		"by the link": func(b *setupBox, r *domain.SetupRun) error {
			return b.uc.ConfirmByToken(context.Background(), r.ConfirmToken)
		},
		"on another page": func(b *setupBox, _ *domain.SetupRun) error { return b.uc.Confirm(context.Background(), 0) },
		"by a gone client": func(b *setupBox, r *domain.SetupRun) error {
			// The browser leaves as soon as the yes is in.
			ctx, gone := context.WithCancel(context.Background())
			err := b.uc.Confirm(ctx, 0)
			gone()
			return err
		},
	} {
		t.Run(name, func(t *testing.T) {
			b, f := newHomeVPNBox(t)
			answer := b.apply(b.withVPNServer())
			if want := (homevpn.Hold{Way: homevpn.WayPublicIP, State: homevpn.HoldHeld}); answer.VPNServer != want {
				t.Fatalf("held as %+v", answer.VPNServer)
			}
			b.until("waiting", inPhase(domain.SetupWaiting))
			b.uc.watchSetup(context.Background())
			if got := f.got(); !slices.Equal(got, []string{"hold " + answer.ID}) {
				t.Fatalf("before the yes: %v", got)
			}
			if err := keep(b, answer); err != nil {
				t.Fatal(err)
			}
			b.uc.watchSetup(context.Background())
			_ = b.uc.ConfirmSetup(context.Background(), 0) // the second click of two
			if got := f.got(); !slices.Equal(got, []string{"hold " + answer.ID, "begin " + answer.ID}) {
				t.Errorf("after the yes: %v", got)
			}
			if run := b.run(); run.VPNServer.State != homevpn.HoldStarted || run.VPNServer.Way != homevpn.WayPublicIP {
				t.Errorf("run says %+v", run.VPNServer)
			}
		})
	}
}

func TestSetup_ARestartBetweenKeptAndBegunStartsItOnce(t *testing.T) {
	b, f := newHomeVPNBox(t)
	f.failBegin(errors.New("not up yet"))
	id := b.apply(b.withVPNServer()).ID
	b.confirm()
	if run := b.run(); run.Phase != domain.SetupKept || run.VPNServer.State != homevpn.HoldHeld {
		t.Fatalf("%s, %+v", run.Phase, run.VPNServer)
	}
	b.uc.watchSetup(context.Background())
	if n := len(f.got()); n != 3 {
		t.Fatalf("not asked again: %v", f.got())
	}

	ctx, stop := context.WithCancel(context.Background())
	defer stop()
	f.failBegin(nil)
	for range 3 {
		b.uc.stopSetupChecks()
		b.uc = b.start()
		b.uc.StartSetupWatch(ctx)
		b.until("started", inState(homevpn.HoldStarted))
		b.uc.watchSetup(ctx)
	}
	if got := f.got(); !slices.Equal(got, []string{"hold " + id, "begin " + id, "begin " + id, "begin " + id}) {
		t.Errorf("calls = %v, want one start after the two that failed", got)
	}
}

// It is asked every few seconds, for as long as another job takes.
func TestSetup_AVPNServerThatWaitsIsInTheLogOnce(t *testing.T) {
	log := logger.GetLogger()
	was := log.ReplaceHooks(logrus.LevelHooks{})
	defer log.ReplaceHooks(was)
	logs := logtest.NewLocal(log)
	said := func() (n int) {
		for _, e := range logs.AllEntries() {
			if strings.Contains(e.Message, "the VPN server didn't start yet") {
				n++
			}
		}
		return n
	}
	b, f := newHomeVPNBox(t)
	f.failBegin(homevpn.ErrBusy)
	b.apply(b.withVPNServer())
	b.confirm()
	watch := func() {
		for range 3 {
			b.uc.watchSetup(context.Background())
		}
	}
	watch()
	if n, asked := said(), len(f.got()); n != 1 || asked != 5 {
		t.Errorf("said %d times after %d calls", n, asked)
	}
	f.failBegin(errors.New("disk full"))
	watch()
	if n := said(); n != 2 {
		t.Errorf("another reason: said %d times in all", n)
	}
}

func TestSetup_ARestartWhileItWaitsKeepsTheVPNServerHeld(t *testing.T) {
	b, f := newHomeVPNBox(t)
	id := b.apply(b.withVPNServer()).ID
	b.until("waiting", inPhase(domain.SetupWaiting))
	b.uc.stopSetupChecks()
	b.uc = b.start()
	ctx, stop := context.WithCancel(context.Background())
	defer stop()
	b.uc.StartSetupWatch(ctx)
	b.confirm()
	b.until("started", inState(homevpn.HoldStarted))
	if got := f.got(); !slices.Equal(got, []string{"hold " + id, "begin " + id}) {
		t.Errorf("calls = %v", got)
	}
}

func TestSetup_TwoYesesAtOnceStartOneVPNServer(t *testing.T) {
	b, f := newHomeVPNBox(t)
	id := b.apply(b.withVPNServer()).ID
	b.until("waiting", inPhase(domain.SetupWaiting))
	var all sync.WaitGroup
	for range 8 {
		all.Go(func() {
			_ = b.uc.ConfirmSetup(context.Background(), 0)
			b.uc.watchSetup(context.Background())
		})
	}
	all.Wait()
	if got := f.got(); !slices.Equal(got, []string{"hold " + id, "begin " + id}) {
		t.Errorf("calls = %v", got)
	}
}

func TestSetup_AnUndoneSetupDropsTheVPNServer(t *testing.T) {
	ctx := context.Background()
	for name, undo := range map[string]func(*testing.T, *setupBox){
		"nobody came home": func(t *testing.T, b *setupBox) {
			b.apply(b.withVPNServer())
			b.until("waiting", inPhase(domain.SetupWaiting))
			if did, err := b.timer(time.Now().Add(185 * time.Second)); !did || err != nil {
				t.Fatalf("timer: %v %v", did, err)
			}
		},
		"nobody came home, and the panel was down": func(t *testing.T, b *setupBox) {
			b.apply(b.withVPNServer())
			b.until("waiting", inPhase(domain.SetupWaiting))
			b.uc.stopSetupChecks()
			if did, err := b.timer(time.Now().Add(185 * time.Second)); !did || err != nil {
				t.Fatalf("timer: %v %v", did, err)
			}
			b.uc = b.start()
			b.uc.resumeSetup(ctx)
		},
		"by hand": func(t *testing.T, b *setupBox) {
			b.apply(b.withVPNServer())
			b.until("waiting", inPhase(domain.SetupWaiting))
			if _, err := b.uc.UndoSetup(ctx); err != nil {
				t.Fatal(err)
			}
		},
		"by hand while it works": func(t *testing.T, b *setupBox) {
			reached := make(chan struct{})
			var once sync.Once
			b.uc.reconfigureWAN = func(ctx context.Context, _ string) error {
				once.Do(func() { close(reached) })
				<-ctx.Done()
				return ctx.Err()
			}
			b.apply(b.withVPNServer())
			<-reached
			if _, err := b.uc.UndoSetup(ctx); err != nil {
				t.Fatal(err)
			}
		},
		"a step failed": func(_ *testing.T, b *setupBox) {
			b.uc.reconfigureWAN = func(context.Context, string) error { return errors.New("no such port") }
			b.apply(b.withVPNServer())
		},
		"the panel died in the middle": func(t *testing.T, b *setupBox) {
			reached, goOn := b.pause()
			b.apply(b.withVPNServer())
			<-reached
			dir := t.TempDir()
			copyDir(t, b.deps.Paths.StateDir, dir)
			rows, _ := repository.CaptureInterfaceIntent(ctx, b.db)
			goOn()
			b.until("waiting", inPhase(domain.SetupWaiting))
			if err := b.uc.StopSetup(ctx); err != nil {
				t.Fatal(err)
			}
			copyDir(t, dir, b.deps.Paths.StateDir)
			if err := repository.RestoreInterfaceIntent(ctx, b.db, rows); err != nil {
				t.Fatal(err)
			}
			b.uc = b.start()
			b.uc.resumeSetup(ctx)
		},
	} {
		t.Run(name, func(t *testing.T) {
			b, f := newHomeVPNBox(t)
			undo(t, b)
			run := b.until("undone", inPhase(domain.SetupRolledBack))
			b.until("dropped", inState(homevpn.HoldDropped))
			b.uc.watchSetup(ctx)
			if got := f.got(); !slices.Equal(got, []string{"hold " + run.ID, "drop " + run.ID}) {
				t.Errorf("calls = %v", got)
			}
			if b.homeOnly() {
				t.Error("the panel's login stays closed")
			}
		})
	}
}

// The old settings didn't come back whole. The VPN server isn't for this home.
func TestSetup_ASetupThatFailedForGoodDropsTheVPNServer(t *testing.T) {
	b, f := newHomeVPNBox(t)
	b.uc.reconfigureWAN = func(context.Context, string) error { return errors.New("no such port") }
	b.uc.applier.Snap.RestoreLAN = func(context.Context, *domain.LANConfig) error { return errors.New("disk full") }
	id := b.apply(b.withVPNServer()).ID
	b.until("failed", inPhase(domain.SetupFailed))
	b.until("dropped", inState(homevpn.HoldDropped))
	if got := f.got(); !slices.Equal(got, []string{"hold " + id, "drop " + id}) {
		t.Errorf("calls = %v", got)
	}
}

func TestSetup_ANewSetupTakesOverFromOneThatNeverStarted(t *testing.T) {
	b, f := newHomeVPNBox(t)
	f.failBegin(errors.New("not up yet"))
	first := b.apply(b.withVPNServer()).ID
	b.confirm()
	next := b.withVPNServer()
	next.RequestID = "req-2"
	second := b.apply(next).ID
	b.until("waiting", inPhase(domain.SetupWaiting))
	want := []string{"hold " + first, "begin " + first, "begin " + first, "drop " + first, "hold " + second}
	if got := f.got(); !slices.Equal(got, want) {
		t.Fatalf("calls = %v, want %v", got, want)
	}
	f.failBegin(nil)
	b.confirm()
	if got := f.got(); !slices.Equal(got, append(want, "begin "+second)) {
		t.Errorf("calls = %v", got)
	}
}

// The start may just be on its way when somebody applies the next one.
func TestSetup_ANewSetupDoesNotDropAStartInProgress(t *testing.T) {
	b, f := newHomeVPNBox(t)
	ctx := context.Background()
	f.failBegin(errors.New("not up yet"))
	first := b.apply(b.withVPNServer()).ID
	b.confirm()
	gate := make(chan struct{})
	f.mu.Lock()
	f.beginErr, f.gate = nil, gate
	f.mu.Unlock()
	watched := make(chan struct{})
	go func() {
		defer close(watched)
		b.uc.watchSetup(ctx)
	}()
	b.until("starting", func(*domain.SetupRun) bool { return len(f.got()) == 3 })

	next := b.withVPNServer()
	next.RequestID = "req-2"
	applied := make(chan error, 1)
	go func() {
		_, _, err := b.uc.ApplySetup(ctx, next)
		applied <- err
	}()
	time.Sleep(100 * time.Millisecond) // it has come as far as it can
	close(gate)
	<-watched
	if err := <-applied; err != nil {
		t.Fatal(err)
	}
	second := b.until("waiting", inPhase(domain.SetupWaiting)).ID
	want := []string{"hold " + first, "begin " + first, "begin " + first, "hold " + second}
	if got := f.got(); !slices.Equal(got, want) {
		t.Errorf("calls = %v, want %v", got, want)
	}
}

// Without the VPN server's word nothing may change: the page still has the form open.
func TestSetup_AVPNServerThatSaysNoStopsTheSetup(t *testing.T) {
	b, f := newHomeVPNBox(t)
	ctx := context.Background()
	f.holdErr = homevpn.ErrBusy
	if _, run, err := b.uc.ApplySetup(ctx, b.withVPNServer()); !errors.Is(err, homevpn.ErrBusy) || run != nil {
		t.Fatalf("%+v %v", run, err)
	}
	if m, _ := system.ReadMarker(b.deps.Paths); m != nil || b.run().Phase != domain.SetupIdle || b.row("home0").Role != domain.RoleUnassigned {
		t.Errorf("it started all the same: %+v %s", m, b.run().Phase)
	}
	f.holdErr = nil
	b.apply(b.withVPNServer())
	b.until("waiting", inPhase(domain.SetupWaiting))

	none := newSetupBox(t)
	if _, run, err := none.uc.ApplySetup(ctx, none.withVPNServer()); !errors.Is(err, homevpn.ErrNotReady) || run != nil {
		t.Errorf("without a VPN server in this panel: %+v %v", run, err)
	}
}

func TestSetup_TheVPSLoginGoesNowhereElse(t *testing.T) {
	b, f := newHomeVPNBox(t)
	b.sampleIran()
	req := b.request()
	req.VPNServer = &domain.VPNServerRequest{On: true, Way: homevpn.WayVPS, Person: "Ali",
		VPS: &homevpn.VPSRequest{Address: "192.0.2.45", SSHPort: 22, User: "root", LoginID: loginID}}
	answer := b.apply(req)
	// The job has the login from here on. Asking for it again would stop the setup.
	run := b.until("the end of the work", func(r *domain.SetupRun) bool { return r.Phase != domain.SetupApplying })
	if run.Phase != domain.SetupWaiting {
		t.Fatalf("%s: %+v", run.Phase, run.Error)
	}
	if f.asked == nil || f.asked.VPS.LoginID != loginID {
		t.Fatalf("the job got %+v", f.asked)
	}
	var records []domain.ApplyRecord
	b.db.Find(&records)
	seen := map[string]any{"answer": answer, "run": run, "records": records}
	entries, _ := os.ReadDir(b.deps.Paths.StateDir)
	for _, e := range entries {
		body, _ := os.ReadFile(filepath.Join(b.deps.Paths.StateDir, e.Name()))
		seen[e.Name()] = string(body)
	}
	if _, ok := seen["setup-run.json"]; !ok || len(records) == 0 {
		t.Fatal("the test looked at nothing")
	}
	for where, v := range seen {
		if text, _ := json.Marshal(v); strings.Contains(string(text), loginID) {
			t.Errorf("the login is in the %s", where)
		}
	}
}

func TestPlanSetup_WhatItSaysAboutTheVPNServer(t *testing.T) {
	b, f := newHomeVPNBox(t)
	b.sampleIran()
	vps := func(address, login string) *domain.VPNServerRequest {
		return &domain.VPNServerRequest{On: true, Way: homevpn.WayVPS, Person: "Ali",
			VPS: &homevpn.VPSRequest{Address: address, SSHPort: 22, User: "root", LoginID: login}}
	}
	publicIP := &domain.VPNServerRequest{On: true, Way: homevpn.WayPublicIP, Person: "Ali"}
	starlinkOnly := func(r *domain.SetupRequest) { r.Setup, r.Domestic = domain.SetupStarlinkOnly, nil }
	for name, c := range map[string]struct {
		now    *domain.VPNServerRequest
		ask    *domain.VPNServerRequest
		change func(*domain.SetupRequest)
		want   string
		holds  *domain.VPNServerRequest
	}{
		"nothing asked":              {},
		"nothing asked, one runs":    {now: publicIP},
		"off, and none runs":         {ask: &domain.VPNServerRequest{}},
		"off, and it is off already": {ask: &domain.VPNServerRequest{}, now: &domain.VPNServerRequest{Way: homevpn.WayPublicIP}},
		"off":                        {ask: &domain.VPNServerRequest{}, now: publicIP, holds: &domain.VPNServerRequest{}},
		"public IP":                  {ask: publicIP, holds: publicIP},
		"no person":                  {ask: &domain.VPNServerRequest{On: true, Way: homevpn.WayPublicIP}, want: "reject vpn_server.person Type a name for the first person."},
		"not a name": {ask: &domain.VPNServerRequest{On: true, Way: homevpn.WayPublicIP, Person: "Ali", Host: "home"},
			want: "reject vpn_server.host This is not a domain name."},
		"a VPS":           {ask: vps("192.0.2.45", loginID), holds: vps("192.0.2.45", loginID)},
		"a VPS elsewhere": {ask: vps("203.0.113.9", loginID), want: "reject vpn_server.vps.address This address is not in Iran. The VPS needs an address there."},
		"login forgotten": {ask: vps("192.0.2.45", "gone"), want: "reject vpn_server.vps.login_id Sign in to the VPS again."},
		"another way": {ask: vps("192.0.2.45", loginID), now: publicIP, holds: vps("192.0.2.45", loginID),
			want: "warn vpn_server.way Everyone needs a new QR code after this."},
		"only Starlink": {change: starlinkOnly},
		"only Starlink, asked for one": {change: starlinkOnly, ask: publicIP,
			want: "reject vpn_server A VPN server needs a home internet line."},
		"only Starlink from now on": {change: starlinkOnly, now: publicIP, holds: &domain.VPNServerRequest{},
			want: "warn vpn_server Without a home internet line the VPN server is turned off. People stay saved."},
		"only Starlink, turned off long ago": {change: starlinkOnly, now: &domain.VPNServerRequest{Way: homevpn.WayPublicIP}},
	} {
		f.now = c.now
		req := b.request()
		req.VPNServer = c.ask
		if c.change != nil {
			c.change(&req)
		}
		view, err := b.uc.PlanSetup(context.Background(), req)
		if err != nil {
			t.Fatal(err)
		}
		var said []string
		for _, v := range view.Verdicts {
			if v.Rule == homevpn.Rule {
				said = append(said, string(v.Level)+" "+v.Field+" "+v.Message)
			}
		}
		if got := strings.Join(said, "; "); got != c.want {
			t.Errorf("%s: said %q, want %q", name, got, c.want)
		}
		d, err := b.uc.draftSetup(context.Background(), req)
		if err != nil {
			t.Fatal(err)
		}
		if domain.Rejected(d.verdicts) {
			continue // never gets to an apply
		}
		if !reflectEqual(d.vpnServer, c.holds) {
			t.Errorf("%s: the job would get %+v, want %+v", name, d.vpnServer, c.holds)
		}
	}
	if got := f.got(); len(got) != 0 {
		t.Errorf("a plan told the job: %v", got)
	}
}

// Somebody only changes the Wi-Fi password. The VPN server has nothing to do.
func TestSetup_NothingNewLeavesTheVPNServerAlone(t *testing.T) {
	b, f := newHomeVPNBox(t)
	b.sampleIran()
	b.apply(b.request())
	b.confirm()

	publicIP := domain.VPNServerRequest{On: true, Way: homevpn.WayPublicIP, Person: "Ali", Host: "vpn.example.org", Port: 443, Site: "site.example.org"}
	onVPS := domain.VPNServerRequest{On: true, Way: homevpn.WayVPS, Person: "Ali", Port: 443,
		VPS: &homevpn.VPSRequest{Address: "192.0.2.45", SSHPort: 22, User: "root"}}
	vps := func(address, login string) func(*domain.SetupRequest) {
		return func(r *domain.SetupRequest) {
			r.VPNServer.VPS = &homevpn.VPSRequest{Address: address, SSHPort: 22, User: "root", LoginID: login}
		}
	}
	otherLine := func(r *domain.SetupRequest) {
		r.Domestic.InterfaceID, r.Starlink.InterfaceID = b.ids["star0"], b.ids["home0"]
	}
	for name, c := range map[string]struct {
		now    domain.VPNServerRequest
		change func(*domain.SetupRequest)
		broken bool
		starts bool
	}{
		"public IP":          {now: publicIP},
		"a VPS":              {now: onVPS},
		"the Wi-Fi password": {now: publicIP, change: func(r *domain.SetupRequest) { r.Wifi.PSK = "another password" }},
		"the Starlink line": {now: publicIP, change: func(r *domain.SetupRequest) {
			r.Starlink.InterfaceID = b.ids["lan2"]
			r.Home.InterfaceIDs = r.Home.InterfaceIDs[:1]
		}},
		"any port will do":             {now: publicIP, change: func(r *domain.SetupRequest) { r.VPNServer.Port = 0 }},
		"the same name in capitals":    {now: publicIP, change: func(r *domain.SetupRequest) { r.VPNServer.Host = "VPN.example.org" }},
		"another home line, for a VPS": {now: onVPS, change: otherLine},

		"another home line":   {now: publicIP, change: otherLine, starts: true},
		"another way":         {now: publicIP, change: func(r *domain.SetupRequest) { ask := onVPS; r.VPNServer = &ask; vps("192.0.2.45", loginID)(r) }, starts: true},
		"another name":        {now: publicIP, change: func(r *domain.SetupRequest) { r.VPNServer.Host = "" }, starts: true},
		"another port":        {now: publicIP, change: func(r *domain.SetupRequest) { r.VPNServer.Port = 8443 }, starts: true},
		"another site":        {now: publicIP, change: func(r *domain.SetupRequest) { r.VPNServer.Site = "" }, starts: true},
		"another person":      {now: publicIP, change: func(r *domain.SetupRequest) { r.VPNServer.Person = "Sara" }, starts: true},
		"another VPS":         {now: onVPS, change: vps("192.0.2.46", loginID), starts: true},
		"a new login":         {now: onVPS, change: vps("192.0.2.45", loginID), starts: true},
		"the last job failed": {now: publicIP, broken: true, starts: true},
		"it is off":           {now: domain.VPNServerRequest{Way: homevpn.WayPublicIP, Person: "Ali", Port: 443}, change: func(r *domain.SetupRequest) { r.VPNServer.On = true }, starts: true},
	} {
		now, ask := c.now, c.now
		f.mu.Lock()
		f.now, f.broken = &now, c.broken
		f.installed = "192.0.2.45"
		f.mu.Unlock()
		req := b.request()
		req.VPNServer = &ask
		if c.change != nil {
			c.change(&req)
		}
		d, err := b.uc.draftSetup(context.Background(), req)
		if err != nil {
			t.Fatal(err)
		}
		if v := d.refused(); v != nil {
			t.Errorf("%s: %+v", name, v)
		}
		if got := d.vpnServer != nil; got != c.starts {
			t.Errorf("%s: a job: %v, want %v", name, got, c.starts)
		}
	}

	f.mu.Lock()
	f.now, f.broken = &publicIP, false
	f.mu.Unlock()
	again := b.request()
	again.RequestID, again.Wifi.PSK, again.VPNServer = "req-2", "another password", &publicIP
	if run := b.apply(again); run.VPNServer.State != homevpn.HoldNone && run.VPNServer.State != "" {
		t.Errorf("the run says %+v", run.VPNServer)
	}
	b.confirm()
	b.uc.watchSetup(context.Background())
	if got := f.got(); len(got) != 0 {
		t.Errorf("the VPN server was told %v", got)
	}
}

func TestSetup_OnlyStarlinkLaterTurnsTheVPNServerOff(t *testing.T) {
	b, f := newHomeVPNBox(t)
	f.now = &domain.VPNServerRequest{On: true, Way: homevpn.WayPublicIP, Person: "Ali"}
	req := b.request()
	req.Setup, req.Domestic = domain.SetupStarlinkOnly, nil
	id := b.apply(req).ID
	b.until("waiting", inPhase(domain.SetupWaiting))
	if got := f.got(); !slices.Equal(got, []string{"hold " + id}) || f.asked == nil || f.asked.On {
		t.Fatalf("calls %v, asked %+v", got, f.asked)
	}
	b.confirm()
	if got := f.got(); !slices.Equal(got, []string{"hold " + id, "begin " + id}) {
		t.Errorf("calls = %v", got)
	}
}

func TestCurrentSetup_HasTheVPNServerWithoutItsLogin(t *testing.T) {
	b, f := newHomeVPNBox(t)
	if cur, err := b.uc.CurrentSetup(context.Background()); err != nil || cur.VPNServer != nil {
		t.Fatalf("none is set up: %+v %v", cur, err)
	}
	f.now = &domain.VPNServerRequest{On: true, Way: homevpn.WayVPS, Person: "Ali",
		VPS: &homevpn.VPSRequest{Address: "192.0.2.45", SSHPort: 22, User: "root", LoginID: loginID}}
	cur, err := b.uc.CurrentSetup(context.Background())
	if err != nil || cur.VPNServer == nil || cur.VPNServer.VPS.Address != "192.0.2.45" || cur.VPNServer.Person != "Ali" {
		t.Fatalf("%+v %v", cur, err)
	}
	if cur.VPNServer.VPS.LoginID != "" || f.now.VPS.LoginID != loginID {
		t.Error("the login goes to the page, or was wiped where it belongs")
	}
}
