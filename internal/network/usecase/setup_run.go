package usecase

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"sync"
	"time"

	homevpn "github.com/nasnet-community/nasnet-panel-linux/internal/homevpn/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/network/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/network/system"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/events"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/logger"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/netmark"
	"gorm.io/gorm"
)

const (
	setupWorkLimit  = 5 * time.Minute
	setupWatchEvery = 5 * time.Second
)

// setupRunner holds the one setup this router runs at a time.
type setupRunner struct {
	mu sync.Mutex
	// starting lets one new setup in at a time; passing is held while the VPN
	// server is told something.
	starting, passing sync.Mutex
	// said is why the VPN server didn't start, once in the log. Under passing.
	said string

	loaded bool
	saved  savedSetup
	// written is what the file holds, so the same thing isn't written twice.
	written []byte
	// token is only ever here. The file and the marker know its hash.
	token string
	// stop ends the work and the checks after it; done closes when the work ended.
	stop    context.CancelFunc
	done    chan struct{}
	undoing bool
	// vpnError and vpnOnAt are about a VPN of the person's own.
	vpnError string
	vpnOnAt  time.Time
	base     context.Context
	times    setupTimes
	checks   sync.WaitGroup
}

// savedSetup is what a restart of the panel must not forget.
type savedSetup struct {
	Run domain.SetupRun `json:"run"`
	// Marked: the "this router is set up" note was written.
	Marked bool `json:"marked"`
	// TurnOn is a VPN of the person's own that still has to come on.
	TurnOn uint `json:"turn_on,omitempty"`
}

// setupTimes are shortened in tests.
type setupTimes struct {
	check     time.Duration // between two looks at a line
	lineGrace time.Duration // before a silent line reads as failed
	checkFor  time.Duration // before the checks give up
	vpnGrace  time.Duration
	vpnRetry  time.Duration
}

func (t setupTimes) orDefaults() setupTimes {
	set := func(v *time.Duration, d time.Duration) {
		if *v == 0 {
			*v = d
		}
	}
	set(&t.check, 2*time.Second)
	set(&t.lineGrace, 45*time.Second)
	set(&t.checkFor, 15*time.Minute)
	set(&t.vpnGrace, time.Minute)
	set(&t.vpnRetry, 10*time.Second)
	return t
}

func (u *networkUsecase) setupTimes() setupTimes {
	u.setup.mu.Lock()
	defer u.setup.mu.Unlock()
	return u.setup.times.orDefaults()
}

// ---------------------------------------------------------------- stored state

func (u *networkUsecase) setupPath() string {
	if u.Paths.StateDir == "" {
		return ""
	}
	return filepath.Join(u.Paths.StateDir, "setup-run.json")
}

// loadSetup reads the last run once. The caller holds setup.mu.
func (u *networkUsecase) loadSetup() {
	s := &u.setup
	if s.loaded {
		return
	}
	s.loaded = true
	s.saved.Run = domain.SetupRun{Phase: domain.SetupIdle}
	if path := u.setupPath(); path != "" {
		var was savedSetup
		if b, err := os.ReadFile(path); err == nil && json.Unmarshal(b, &was) == nil && was.Run.ID != "" {
			s.saved = was
		}
	}
}

// storeSetup writes the run down. The caller holds setup.mu.
func (u *networkUsecase) storeSetup() {
	path := u.setupPath()
	if path == "" {
		return
	}
	saved := u.setup.saved
	saved.Run.ConfirmToken = ""
	b, err := json.Marshal(saved)
	if err != nil {
		return
	}
	if bytes.Equal(b, u.setup.written) {
		return
	}
	if err := system.WriteDurable(path, b); err != nil {
		logger.GetLogger().WithError(err).Warn("[Setup] couldn't write down how it is going")
		return
	}
	u.setup.written = b
}

// changeSetup edits the run it was meant for. A newer one is left alone.
func (u *networkUsecase) changeSetup(id string, f func(*savedSetup)) bool {
	u.setup.mu.Lock()
	defer u.setup.mu.Unlock()
	u.loadSetup()
	if u.setup.saved.Run.ID != id {
		return false
	}
	f(&u.setup.saved)
	u.storeSetup()
	return true
}

func (u *networkUsecase) savedSetupNow() savedSetup {
	u.setup.mu.Lock()
	defer u.setup.mu.Unlock()
	u.loadSetup()
	s := u.setup.saved
	s.Run.Steps = slices.Clone(s.Run.Steps)
	return s
}

// working: this very process is making the change right now. The caller holds mu.
func (s *setupRunner) working() bool {
	if s.done == nil {
		return false
	}
	select {
	case <-s.done:
		return false
	default:
		return true
	}
}

