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
	"sync/atomic"
	"testing"
	"time"

	"github.com/nasnet-community/nasnet-panel-linux/internal/network/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/network/repository"
	"github.com/nasnet-community/nasnet-panel-linux/internal/network/system"
)

// pause stops the work in the middle until the test lets it go on.
func (b *setupBox) pause() (reached <-chan struct{}, goOn func()) {
	at, on := make(chan struct{}), make(chan struct{})
	var once, let sync.Once
	b.uc.reconfigureWAN = func(context.Context, string) error {
		once.Do(func() { close(at) })
		<-on
		return nil
	}
	goOn = func() { let.Do(func() { close(on) }) }
	b.t.Cleanup(goOn)
	return at, goOn
}

// dnsmasq can't bind an address the bridge doesn't have yet, and the bridge keeps
// its old one until networkd is done.
func TestSetup_ANewHomeAddressIsThereBeforeDNSStarts(t *testing.T) {
	b := newSetupBox(t)
	b.program("systemctl", "UNITS=\""+b.dir+"/units\"\n"+`if [ "$1 $2" = "restart dnsmasq" ]; then
  while read -r l; do case "$l" in listen-address=*) want="${l#*=}";; esac; done < "`+b.deps.Paths.DNSMasqConf+`"
  read -r have < "`+b.home.kernel+`"
  [ "$want" = "${have%/*}" ] || { echo "no $want here, only $have"; exit 1; }
fi
`+systemctlBody)
	b.apply(b.request())
	b.until("the first setup", inPhase(domain.SetupWaiting))
	if err := b.uc.ConfirmSetup(context.Background(), 0); err != nil {
		t.Fatal(err)
	}

	b.home.mu.Lock()
	b.home.takes = 300 * time.Millisecond
	b.home.mu.Unlock()
	next := b.request()
	next.RequestID, next.Home.CIDR = "req-2", "192.168.50.1/24"
	b.apply(next)
	run := b.until("the second setup", func(r *domain.SetupRun) bool { return r.Phase != domain.SetupApplying })
	if run.Phase != domain.SetupWaiting {
		t.Fatalf("%s: %+v\n%s", run.Phase, run.Error, b.calls())
	}
	if _, err := b.uc.UndoSetup(context.Background()); err != nil {
		t.Fatal(err)
	}
	if got, _ := os.ReadFile(b.home.kernel); string(got) != "10.77.0.1/24\n" || !b.running("dnsmasq") {
		t.Errorf("after the undo lan0 has %q, dnsmasq runs: %v", got, b.running("dnsmasq"))
	}
}

// The link is out before the work is done. Opening it early says nothing about
// the new network.
func TestSetup_CantBeKeptWhileItWorks(t *testing.T) {
	for name, keep := range map[string]func(*networkUsecase, *domain.SetupRun) error{
		"by the link": func(u *networkUsecase, r *domain.SetupRun) error {
			return u.ConfirmByToken(context.Background(), r.ConfirmToken)
		},
		"by the wizard":     func(u *networkUsecase, _ *domain.SetupRun) error { return u.ConfirmSetup(context.Background(), 0) },
		"by the older page": func(u *networkUsecase, _ *domain.SetupRun) error { return u.Confirm(context.Background(), 0) },
		"by its number":     func(u *networkUsecase, _ *domain.SetupRun) error { return u.Confirm(context.Background(), 1) },
	} {
		t.Run(name, func(t *testing.T) {
			b := newSetupBox(t)
			reached, goOn := b.pause()
			answer := b.apply(b.request())
			<-reached
			early := make(chan error, 1)
			go func() { early <- keep(b.uc, answer) }()
			time.Sleep(50 * time.Millisecond)
			goOn()
			if err := <-early; err == nil {
				t.Error("kept before the network had switched")
			}
			run := b.until("the end of the work", func(r *domain.SetupRun) bool { return r.Phase != domain.SetupApplying })
			if m, _ := system.ReadMarker(b.deps.Paths); m == nil || run.Phase != domain.SetupWaiting {
				t.Fatalf("phase %s, marker %+v: nothing would undo it", run.Phase, m)
			}
			if err := b.uc.ConfirmByToken(context.Background(), answer.ConfirmToken); err != nil {
				t.Errorf("the link doesn't work after the work: %v", err)
			}
		})
	}
}

