package usecase

import (
	"context"
	"errors"
	"os"
	"sync"
	"testing"
	"time"

	"github.com/nasnet-community/nasnet-panel-linux/internal/network/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/network/system"
)

// boxClock is both clocks of a box, moved by hand.
type boxClock struct {
	mu sync.Mutex
	at system.Moment
}

func newBoxClock() *boxClock {
	return &boxClock{at: system.Moment{Wall: time.Now(), BootID: "one", Up: time.Hour}}
}

func (c *boxClock) now() system.Moment {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.at
}

func (c *boxClock) pass(d time.Duration) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.at.Wall, c.at.Up = c.at.Wall.Add(d), c.at.Up+d
}

// step sets the time, as NTP does once a line works.
func (c *boxClock) step(d time.Duration) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.at.Wall = c.at.Wall.Add(d)
}

// restart comes up with the clock far in the past.
func (c *boxClock) restart(up time.Duration) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.at = system.Moment{Wall: time.Unix(1_000_000, 0), BootID: c.at.BootID + "+", Up: up}
}

func noopPlan() system.Plan {
	return system.Plan{Ops: []system.Op{{Desc: "noop", Do: func(context.Context) error { return nil }}}}
}

func TestApply_AClockStepDoesntMoveTheWindow(t *testing.T) {
	ctx := context.Background()
	for name, by := range map[string]time.Duration{"forward": 30 * 365 * 24 * time.Hour, "back": -30 * 24 * time.Hour} {
		t.Run(name, func(t *testing.T) {
			a, _, _ := newApplier(t)
			clock := newBoxClock()
			a.Clock = clock.now
			if _, err := a.Apply(ctx, noopPlan(), false); err != nil {
				t.Fatal(err)
			}
			clock.step(by)
			clock.pass(time.Second)
			if did, err := a.Rollback(ctx, true); did || err != nil {
				t.Fatalf("undone after a second: %v %v", did, err)
			}
			clock.pass(system.ConfirmWindow)
			if did, err := a.Rollback(ctx, true); !did || err != nil {
				t.Fatalf("not undone after the window: %v %v", did, err)
			}
		})
	}
}

func TestApply_ARestartStartsTheWindowAgain(t *testing.T) {
	ctx := context.Background()
	a, _, p := newApplier(t)
	clock := newBoxClock()
	a.Clock = clock.now
	plan := noopPlan()
	plan.Window = system.SetupWindow
	rec, err := a.Apply(ctx, plan, false)
	if err != nil {
		t.Fatal(err)
	}
	clock.restart(20 * time.Second)
	if did, err := a.Rollback(ctx, true); did || err != nil {
		t.Fatalf("undone before the panel is there: %v %v", did, err)
	}
	clock.pass(40 * time.Second)
	if err := a.Rearm(ctx); err != nil {
		t.Fatal(err)
	}
	m, _ := system.ReadMarker(p)
	if left := m.SecondsLeft(clock.now()); left != 180 {
		t.Fatalf("%d seconds left, want the whole window", left)
	}
	clock.pass(time.Minute)
	if err := a.Rearm(ctx); err != nil { // the panel alone restarted
		t.Fatal(err)
	}
	m, _ = system.ReadMarker(p)
	if left := m.SecondsLeft(clock.now()); left != 120 {
		t.Fatalf("%d seconds left: only a restart of the router starts it again", left)
	}
	if err := a.Confirm(ctx, rec.ID); err != nil {
		t.Fatal(err)
	}
}

func TestApply_ARestartWithoutAPanelIsStillUndone(t *testing.T) {
	ctx := context.Background()
	a, _, _ := newApplier(t)
	clock := newBoxClock()
	a.Clock = clock.now
	if _, err := a.Apply(ctx, noopPlan(), false); err != nil {
		t.Fatal(err)
	}
	clock.restart(20 * time.Second)
	clock.pass(10 * time.Minute)
	if did, err := a.Rollback(ctx, true); !did || err != nil {
		t.Fatalf("still waiting for a panel that never came: %v %v", did, err)
	}
}

// Nobody can keep a change before it is made, so the marker has no key yet.
func TestApply_TheMarkerSaysItIsStillWorking(t *testing.T) {
	ctx := context.Background()
	a, _, p := newApplier(t)
	var during *system.Marker
	plan := system.Plan{TokenHash: "hash", Ops: []system.Op{{Desc: "look", Do: func(context.Context) error {
		during, _ = system.ReadMarker(p)
		return nil
	}}}}
	if _, err := a.Apply(ctx, plan, false); err != nil {
		t.Fatal(err)
	}
	if during == nil || !during.Working || during.TokenHash != "" {
		t.Errorf("during the work: %+v", during)
	}
	if m, _ := system.ReadMarker(p); m == nil || m.Working || m.TokenHash != "hash" {
		t.Errorf("after it: %+v", m)
	}
}

func TestConfirm_NotWhileTheChangeIsBeingMade(t *testing.T) {
	a, _, p := newApplier(t)
	if err := system.WriteMarker(p, system.Marker{PlanID: 1, Working: true,
		DeadlineUnix: time.Now().Add(time.Minute).Unix()}); err != nil {
		t.Fatal(err)
	}
	if err := a.Confirm(context.Background(), 1); !errors.Is(err, domain.ErrStillApplying) {
		t.Errorf("err = %v", err)
	}
}