// leftHalfDone finds a setup that a dead panel left in the middle of its work.
func (u *networkUsecase) leftHalfDone() (domain.SetupRun, bool) {
	u.setup.mu.Lock()
	defer u.setup.mu.Unlock()
	u.loadSetup()
	return u.setup.saved.Run, u.setup.saved.Run.Phase == domain.SetupApplying && !u.setup.working()
}

func setStep(run *domain.SetupRun, id domain.SetupStepID, f func(*domain.SetupStep)) {
	for i := range run.Steps {
		if run.Steps[i].ID == id {
			f(&run.Steps[i])
		}
	}
}

// noteStep adds a word about a part that needs one.
func (u *networkUsecase) noteStep(step domain.SetupStepID, detail string) {
	u.changeSetup(u.savedSetupNow().Run.ID, func(s *savedSetup) {
		setStep(&s.Run, step, func(st *domain.SetupStep) { st.Detail = detail })
	})
}

func newSetupRun(d *setupDraft) domain.SetupRun {
	now := time.Now()
	req := d.req.WithoutSecrets()
	run := domain.SetupRun{
		ID: randomText(9), Phase: domain.SetupApplying, Setup: d.kind(), StartedAt: &now,
		AddressChanges: !d.addressStays, PanelURLs: d.panelURLs, Request: &req,
		VPN: domain.SetupVPNState{Source: d.req.VPN.Source, State: domain.SetupVPNNone},
	}
	add := func(id domain.SetupStepID, state domain.SetupStepState, detail string) {
		run.Steps = append(run.Steps, domain.SetupStep{ID: id, State: state, Detail: detail})
	}
	if d.vpnServer != nil {
		run.VPNServer = homevpn.Hold{Way: d.vpnServer.Way, State: homevpn.HoldHeld}
	}
	for _, l := range d.lines {
		add(l.step, domain.StepWorking, "")
	}
	over := ""
	if n := len(d.lines); n > 0 {
		over = "Connects over " + d.lines[n-1].name
	}
	add(domain.StepVPN, domain.StepNext, over)
	if d.lan.Enabled {
		add(domain.StepHome, domain.StepWorking, "")
	}
	if d.ap != nil {
		add(domain.StepWifi, domain.StepNext, "")
	}
	add(domain.StepPage, domain.StepNext, "")
	return run
}

func randomText(n int) string {
	b := make([]byte, n)
	_, _ = rand.Read(b)
	return base64.RawURLEncoding.EncodeToString(b)
}

func tokenHash(token string) string {
	sum := sha256.Sum256([]byte(token))
	return hex.EncodeToString(sum[:])
}

// ---------------------------------------------------------------- plan and apply

func (u *networkUsecase) PlanSetup(ctx context.Context, req domain.SetupRequest) (*SetupPlanView, error) {
	d, err := u.draftSetup(ctx, req)
	if err != nil {
		return nil, err
	}
	view := &SetupPlanView{Ops: []string{}, Verdicts: d.verdicts, AddressChanges: !d.addressStays,
		PanelURLs: d.panelURLs, VPN: d.vpnView}
	if !domain.Rejected(d.verdicts) {
		view.Ops = system.Plan{Ops: u.setupOps(d)}.Descriptions()
	}
	return view, nil
}

// ApplySetup checks, then answers at once: the work goes on without the browser.
func (u *networkUsecase) ApplySetup(ctx context.Context, req domain.SetupRequest) ([]domain.Verdict, *domain.SetupRun, error) {
	u.setup.starting.Lock()
	defer u.setup.starting.Unlock()
	u.settleSetup(ctx)
	if run, err := u.setupInTheWay(req); run != nil || err != nil {
		return nil, run, err
	}
	d, err := u.draftSetup(ctx, req)
	if err != nil {
		return nil, nil, err
	}
	if d.refused() != nil {
		return d.verdicts, nil, nil
	}
	if m, err := system.ReadMarker(u.Paths); m != nil || errors.Is(err, system.ErrMarkerBroken) {
		return nil, nil, domain.ErrChangeWaiting
	} else if err != nil {
		return nil, nil, err
	}

	run, token := newSetupRun(d), randomText(32)
	if err := u.holdHomeVPN(ctx, run.ID, d.vpnServer); err != nil {
		return nil, nil, err
	}
	req.VPNServer = nil // the VPN server has it now, its login too
	s := &u.setup
	s.mu.Lock()
	if s.stop != nil {
		s.stop() // the checks of the run before this one
	}
	base := s.base
	if base == nil {
		base = context.Background()
	}
	work, stop := context.WithCancel(base)
	s.saved, s.token, s.stop, s.done = savedSetup{Run: run}, token, stop, make(chan struct{})
	s.undoing, s.vpnError, s.vpnOnAt = false, "", time.Time{}
	done := s.done
	u.storeSetup()
	s.mu.Unlock()

	go func() {
		defer close(done)
		u.runSetup(work, run.ID, req, tokenHash(token))
	}()
	view, err := u.SetupRun(ctx)
	if view != nil {
		// Sent once more here, for a browser that never gets to ask again.
		view.ConfirmToken = token
	}
	return d.verdicts, view, err
}