// After a power cut the timer and the panel start together, and the timer can
// get there first.
func TestSetup_TheTimerUndoesItWhileThePanelStarts(t *testing.T) {
	b := newSetupBox(t)
	ctx := context.Background()
	reached, goOn := b.pause()
	b.apply(b.request())
	<-reached
	dir := t.TempDir()
	copyDir(t, b.deps.Paths.StateDir, dir)
	rows, _ := repository.CaptureInterfaceIntent(ctx, b.db)
	goOn()
	b.until("waiting", inPhase(domain.SetupWaiting))
	if err := b.uc.StopSetup(context.Background()); err != nil { // or it writes over the copy
		t.Fatal(err)
	}
	copyDir(t, dir, b.deps.Paths.StateDir)
	if err := repository.RestoreInterfaceIntent(ctx, b.db, rows); err != nil {
		t.Fatal(err)
	}

	m, err := system.ReadMarker(b.deps.Paths)
	if err != nil || m == nil {
		t.Fatalf("marker %+v %v", m, err)
	}
	unlock, err := system.TryNetworkLock(b.deps.Paths)
	if err != nil {
		t.Fatal(err)
	}
	b.uc = b.start()
	panel, stop := context.WithCancel(ctx)
	defer stop()
	b.uc.StartSetupWatch(panel)
	time.Sleep(50 * time.Millisecond) // the panel waits for the timer now
	if err := system.DeleteMarker(b.deps.Paths); err != nil {
		t.Fatal(err)
	}
	if err := b.deps.ApplyRepo.SetPhase(ctx, m.PlanID, domain.PhaseRolledBack, "confirm window expired"); err != nil {
		t.Fatal(err)
	}
	unlock()

	run := b.until("undone", func(r *domain.SetupRun) bool { return r.Phase == domain.SetupRolledBack })
	if run.UndoReason != domain.UndoStepFailed || run.Error == nil {
		t.Errorf("run = %+v", run)
	}
	again := b.request()
	again.RequestID = "req-2"
	if _, run, err := b.uc.ApplySetup(ctx, again); err != nil || run == nil {
		t.Errorf("a new setup can't start: %v", err)
	}
}

// leaveApplying is the file a panel left that died before it could write the end.
func (b *setupBox) leaveApplying() {
	b.uc.setup.mu.Lock()
	defer b.uc.setup.mu.Unlock()
	b.uc.setup.saved.Run.Phase = domain.SetupApplying
}

func TestSetup_AHalfDoneRunEndsLikeItsChange(t *testing.T) {
	for _, c := range []struct {
		phase domain.ApplyPhase
		why   string
		want  domain.SetupPhase
	}{
		{domain.PhaseRolledBack, "", domain.SetupRolledBack},
		{domain.PhasePlanned, "", domain.SetupRolledBack}, // the power went before the timer's note
		{domain.PhaseFailed, "op: no such port", domain.SetupRolledBack},
		{domain.PhaseFailed, "restore failed 3 times, giving up: disk full", domain.SetupFailed},
		{domain.PhaseConfirmed, "", domain.SetupKept},
	} {
		b := newSetupBox(t)
		ctx := context.Background()
		b.apply(b.request())
		b.vpnOn(domain.NasNetProfileName)
		if err := b.uc.StopSetup(ctx); err != nil {
			t.Fatal(err)
		}
		b.leaveApplying()
		if run := b.run(); run.Phase != domain.SetupApplying {
			t.Errorf("%s: over while its change still waits: %s", c.phase, run.Phase)
		}
		if err := b.deps.ApplyRepo.SetPhase(ctx, 1, c.phase, c.why); err != nil {
			t.Fatal(err)
		}
		if err := system.DeleteMarker(b.deps.Paths); err != nil {
			t.Fatal(err)
		}
		if run := b.run(); run.Phase != c.want {
			t.Errorf("%s %q: %s, want %s", c.phase, c.why, run.Phase, c.want)
		}
	}
}

func TestSetup_AHalfDoneRunCanBeUndoneByHand(t *testing.T) {
	b := newSetupBox(t)
	ctx := context.Background()
	b.apply(b.request())
	b.vpnOn(domain.NasNetProfileName)
	if err := b.uc.StopSetup(ctx); err != nil {
		t.Fatal(err)
	}
	b.leaveApplying()
	run, err := b.uc.UndoSetup(ctx)
	if err != nil || run.Phase != domain.SetupRolledBack {
		t.Fatalf("run = %+v %v", run, err)
	}
	if b.row("home0").Role != domain.RoleUnassigned {
		t.Error("home0 kept its new job")
	}
}