func TestApply_AMarkerOfAnOlderPanelStillWorks(t *testing.T) {
	ctx := context.Background()
	a, repo, p := newApplier(t)
	clock := newBoxClock()
	a.Clock = clock.now
	if _, err := a.Apply(ctx, noopPlan(), false); err != nil {
		t.Fatal(err)
	}
	now, _ := system.ReadMarker(p)
	old := system.Marker{PlanID: now.PlanID, Snapshot: now.Snapshot, DeadlineUnix: now.DeadlineUnix}
	if err := system.WriteMarker(p, old); err != nil {
		t.Fatal(err)
	}
	if err := a.Rearm(ctx); err != nil {
		t.Fatal(err)
	}
	if did, err := a.Rollback(ctx, true); did || err != nil {
		t.Fatalf("undone early: %v %v", did, err)
	}
	clock.pass(system.ConfirmWindow + time.Second)
	if did, err := a.Rollback(ctx, true); !did || err != nil {
		t.Fatalf("never undone: %v %v", did, err)
	}
	if latest, _ := repo.Latest(ctx); latest.Phase != domain.PhaseRolledBack {
		t.Errorf("phase = %s", latest.Phase)
	}
}

type deafRepo struct {
	*stubApplyRepo
	deaf domain.ApplyPhase
}

func (r *deafRepo) SetPhase(ctx context.Context, id uint, phase domain.ApplyPhase, msg string) error {
	if phase == r.deaf {
		return errors.New("disk full")
	}
	return r.stubApplyRepo.SetPhase(ctx, id, phase, msg)
}

// It used to say "failed" and leave the new network running.
func TestApply_RestoresWhenTheEndCantBeNoted(t *testing.T) {
	a, repo, p := newApplier(t)
	a.Repo = &deafRepo{stubApplyRepo: repo, deaf: domain.PhaseApplied}
	put := false
	a.Snap.RestoreLAN = func(context.Context, *domain.LANConfig) error { put = true; return nil }
	a.Snap.CaptureLAN = func(context.Context) (*domain.LANConfig, error) { return &domain.LANConfig{}, nil }
	if _, err := a.Apply(context.Background(), noopPlan(), false); err == nil {
		t.Fatal("no error")
	}
	if m, _ := system.ReadMarker(p); m != nil || !put {
		t.Errorf("marker %+v, put back = %v", m, put)
	}
}

func spoil(t *testing.T, p system.Paths) {
	t.Helper()
	if err := os.WriteFile(system.MarkerPath(p), nil, 0o600); err != nil {
		t.Fatal(err)
	}
}

func TestBrokenMarker_TheTimerUndoesTheLastChange(t *testing.T) {
	ctx := context.Background()
	a, repo, p := newApplier(t)
	if _, err := a.Apply(ctx, noopPlan(), false); err != nil {
		t.Fatal(err)
	}
	spoil(t, p)
	if did, err := a.Rollback(ctx, true); !did || err != nil {
		t.Fatalf("did %v %v", did, err)
	}
	if latest, _ := repo.Latest(ctx); latest.Phase != domain.PhaseRolledBack {
		t.Errorf("phase = %s", latest.Phase)
	}
	if _, err := a.Apply(ctx, noopPlan(), false); err != nil {
		t.Errorf("the next change is blocked: %v", err)
	}
}

func TestBrokenMarker_AKeptChangeStays(t *testing.T) {
	ctx := context.Background()
	a, repo, p := newApplier(t)
	rec, err := a.Apply(ctx, noopPlan(), false)
	if err != nil {
		t.Fatal(err)
	}
	if err := a.Confirm(ctx, rec.ID); err != nil {
		t.Fatal(err)
	}
	spoil(t, p)
	if did, err := a.Rollback(ctx, true); did || err != nil {
		t.Fatalf("undid a kept change: %v %v", did, err)
	}
	if latest, _ := repo.Latest(ctx); latest.Phase != domain.PhaseConfirmed {
		t.Errorf("phase = %s", latest.Phase)
	}
	if m, err := system.ReadMarker(p); m != nil || err != nil {
		t.Errorf("still in the way: %+v %v", m, err)
	}
}

// A guess is worse than waiting when the database can't be asked.
func TestBrokenMarker_StaysWhenNobodyKnows(t *testing.T) {
	a, _, p := newApplier(t)
	spoil(t, p)
	if did, err := a.Rollback(context.Background(), true); did || !errors.Is(err, system.ErrMarkerBroken) {
		t.Errorf("did %v %v", did, err)
	}
}

// A snapshot that can't be read is the same on every try, so it gets three too.
func TestRollback_GivesUpOnABrokenSnapshot(t *testing.T) {
	ctx := context.Background()
	a, repo, p := newApplier(t)
	if _, err := a.Apply(ctx, noopPlan(), false); err != nil {
		t.Fatal(err)
	}
	m, _ := system.ReadMarker(p)
	if err := os.WriteFile(m.Snapshot, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	for range system.MaxRollbackAttempts {
		if _, err := a.Rollback(ctx, false); err == nil {
			t.Fatal("no error")
		}
	}
	if m, _ := system.ReadMarker(p); m != nil {
		t.Errorf("still armed: %+v", m)
	}
	if latest, _ := repo.Latest(ctx); latest.Phase != domain.PhaseFailed {
		t.Errorf("phase = %s", latest.Phase)
	}
}