// setupInTheWay is why a new setup can't start. A repeated request gets the run
// it already started.
func (u *networkUsecase) setupInTheWay(req domain.SetupRequest) (*domain.SetupRun, error) {
	saved := u.savedSetupNow()
	if saved.Run.Phase != domain.SetupApplying && saved.Run.Phase != domain.SetupWaiting {
		return nil, nil
	}
	if req.RequestID != "" && saved.Run.Request != nil && saved.Run.Request.RequestID == req.RequestID {
		return u.SetupRun(context.Background())
	}
	if saved.Run.Phase == domain.SetupApplying {
		return nil, domain.ErrSetupRunning
	}
	return nil, domain.ErrChangeWaiting
}

// setupRequestID ties the armed change to its run across a restart.
func setupRequestID(run domain.SetupRun) string {
	if run.Request != nil && run.Request.RequestID != "" {
		return run.Request.RequestID
	}
	return run.ID
}

func (u *networkUsecase) runSetup(ctx context.Context, id string, req domain.SetupRequest, hash string) {
	// The search lets go of its ports first, the Wi-Fi it joined too, so the ports
	// are read as they are. The applier asks again, for one started since.
	if err := u.StopDetect(ctx); err != nil {
		logger.GetLogger().WithError(err).Warn("[Setup] the port search didn't stop cleanly")
	}
	rec, err := u.makeSetup(ctx, id, req, hash)
	if err != nil {
		u.setupBroke(id, err)
		return
	}
	u.emit(events.EventWANApplied, map[string]any{"plan_id": rec.ID, "ops": rec.Ops})
	u.followSetup(ctx, id)
}

// makeSetup ends with the run waiting, before anyone else gets the lock: a yes
// that comes right then has to find it so.
func (u *networkUsecase) makeSetup(ctx context.Context, id string, req domain.SetupRequest, hash string) (*domain.ApplyRecord, error) {
	u.planMu.Lock()
	defer u.planMu.Unlock()
	d, rec, err := u.applySetup(ctx, id, req, hash)
	if err != nil {
		return nil, err
	}
	u.changeSetup(id, func(s *savedSetup) {
		s.Run.PlanID, s.Run.Phase = rec.ID, domain.SetupWaiting
		if rec.Deadline != nil {
			at := rec.Deadline.Unix()
			s.Run.DeadlineUnix = &at
		}
		setStep(&s.Run, domain.StepPage, func(st *domain.SetupStep) { st.State = domain.StepWaiting })
		if d.own != nil || (d.req.VPN.Source == domain.VPNSourceOwn && !d.vpnKeep) {
			s.TurnOn = d.vpnID
		}
	})
	return rec, nil
}

// notStarted means nothing was changed, so there is nothing to undo.
type notStarted struct {
	say string
	err error
}

func (e *notStarted) Error() string { return "the setup couldn't start: " + e.err.Error() }
func (e *notStarted) Unwrap() error { return e.err }

// applySetup does the work. The caller holds planMu.
func (u *networkUsecase) applySetup(ctx context.Context, id string, req domain.SetupRequest,
	hash string) (*setupDraft, *domain.ApplyRecord, error) {

	// Checked again under the lock: a port may have left since the answer.
	d, err := u.draftSetup(ctx, req)
	if err != nil {
		return nil, nil, &notStarted{"The router's ports couldn't be read. Try again.", err}
	}
	if v := d.refused(); v != nil {
		return nil, nil, &notStarted{v.Message, errors.New(v.Rule)}
	}
	if m, err := system.ReadMarker(u.Paths); err != nil || m != nil {
		return nil, nil, &notStarted{"Another change is still waiting to be kept.", errors.Join(domain.ErrChangeWaiting, err)}
	}
	ctx, cancel := context.WithTimeout(ctx, setupWorkLimit)
	defer cancel()

	created := uint(0)
	if d.own != nil {
		if created, err = u.storeOwnVPN(ctx, d); err != nil {
			return nil, nil, &notStarted{"The VPN couldn't be stored. Try again.", atStep(domain.StepVPN, err)}
		}
		d.vpnID = created
	}
	plan := system.Plan{
		RequestID: setupRequestID(domain.SetupRun{ID: id, Request: &req}),
		Window:    system.SetupWindow, TokenHash: hash, Snapshot: u.setupSnapshot(created),
		Ops: u.setupOps(d),
	}
	began := false
	first := plan.Ops[0].Do
	plan.Ops[0].Do = func(ctx context.Context) error {
		began = true
		if m, err := system.ReadMarker(u.Paths); err == nil && m != nil {
			u.changeSetup(id, func(s *savedSetup) { s.Run.PlanID = m.PlanID })
		}
		return first(ctx)
	}
	work := context.WithValue(ctx, stepDoneKey{}, func(step domain.SetupStepID) {
		u.changeSetup(id, func(s *savedSetup) {
			setStep(&s.Run, step, func(st *domain.SetupStep) { st.State = domain.StepOK })
			if step == domain.StepHome {
				setStep(&s.Run, domain.StepWifi, func(st *domain.SetupStep) { st.State = domain.StepWorking })
			}
		})
	})
	var rec *domain.ApplyRecord
	err = whenFree(ctx, func() (err error) {
		rec, err = u.applier.Apply(work, plan, !system.TakeoverDone(u.Paths))
		return err
	})
	if err == nil {
		return d, rec, nil
	}
	recovery, cancelRecovery := context.WithTimeout(context.WithoutCancel(ctx), time.Minute)
	defer cancelRecovery()
	if created != 0 {
		_ = u.VPNRepo.Delete(recovery, created)
	}
	if !began {
		return nil, nil, &notStarted{"The router is busy with another change. Try again.", err}
	}
	if m, readErr := system.ReadMarker(u.Paths); readErr == nil && m == nil {
		_ = u.Reconcile(recovery)
	}
	return nil, nil, err
}