// Before the first change there is no marker, and that is no reason to end it.
func TestSetup_AWorkingRunIsLeftAlone(t *testing.T) {
	b := newSetupBox(t)
	b.uc.setup.mu.Lock()
	b.uc.setup.loaded, b.uc.setup.done = true, make(chan struct{})
	b.uc.setup.saved = savedSetup{Run: domain.SetupRun{ID: "now", Phase: domain.SetupApplying}}
	b.uc.setup.mu.Unlock()
	if run := b.run(); run.Phase != domain.SetupApplying {
		t.Errorf("phase = %s", run.Phase)
	}
	close(b.uc.setup.done)
	if run := b.run(); run.Phase != domain.SetupRolledBack {
		t.Errorf("phase = %s once nobody works on it", run.Phase)
	}
}

func (b *setupBox) ownVPN(name, endpoint string) uint {
	b.t.Helper()
	p, err := b.uc.CreateVPNProfile(context.Background(), CreateVPNProfileRequest{Name: name, Raw: ownVPN(endpoint)})
	if err != nil {
		b.t.Fatal(err)
	}
	return p.ID
}

// chooseVPN is the VPN page: on, and kept.
func (b *setupBox) chooseVPN(id uint) {
	b.t.Helper()
	ctx := context.Background()
	vs, view, err := b.uc.EnableVPNProfile(ctx, id, "")
	if err != nil || view == nil {
		b.t.Fatalf("enable: %+v %v", vs, err)
	}
	if err := b.uc.Confirm(ctx, view.PlanID); err != nil {
		b.t.Fatal(err)
	}
}

// The setup and the NasNet loop both bring the VPN up. Whoever comes second finds
// it on, and that is nothing to complain about.
func TestSetup_TheVPNIsAlreadyOnForTheSecondOne(t *testing.T) {
	b := newSetupBox(t)
	ctx := context.Background()
	b.apply(b.request())
	b.vpnOn(domain.NasNetProfileName)
	if err := b.uc.ConfirmSetup(ctx, 0); err != nil {
		t.Fatal(err)
	}
	if err := b.uc.StopSetup(ctx); err != nil {
		t.Fatal(err)
	}
	p, err := b.uc.nasnetProfile(ctx)
	if err != nil {
		t.Fatal(err)
	}
	st, err := b.deps.NasNetRepo.Get(ctx)
	if err != nil {
		t.Fatal(err)
	}
	st.EnableWhenReady = true
	if err := errors.Join(b.deps.NasNetRepo.Save(ctx, st), b.deps.VPNRepo.SetEnabled(ctx, p.ID, false)); err != nil {
		t.Fatal(err)
	}

	b.uc.planMu.Lock() // both get as far as the lock
	both := make(chan error, 2)
	for range 2 {
		go func() { both <- b.uc.turnOnWaitingNasNet(ctx) }()
	}
	time.Sleep(200 * time.Millisecond)
	b.uc.planMu.Unlock()
	for range 2 {
		if err := <-both; err != nil {
			t.Error(err)
		}
	}
	if got := b.enabledVPNs(); !slices.Equal(got, []string{domain.NasNetProfileName}) {
		t.Errorf("on: %v", got)
	}
}

func TestSetup_ALateNasNetLeavesTheVPNYouChoseAlone(t *testing.T) {
	b := newSetupBox(t)
	ctx := context.Background()
	b.api.err = errors.New("no way out")
	b.apply(b.request())
	b.until("NasNet failed", func(r *domain.SetupRun) bool { return r.VPN.State == domain.SetupVPNFailed })
	if err := b.uc.ConfirmSetup(ctx, 0); err != nil {
		t.Fatal(err)
	}
	b.chooseVPN(b.ownVPN("Mine", "own.example.net:51820"))

	b.api.err = nil
	if _, err := b.uc.ClaimNasNetVPNNow(ctx); err != nil {
		t.Fatal(err)
	}
	_ = b.uc.turnOnWaitingNasNet(ctx)
	if on := b.enabledVPNs(); !slices.Equal(on, []string{"Mine"}) {
		t.Errorf("on = %v, want the one that was chosen", on)
	}
}

// hiddenName is a server whose name can't be looked up for a while.
type hiddenName struct {
	hostDoH
	name   string
	hidden atomic.Bool
}