// setupBroke records a run that didn't get through.
func (u *networkUsecase) setupBroke(id string, err error) {
	logger.GetLogger().WithError(err).Warn("[Setup] not applied")
	step := domain.SetupStepID("")
	var at *stepError
	if errors.As(err, &at) {
		step = at.step
	}
	var idle *notStarted
	u.setup.mu.Lock()
	byHand, stopped := u.setup.undoing, u.setup.base != nil && u.setup.base.Err() != nil
	u.setup.mu.Unlock()
	m, readErr := system.ReadMarker(u.Paths)
	restored := readErr == nil && m == nil

	u.changeSetup(id, func(s *savedSetup) {
		run := &s.Run
		for i := range run.Steps {
			switch {
			case run.Steps[i].ID == step:
				run.Steps[i].State = domain.StepFailed
			case run.Steps[i].State == domain.StepWorking:
				run.Steps[i].State = domain.StepNext
			}
		}
		switch {
		case errors.As(err, &idle):
			run.Phase = domain.SetupFailed
			run.Error = &domain.SetupError{Step: step, Message: "Nothing was changed. " + idle.say}
		case !restored:
			run.Phase = domain.SetupFailed
			run.Error = &domain.SetupError{Step: step,
				Message: "The setup didn't work, and the old settings aren't all back yet. The router keeps trying."}
		case byHand:
			run.Phase, run.UndoReason, run.Error = domain.SetupRolledBack, domain.UndoByHand, nil
		case stopped:
			run.Phase, run.UndoReason = domain.SetupRolledBack, domain.UndoStepFailed
			run.Error = &domain.SetupError{Message: restartedMessage}
		default:
			run.Phase, run.UndoReason = domain.SetupRolledBack, domain.UndoStepFailed
			run.Error = &domain.SetupError{Step: step, Message: brokeMessage(*run, step)}
		}
	})
	u.passHomeVPN(context.Background())
}

const restartedMessage = "The router restarted in the middle, so everything is back as it was."

func brokeMessage(run domain.SetupRun, step domain.SetupStepID) string {
	name := func(l *domain.SetupLine, or string) string {
		if l != nil && l.Label != "" {
			return l.Label
		}
		return or
	}
	what := "The new settings didn't work"
	switch {
	case step == domain.StepDomestic && run.Request != nil:
		what = name(run.Request.Domestic, "The home internet line") + " couldn't be set up"
	case step == domain.StepStarlink && run.Request != nil:
		what = name(run.Request.Starlink, "Starlink") + " couldn't be set up"
	case step == domain.StepHome:
		what = "The home network didn't start"
	case step == domain.StepWifi:
		what = "The home Wi-Fi didn't start"
	case step == domain.StepVPN:
		what = "The VPN couldn't be stored"
	}
	return what + ", so everything is back as it was."
}

// ---------------------------------------------------------------- after the work

// followSetup checks the lines and brings the VPN up, until the run is over.
func (u *networkUsecase) followSetup(ctx context.Context, id string) {
	saved := u.savedSetupNow()
	if saved.Run.ID != id {
		return
	}
	for _, st := range saved.Run.Steps {
		if (st.ID == domain.StepDomestic || st.ID == domain.StepStarlink) && st.State != domain.StepOK {
			u.setup.checks.Go(func() { u.watchLine(ctx, id, st.ID) })
		}
	}
	u.setup.checks.Go(func() { u.followVPN(ctx, id) })
}

func (u *networkUsecase) setupStands(id string) bool {
	run := u.savedSetupNow().Run
	return run.ID == id && (run.Phase == domain.SetupWaiting || run.Phase == domain.SetupKept)
}

func (u *networkUsecase) watchLine(ctx context.Context, id string, step domain.SetupStepID) {
	slot := domain.SlotDomestic
	if step == domain.StepStarlink {
		slot = domain.SlotSecondary
	}
	times, began := u.setupTimes(), time.Now()
	for {
		ms, why := u.checkLine(ctx, slot)
		if ctx.Err() != nil || !u.setupStands(id) {
			return
		}
		late := time.Since(began) > times.lineGrace
		u.changeSetup(id, func(s *savedSetup) {
			setStep(&s.Run, step, func(st *domain.SetupStep) {
				switch {
				case why == "":
					st.State, st.LatencyMs, st.Detail = domain.StepOK, ms, ""
				case late:
					st.State, st.Detail = domain.StepFailed, why
				}
			})
		})
		if why == "" || time.Since(began) > times.checkFor {
			return
		}
		select {
		case <-ctx.Done():
			return
		case <-time.After(times.check):
		}
	}
}

// checkLine asks one line for the internet. why is empty when it answers.
func (u *networkUsecase) checkLine(ctx context.Context, slot domain.UplinkSlot) (ms *int, why string) {
	uplinks, err := u.uplinks(ctx)
	if err != nil {
		return nil, "The line couldn't be checked."
	}
	i := slices.IndexFunc(uplinks, func(up Uplink) bool { return up.Slot == slot })
	if i < 0 {
		return nil, "This port is not in the router right now."
	}
	up := uplinks[i]
	addrs, _ := u.Backend.Addrs(ctx)
	if !slices.ContainsFunc(addrs, func(a system.Addr) bool { return a.IfName == up.IfName }) {
		return nil, "No address came from this line yet."
	}
	targets := u.healthConfigSnapshot().targetsFor(slot)
	if len(targets) == 0 {
		return nil, ""
	}
	mark := uint32(0)
	if slot.IsSecondary() {
		mark = netmark.PinMark(netmark.PinProbe) // or the kill switch drops it
	}
	results := probeAll(ctx, u.targetProber(), up.IfName, mark, targets)
	best := time.Duration(-1)
	for _, r := range results {
		if r.OK && (best < 0 || r.RTT < best) {
			best = r.RTT
		}
	}
	if best < 0 {
		return nil, "This line has an address but no internet yet."
	}
	n := int(best.Milliseconds())
	return &n, ""
}

// StartSetupWatch picks a run up after a restart and notices when the timer
// undid one.
func (u *networkUsecase) StartSetupWatch(ctx context.Context) {
	u.setup.mu.Lock()
	u.setup.base = ctx
	u.setup.mu.Unlock()
	go func() {
		u.resumeSetup(ctx)
		u.passHomeVPN(ctx)
		t := time.NewTicker(setupWatchEvery)
		defer t.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-t.C:
				u.watchSetup(ctx)
			}
		}
	}()
}

func (u *networkUsecase) watchSetup(ctx context.Context) {
	u.settleSetup(ctx)
	if run, half := u.leftHalfDone(); half {
		_ = u.undoHalfSetup(ctx, run) // it says so itself
	}
	u.markSetup(ctx)
	u.passHomeVPN(ctx)
}