func (h *hiddenName) Resolve(ctx context.Context, host string) (netip.Addr, error) {
	if host == h.name && h.hidden.Load() {
		return netip.Addr{}, errors.New("no answer")
	}
	return h.hostDoH.Resolve(ctx, host)
}

func TestSetup_AVPNFoundLateLeavesTheOneYouChoseAlone(t *testing.T) {
	b := newSetupBox(t)
	ctx := context.Background()
	names := &hiddenName{hostDoH: hostDoH{"own.example.net": "192.0.2.9", "mine.example.net": "192.0.2.7"}, name: "own.example.net"}
	names.hidden.Store(true)
	b.uc.DoH = names
	req := b.request()
	req.VPN = domain.SetupVPN{Source: domain.VPNSourceOwn, Name: "Office", Text: ownVPN("own.example.net:51820")}
	b.apply(req)
	b.until("the server not found", func(r *domain.SetupRun) bool { return r.VPN.State == domain.SetupVPNFailed })
	if err := b.uc.ConfirmSetup(ctx, 0); err != nil {
		t.Fatal(err)
	}
	b.chooseVPN(b.ownVPN("Mine", "mine.example.net:51820"))
	names.hidden.Store(false)
	time.Sleep(100 * time.Millisecond)
	if on := b.enabledVPNs(); !slices.Equal(on, []string{"Mine"}) {
		t.Errorf("on = %v, want the one that was chosen", on)
	}
}

// A choice that was undone was no choice.
func TestSetup_AnUndoneChoiceStillWaitsForNasNet(t *testing.T) {
	b := newSetupBox(t)
	ctx := context.Background()
	b.api.err = errors.New("no way out")
	b.apply(b.request())
	b.until("NasNet failed", func(r *domain.SetupRun) bool { return r.VPN.State == domain.SetupVPNFailed })
	if err := b.uc.ConfirmSetup(ctx, 0); err != nil {
		t.Fatal(err)
	}
	if _, view, err := b.uc.EnableVPNProfile(ctx, b.ownVPN("Mine", "own.example.net:51820"), ""); err != nil || view == nil {
		t.Fatal(err)
	}
	if err := b.uc.Rollback(ctx); err != nil {
		t.Fatal(err)
	}
	b.api.err = nil
	if _, err := b.uc.ClaimNasNetVPNNow(ctx); err != nil {
		t.Fatal(err)
	}
	if err := b.uc.turnOnWaitingNasNet(ctx); err != nil {
		t.Fatal(err)
	}
	if on := b.enabledVPNs(); !slices.Equal(on, []string{domain.NasNetProfileName}) {
		t.Errorf("on = %v", on)
	}
}

type cutVPNRepo struct {
	repository.VPNRepository
	stored func()
}

func (r *cutVPNRepo) Create(ctx context.Context, p *domain.VPNProfile) error {
	defer r.stored()
	return r.VPNRepository.Create(ctx, p)
}

// An undo right as the VPN arrives must find it, or it stays in the list.
func TestNasNet_AnAnswerIsNotedInFull(t *testing.T) {
	b := newSetupBox(t)
	ctx, stop := context.WithCancel(context.Background())
	defer stop()
	b.uc.VPNRepo = &cutVPNRepo{VPNRepository: b.deps.VPNRepo, stored: stop}
	_, _ = b.uc.ClaimNasNetVPNNow(ctx)
	all, err := b.deps.VPNRepo.List(context.Background())
	if err != nil || len(all) != 1 {
		t.Fatalf("%+v %v", all, err)
	}
	if st, err := b.deps.NasNetRepo.Get(context.Background()); err != nil || st.ProfileID != all[0].ID {
		t.Errorf("nobody knows whose it is: %+v %v", st, err)
	}
}

// lateRepo runs something right before the last note of an apply.
type lateRepo struct {
	repository.ApplyRepository
	last func()
}

func (r *lateRepo) SetPhase(ctx context.Context, id uint, phase domain.ApplyPhase, msg string) error {
	if phase == domain.PhaseApplied && r.last != nil {
		r.last()
	}
	return r.ApplyRepository.SetPhase(ctx, id, phase, msg)
}