// StopSetup waits for work the panel's stop cut off: putting the old settings
// back needs the database, and that closes next.
func (u *networkUsecase) StopSetup(ctx context.Context) error {
	u.stopSetupChecks()
	u.setup.mu.Lock()
	done := u.setup.done
	u.setup.mu.Unlock()
	over := make(chan struct{})
	go func() {
		if done != nil {
			<-done
		}
		u.setup.checks.Wait()
		close(over)
	}()
	select {
	case <-over:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}

func (u *networkUsecase) resumeSetup(ctx context.Context) {
	saved := u.savedSetupNow()
	run := saved.Run
	switch run.Phase {
	case domain.SetupApplying:
		_ = u.undoHalfSetup(ctx, run) // the watch tries again
	case domain.SetupWaiting, domain.SetupKept:
		u.settleSetup(ctx)
		if !u.setupStands(run.ID) || (run.Phase == domain.SetupKept && saved.TurnOn == 0) {
			return
		}
		u.setup.mu.Lock()
		work, stop := context.WithCancel(ctx)
		u.setup.stop = stop
		u.setup.mu.Unlock()
		u.followSetup(work, run.ID)
	}
}

// undoHalfSetup clears up after a panel that died in the middle of the work.
func (u *networkUsecase) undoHalfSetup(ctx context.Context, run domain.SetupRun) error {
	m, err := system.ReadMarker(u.Paths)
	if err != nil {
		return err // the timer has it, and the next look sees what it did
	}
	if m != nil && m.RequestID == setupRequestID(run) {
		if err := u.RollbackPlan(ctx, m.PlanID); err != nil {
			logger.GetLogger().WithError(err).Warn("[Setup] couldn't undo a half-done setup yet")
			// The timer may have been faster, and then it is over all the same.
			u.settleSetup(ctx)
			if _, half := u.leftHalfDone(); half {
				return err
			}
			return nil
		}
	}
	u.settleSetup(ctx)
	return nil
}

// settleHalfDone ends such a run once its change is gone.
func (u *networkUsecase) settleHalfDone(ctx context.Context, run domain.SetupRun) {
	m, err := system.ReadMarker(u.Paths)
	if err != nil || (m != nil && m.RequestID == setupRequestID(run)) {
		return
	}
	phase, why := domain.PhaseRolledBack, ""
	if run.PlanID != 0 {
		rec, err := u.ApplyRepo.Get(ctx, run.PlanID)
		if err != nil && !errors.Is(err, gorm.ErrRecordNotFound) {
			return
		}
		if err == nil {
			phase, why = rec.Phase, rec.Error
		}
	}
	u.changeSetup(run.ID, func(s *savedSetup) {
		if s.Run.Phase != domain.SetupApplying {
			return
		}
		switch {
		case phase == domain.PhaseConfirmed:
			s.Run.Phase = domain.SetupWaiting // kept in a moment, like any other
		case phase == domain.PhaseFailed && system.GaveUp(why):
			s.Run.Phase, s.Run.Error = domain.SetupFailed, &domain.SetupError{Message: notAllBack}
		default:
			s.Run.Phase, s.Run.UndoReason = domain.SetupRolledBack, domain.UndoStepFailed
			s.Run.Error = &domain.SetupError{Message: restartedMessage}
		}
	})
	if phase == domain.PhaseConfirmed {
		u.setupKept(ctx, run.PlanID)
	}
	u.passHomeVPN(ctx)
}

const notAllBack = "The old settings couldn't all be put back."

// settleSetup learns how a waiting run ended when someone else ended it: the
// timer, or the plain confirm and undo of the network page.
func (u *networkUsecase) settleSetup(ctx context.Context) {
	if u.ApplyRepo == nil {
		return
	}
	if run, half := u.leftHalfDone(); half {
		u.settleHalfDone(ctx, run)
		return
	}
	run := u.savedSetupNow().Run
	stuck := run.Phase == domain.SetupFailed && run.PlanID != 0
	if run.Phase != domain.SetupWaiting && !stuck {
		return
	}
	if m, err := system.ReadMarker(u.Paths); err != nil || (m != nil && m.PlanID == run.PlanID) {
		return
	}
	rec, err := u.ApplyRepo.Get(ctx, run.PlanID)
	if err != nil {
		return
	}
	if rec.Phase == domain.PhaseApplied {
		// Either it is being noted right now, or the power went before the note.
		unlock, err := system.TryNetworkLock(u.Paths)
		if err != nil {
			return
		}
		unlock()
		if rec, err = u.ApplyRepo.Get(ctx, run.PlanID); err != nil {
			return
		}
	}
	switch rec.Phase {
	case domain.PhaseConfirmed:
		u.setupKept(ctx, run.PlanID)
	case domain.PhaseRolledBack, domain.PhaseApplied:
		reason := domain.UndoNotOpened
		u.setup.mu.Lock()
		if u.setup.undoing {
			reason = domain.UndoByHand
		}
		u.setup.mu.Unlock()
		if stuck {
			reason = domain.UndoStepFailed
		}
		u.setupUndone(run.PlanID, reason)
	case domain.PhaseFailed:
		if !stuck {
			u.changeSetup(run.ID, func(s *savedSetup) {
				s.Run.Phase, s.Run.DeadlineUnix = domain.SetupFailed, nil
				s.Run.Error = &domain.SetupError{Step: domain.StepPage, Message: notAllBack}
			})
			u.stopSetupChecks()
			u.passHomeVPN(ctx)
		}
	}
}

func (u *networkUsecase) stopSetupChecks() {
	u.setup.mu.Lock()
	defer u.setup.mu.Unlock()
	if u.setup.stop != nil {
		u.setup.stop()
	}
}

func (u *networkUsecase) setupKept(ctx context.Context, planID uint) {
	run := u.savedSetupNow().Run
	if run.Phase != domain.SetupWaiting || run.PlanID != planID {
		return
	}
	u.changeSetup(run.ID, func(s *savedSetup) {
		s.Run.Phase, s.Run.DeadlineUnix = domain.SetupKept, nil
		setStep(&s.Run, domain.StepPage, func(st *domain.SetupStep) { st.State = domain.StepOK })
		u.setup.token = ""
	})
	u.markSetup(ctx)
	u.passHomeVPN(ctx)
}

func (u *networkUsecase) setupUndone(planID uint, reason string) {
	run := u.savedSetupNow().Run
	if run.PlanID != planID || (run.Phase != domain.SetupWaiting && run.Phase != domain.SetupFailed) {
		return
	}
	u.stopSetupChecks()
	u.changeSetup(run.ID, func(s *savedSetup) {
		s.Run.Phase, s.Run.UndoReason, s.Run.DeadlineUnix, s.TurnOn = domain.SetupRolledBack, reason, nil, 0
		switch {
		case reason == domain.UndoByHand:
			s.Run.Error = nil
		case s.Run.Error != nil:
			s.Run.Error.Message = brokeMessage(s.Run, s.Run.Error.Step)
		}
		if reason == domain.UndoNotOpened {
			setStep(&s.Run, domain.StepPage, func(st *domain.SetupStep) { st.State = domain.StepFailed })
		}
		u.setup.token = ""
	})
	u.passHomeVPN(context.Background())
}

// markSetup notes that this router is set up, again until it works.
func (u *networkUsecase) markSetup(ctx context.Context) {
	saved := u.savedSetupNow()
	if u.SetupState == nil || saved.Marked || saved.Run.Phase != domain.SetupKept {
		return
	}
	if err := u.SetupState.MarkApplied(context.WithoutCancel(ctx), string(saved.Run.Setup)); err != nil {
		logger.GetLogger().WithError(err).Warn("[Setup] couldn't note that this router is set up")
		return
	}
	u.changeSetup(saved.Run.ID, func(s *savedSetup) { s.Marked = true })
}

// ---------------------------------------------------------------- the VPN server

// holdHomeVPN gives the VPN server what this setup asks of it. It starts only
// once the setup is kept.
func (u *networkUsecase) holdHomeVPN(ctx context.Context, id string, ask *domain.VPNServerRequest) error {
	if u.HomeVPN == nil {
		if ask != nil {
			return homevpn.ErrNotReady
		}
		return nil
	}
	// A start on its way ends first, or it would be dropped as well.
	u.setup.passing.Lock()
	defer u.setup.passing.Unlock()
	u.tellHomeVPN(ctx) // the setup before this one may still wait: one last try
	if old := u.savedSetupNow().Run; old.VPNServer.State == homevpn.HoldHeld {
		u.HomeVPN.Drop(old.ID)
		u.changeSetup(old.ID, func(s *savedSetup) { s.Run.VPNServer.State = homevpn.HoldDropped })
	}
	if ask == nil {
		return nil
	}
	return u.HomeVPN.Hold(ctx, id, ask)
}

// passHomeVPN tells the VPN server how the setup it waits for ended, again until
// it has started.
func (u *networkUsecase) passHomeVPN(ctx context.Context) {
	if u.HomeVPN == nil || !u.setup.passing.TryLock() {
		return // the watch comes by again
	}
	defer u.setup.passing.Unlock()
	u.tellHomeVPN(ctx)
}

// tellHomeVPN needs passing. "held" in the run is what is left to tell.
func (u *networkUsecase) tellHomeVPN(ctx context.Context) {
	run := u.savedSetupNow().Run
	if run.VPNServer.State != homevpn.HoldHeld {
		return
	}
	state := homevpn.HoldDropped
	switch run.Phase {
	case domain.SetupKept:
		if err := u.HomeVPN.Begin(context.WithoutCancel(ctx), run.ID); err != nil {
			if why := run.ID + ": " + err.Error(); why != u.setup.said {
				u.setup.said = why // it is asked again every few seconds
				logger.GetLogger().WithError(err).Warn("[Setup] the VPN server didn't start yet")
			}
			return
		}
		state = homevpn.HoldStarted
	case domain.SetupRolledBack, domain.SetupFailed:
		u.HomeVPN.Drop(run.ID)
	default:
		return
	}
	u.changeSetup(run.ID, func(s *savedSetup) { s.Run.VPNServer.State = state })
}

// ---------------------------------------------------------------- reading

func (u *networkUsecase) SetupRun(ctx context.Context) (*domain.SetupRun, error) {
	u.settleSetup(ctx)
	run := u.savedSetupNow().Run
	if run.Steps == nil {
		run.Steps = []domain.SetupStep{}
	}
	if run.PanelURLs == nil {
		run.PanelURLs = []string{}
	}
	if run.VPN.Source == "" {
		run.VPN = domain.SetupVPNState{Source: domain.VPNSourceNasNet, State: domain.SetupVPNNone}
	}
	if run.VPNServer.State == "" {
		run.VPNServer.State = homevpn.HoldNone
	}
	switch run.Phase {
	case domain.SetupWaiting:
		u.setup.mu.Lock()
		run.ConfirmToken = u.setup.token
		u.setup.mu.Unlock()
		left := int64(0)
		if m, err := system.ReadMarker(u.Paths); err == nil && m != nil && m.PlanID == run.PlanID {
			now := u.applier.Moment()
			at := m.Deadline(now)
			run.DeadlineUnix, left = &at, m.SecondsLeft(now)
		}
		run.SecondsLeft = &left
		u.fillVPN(ctx, &run)
	case domain.SetupKept:
		u.fillVPN(ctx, &run)
	}
	return &run, nil
}

// ---------------------------------------------------------------- keep or undo

func (u *networkUsecase) ConfirmSetup(ctx context.Context, planID uint) error {
	u.settleSetup(ctx)
	run := u.savedSetupNow().Run
	switch {
	case planID != 0 && run.PlanID != planID:
		return domain.ErrNothingWaiting
	case run.Phase == domain.SetupKept:
		return nil // the second click of two
	case run.Phase == domain.SetupApplying:
		return domain.ErrStillApplying
	case run.Phase != domain.SetupWaiting:
		return domain.ErrNothingWaiting
	}
	if m, err := system.ReadMarker(u.Paths); err == nil && (m == nil || m.Expired(u.applier.Moment())) {
		return domain.ErrNothingWaiting // too late, the timer has it
	}
	return u.Confirm(ctx, run.PlanID)
}

var busyWait = 10 * time.Second // tests set less

// whenFree tries again while a health check or the timer has the network: both
// are done in a moment, and nobody should have to click twice for that.
func whenFree(ctx context.Context, do func() error) error {
	for began := time.Now(); ; {
		err := do()
		if !errors.Is(err, system.ErrNetworkBusy) || time.Since(began) > busyWait {
			return err
		}
		select {
		case <-ctx.Done():
			return err
		case <-time.After(100 * time.Millisecond):
		}
	}
}

// lockPlan waits for the change in progress, but no longer than the caller.
func (u *networkUsecase) lockPlan(ctx context.Context) error {
	for !u.planMu.TryLock() {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(50 * time.Millisecond):
		}
	}
	return nil
}