func TestSetup_UndoneByHandAtTheVeryEnd(t *testing.T) {
	b := newSetupBox(t)
	reached, goOn := make(chan struct{}), make(chan struct{})
	b.uc.applier.Repo = &lateRepo{ApplyRepository: b.deps.ApplyRepo, last: func() { close(reached); <-goOn }}
	b.apply(b.request())
	<-reached
	type answer struct {
		run *domain.SetupRun
		err error
	}
	undone := make(chan answer, 1)
	go func() {
		run, err := b.uc.UndoSetup(context.Background())
		undone <- answer{run, err}
	}()
	for {
		b.uc.setup.mu.Lock()
		asked := b.uc.setup.undoing
		b.uc.setup.mu.Unlock()
		if asked {
			break
		}
		time.Sleep(time.Millisecond)
	}
	time.Sleep(10 * time.Millisecond)
	close(goOn)
	got := <-undone
	if got.err != nil || got.run.Phase != domain.SetupRolledBack || got.run.UndoReason != domain.UndoByHand {
		t.Errorf("run = %+v %v", got.run, got.err)
	}
	if r := b.row("home0").Role; r != domain.RoleUnassigned {
		t.Errorf("home0 is still %s", r)
	}
	if m, _ := system.ReadMarker(b.deps.Paths); m != nil {
		t.Errorf("still armed: %+v", m)
	}
}