func markerTakes(m *system.Marker, token string) error {
	if m != nil && m.Working {
		return domain.ErrStillApplying
	}
	if m == nil || m.TokenHash == "" {
		return domain.ErrNothingWaiting
	}
	if subtle.ConstantTimeCompare([]byte(m.TokenHash), []byte(tokenHash(token))) != 1 {
		return domain.ErrWrongToken
	}
	return nil
}

// ConfirmByToken keeps the waiting setup for a page that has no login yet.
func (u *networkUsecase) ConfirmByToken(ctx context.Context, token string) error {
	if u.savedSetupNow().Run.Phase == domain.SetupApplying {
		return domain.ErrStillApplying
	}
	m, err := system.ReadMarker(u.Paths)
	if err != nil {
		return err
	}
	if err := markerTakes(m, token); err != nil {
		return err
	}
	if err := u.lockPlan(ctx); err != nil {
		return err
	}
	defer u.planMu.Unlock()
	// It may have been undone, or kept, while we waited.
	if m, err = system.ReadMarker(u.Paths); err != nil {
		return err
	}
	if err := markerTakes(m, token); err != nil {
		return err
	}
	if m.Expired(u.applier.Moment()) {
		return domain.ErrNothingWaiting
	}
	return u.confirmLocked(ctx, m.PlanID)
}