// The first try to put things back can fail. A second click has to try again.
func TestSetup_UndoTriesAgainWhatDidntComeBack(t *testing.T) {
	b := newSetupBox(t)
	put, broken := b.uc.applier.Snap.RestoreLAN, true
	b.uc.applier.Snap.RestoreLAN = func(ctx context.Context, c *domain.LANConfig) error {
		if broken {
			return errors.New("disk full")
		}
		return put(ctx, c)
	}
	b.uc.reconfigureWAN = func(context.Context, string) error { return errors.New("no such port") }
	b.apply(b.request())
	b.until("failed", inPhase(domain.SetupFailed))
	broken = false
	run, err := b.uc.UndoSetup(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if run.Phase != domain.SetupRolledBack || run.UndoReason != domain.UndoByHand || run.Error != nil {
		t.Errorf("run = %+v, error %+v", run, run.Error)
	}
	if m, _ := system.ReadMarker(b.deps.Paths); m != nil || b.row("home0").Role != domain.RoleUnassigned {
		t.Errorf("marker %+v, home0 %s", m, b.row("home0").Role)
	}
}

// The page counts down from the server's answer, on whatever clock it has.
func TestSetup_TheTimeLeftSurvivesAClockStepAndARestart(t *testing.T) {
	b := newSetupBox(t)
	ctx := context.Background()
	clock := newBoxClock()
	b.uc.applier.Clock = clock.now
	answer := b.apply(b.request())
	run := b.vpnOn(domain.NasNetProfileName)
	if run.SecondsLeft == nil || *run.SecondsLeft != 180 {
		t.Fatalf("seconds left = %v", run.SecondsLeft)
	}
	clock.pass(time.Minute)
	clock.step(365 * 24 * time.Hour)
	run = b.run()
	if *run.SecondsLeft != 120 || *run.DeadlineUnix != clock.now().Wall.Add(2*time.Minute).Unix() {
		t.Errorf("after the step: %d left, end %d", *run.SecondsLeft, *run.DeadlineUnix)
	}
	if st, err := b.uc.State(ctx); err != nil || st.ConfirmSecondsLeft != 120 || st.ConfirmDeadlineUnix != *run.DeadlineUnix {
		t.Errorf("the network page: %+v %v", st, err)
	}

	if err := b.uc.StopSetup(ctx); err != nil {
		t.Fatal(err)
	}
	clock.restart(50 * time.Second)
	b.uc = b.start()
	b.uc.applier.Clock = clock.now
	panel, stop := context.WithCancel(ctx)
	defer stop()
	b.uc.StartSetupWatch(panel)
	if err := b.uc.PanelAnswers(ctx); err != nil {
		t.Fatal(err)
	}
	if run = b.run(); run.Phase != domain.SetupWaiting || *run.SecondsLeft != 180 {
		t.Fatalf("after the restart: %s, %v left", run.Phase, *run.SecondsLeft)
	}
	if err := b.uc.ConfirmByToken(ctx, answer.ConfirmToken); err != nil {
		t.Fatal(err)
	}
	if run = b.run(); run.Phase != domain.SetupKept || run.SecondsLeft != nil || run.DeadlineUnix != nil {
		t.Errorf("run = %+v", run)
	}
}

// The timer takes the marker away first and notes it after. The power can go in
// between.
func TestSetup_UndoneButNeverNoted(t *testing.T) {
	b := newSetupBox(t)
	b.apply(b.request())
	b.vpnOn(domain.NasNetProfileName)
	unlock, err := system.TryNetworkLock(b.deps.Paths)
	if err != nil {
		t.Fatal(err)
	}
	if err := system.DeleteMarker(b.deps.Paths); err != nil {
		t.Fatal(err)
	}
	if run := b.run(); run.Phase != domain.SetupWaiting || *run.SecondsLeft != 0 {
		t.Errorf("settled while the timer still works: %s", run.Phase)
	}
	unlock()
	if run := b.run(); run.Phase != domain.SetupRolledBack || run.UndoReason != domain.UndoNotOpened {
		t.Errorf("run = %+v", run)
	}
}

// A dead line is looked at every two seconds. The disk only hears about news.
func TestSetup_ADeadLineDoesntWearTheDisk(t *testing.T) {
	b := newSetupBox(t)
	b.deps.Prober.(*lineProber).dead["home0"] = true
	b.apply(b.request())
	b.until("a dead line", func(r *domain.SetupRun) bool { return stepOf(r, domain.StepDomestic).State == domain.StepFailed })
	b.vpnOn(domain.NasNetProfileName)
	file := filepath.Join(b.deps.Paths.StateDir, "setup-run.json")
	before, err := os.Stat(file)
	if err != nil {
		t.Fatal(err)
	}
	time.Sleep(100 * time.Millisecond) // twenty looks
	after, err := os.Stat(file)
	if err != nil {
		t.Fatal(err)
	}
	if !os.SameFile(before, after) || !before.ModTime().Equal(after.ModTime()) {
		t.Error("written again with nothing new")
	}
}

func TestSetup_AWifiNameCantCarrySettings(t *testing.T) {
	b := newSetupBox(t)
	for _, name := range []string{"H\nbss=wlan0_1\nssid=a", "H\rx", "H\x00", "H\u0085x"} {
		req := b.request()
		req.Wifi.SSID = name
		view, err := b.uc.PlanSetup(context.Background(), req)
		if err != nil {
			t.Fatal(err)
		}
		if !slices.ContainsFunc(view.Verdicts, func(v domain.Verdict) bool {
			return v.Level == domain.LevelReject && v.Field == "wifi.ssid"
		}) {
			t.Errorf("%q passed: %+v", name, view.Verdicts)
		}
	}
}

// People can keep the name they have, also one a new home can't take.
func TestSetup_AWifiNameYouHaveIsFine(t *testing.T) {
	b := newSetupBox(t)
	ctx := context.Background()
	b.apply(b.request())
	b.vpnOn(domain.NasNetProfileName)
	if err := b.uc.ConfirmSetup(ctx, 0); err != nil {
		t.Fatal(err)
	}
	old := b.wifiRow("wlan0")
	old.SSID = "Starlink Home"
	if err := b.deps.WifiRepo.Save(ctx, &old); err != nil {
		t.Fatal(err)
	}
	rename := func(name string) domain.SetupRequest {
		req := b.request()
		req.RequestID, req.Wifi.SSID, req.Wifi.PSK = "req-2", name, "another password"
		return req
	}
	for name, ok := range map[string]bool{"Starlink Home": true, "Mustard": true, "Starlink Den": false} {
		view, err := b.uc.PlanSetup(ctx, rename(name))
		if err != nil {
			t.Fatal(err)
		}
		if domain.Rejected(view.Verdicts) == ok {
			t.Errorf("the setup, %q: %+v", name, view.Verdicts)
		}
		vs, applied, err := b.uc.EnableAP(ctx, domain.WifiConfig{InterfaceID: b.ids["wlan0"], SSID: name, Band: "2g", PSK: "another password"})
		if err != nil || (applied != nil) != ok {
			t.Errorf("the Wi-Fi page, %q: %+v %v", name, vs, err)
		}
		if applied != nil {
			if err := b.uc.Rollback(ctx); err != nil {
				t.Fatal(err)
			}
		}
	}
}

func TestVerdict_AlwaysNamesItsField(t *testing.T) {
	b, err := json.Marshal(domain.Verdict{Rule: "V19", Level: domain.LevelWarn, Message: "x"})
	if err != nil || !strings.Contains(string(b), `"field":""`) {
		t.Errorf("%s %v", b, err)
	}
}