// armed: the change of this run is still there to be undone.
func (u *networkUsecase) armed(run domain.SetupRun) bool {
	m, err := system.ReadMarker(u.Paths)
	return err == nil && m != nil && run.PlanID != 0 && m.PlanID == run.PlanID
}

func (u *networkUsecase) UndoSetup(ctx context.Context) (*domain.SetupRun, error) {
	u.settleSetup(ctx)
	ctx = context.WithoutCancel(ctx) // undoing may cut this very connection
	s := &u.setup
	s.mu.Lock()
	u.loadSetup()
	run, stop, done, working := s.saved.Run, s.stop, s.done, s.working()
	// A failed run whose old settings didn't all come back is still armed.
	again := run.Phase == domain.SetupFailed && u.armed(run)
	if run.Phase != domain.SetupApplying && run.Phase != domain.SetupWaiting && !again {
		s.mu.Unlock()
		return nil, domain.ErrNothingWaiting
	}
	half := run.Phase == domain.SetupApplying && !working
	s.undoing = !half
	s.mu.Unlock()
	if half {
		if err := u.undoHalfSetup(ctx, run); err != nil {
			return nil, err
		}
		return u.SetupRun(ctx)
	}
	if stop != nil {
		stop()
	}
	if done != nil {
		<-done
	}
	// The work may have ended just before it was told to stop, or not come back.
	if now := u.savedSetupNow().Run; now.ID == run.ID && (now.Phase == domain.SetupWaiting ||
		(now.Phase == domain.SetupFailed && u.armed(now))) {
		if err := u.RollbackPlan(ctx, now.PlanID); err != nil {
			s.mu.Lock()
			s.undoing = false
			s.mu.Unlock()
			return nil, err
		}
	}
	return u.SetupRun(ctx)
}
