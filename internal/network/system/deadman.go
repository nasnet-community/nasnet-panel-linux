package system

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"

	"golang.org/x/sys/unix"
	"gorm.io/gorm"

	"github.com/nasnet-community/nasnet-panel-linux/internal/network/domain"
)

// ConfirmWindow is how long an applied change has to be confirmed before the dead-man reverts it
const ConfirmWindow = 90 * time.Second

// SetupWindow is longer: after a setup people move a cable or join a new Wi-Fi first.
const SetupWindow = 180 * time.Second

// panelStartWait is what a panel gets to come up after a reboot, before a change
// nobody could keep goes back.
const panelStartWait = 2 * time.Minute

// Marker is the arm state. Panel only writes/deletes it. (systemd timer acts, panel goes down)
type Marker struct {
	RequestID string `json:"request_id,omitempty"`
	PlanID    uint   `json:"plan_id"`
	Snapshot  string `json:"snapshot"`
	// DeadlineUnix decides only without the boot clock below: in a marker of an
	// older panel, or where the kernel has none.
	DeadlineUnix int64 `json:"deadline_unix"`
	// BootID and DeadlineUpMs are the same deadline on a clock that can't jump.
	BootID       string `json:"boot_id,omitempty"`
	DeadlineUpMs int64  `json:"deadline_up_ms,omitempty"`
	WindowSec    int64  `json:"window_sec,omitempty"`
	// Working: the change is still being made, so nobody can keep it yet.
	Working bool `json:"working,omitempty"`
	// VPNChosen: this change turns on a VPN someone picked by hand.
	VPNChosen bool `json:"vpn_chosen,omitempty"`
	// TokenHash lets the page at the new address keep a change without a login.
	// Only the hash: this file outlives the panel process.
	TokenHash string `json:"token_hash,omitempty"`
	// Failed restores. Absent in an older marker, which reads as zero.
	Attempts int `json:"attempts,omitempty"`
}

// A snapshot that cannot be restored fails the same way every ten seconds.
const MaxRollbackAttempts = 3

const gaveUp = "restore failed"

// GaveUp tells a change that couldn't be put back from one that was, by the
// error in its record.
func GaveUp(why string) bool { return strings.HasPrefix(why, gaveUp) }

// start gives the change its window from now on.
func (m *Marker) start(at Moment, window time.Duration) {
	m.DeadlineUnix, m.WindowSec = at.Wall.Add(window).Unix(), int64(window/time.Second)
	m.BootID, m.DeadlineUpMs = at.BootID, 0
	if at.BootID != "" {
		m.DeadlineUpMs = (at.Up + window).Milliseconds()
	}
}

func (m Marker) window() time.Duration {
	if m.WindowSec > 0 {
		return time.Duration(m.WindowSec) * time.Second
	}
	return ConfirmWindow
}

// Left is how long the change can still be kept.
func (m Marker) Left(at Moment) time.Duration {
	switch {
	case m.BootID == "" || at.BootID == "":
		return time.Unix(m.DeadlineUnix, 0).Sub(at.Wall)
	case m.BootID == at.BootID:
		return time.Duration(m.DeadlineUpMs)*time.Millisecond - at.Up
	case m.Working:
		return 0 // the power went in the middle, and half a change is no use
	}
	// Restarted since. The panel starts the window again once it answers, so this
	// end is for a panel that never does.
	return panelStartWait + m.window() - at.Up
}

func (m Marker) Expired(at Moment) bool { return m.Left(at) <= 0 }

// SecondsLeft is Left for a countdown.
func (m Marker) SecondsLeft(at Moment) int64 {
	return int64(max(0, m.Left(at)+time.Second-1) / time.Second)
}

// Deadline is Left on today's wall clock. It only moves when that clock did.
func (m Marker) Deadline(at Moment) int64 {
	now := at.Wall.Add(m.Left(at)).Unix()
	if d := now - m.DeadlineUnix; -2 < d && d < 2 {
		return m.DeadlineUnix
	}
	return now
}

func MarkerPath(p Paths) string { return filepath.Join(p.StateDir, "net-pending.json") }

func WriteMarker(p Paths, m Marker) error {
	b, err := json.Marshal(m)
	if err != nil {
		return fmt.Errorf("marshal marker: %w", err)
	}
	if err := WriteDurable(MarkerPath(p), b); err != nil {
		return fmt.Errorf("write marker: %w", err)
	}
	return nil
}

// ErrMarkerBroken is a marker nobody can read. The applier knows what to do.
var ErrMarkerBroken = errors.New("the note about the waiting change is unreadable")

// ReadMarker returns (nil, nil) when absent. Timer hits this ~8,640x/day.
func ReadMarker(p Paths) (*Marker, error) {
	b, err := os.ReadFile(MarkerPath(p))
	if err != nil {
		if os.IsNotExist(err) {
			return nil, nil
		}
		return nil, fmt.Errorf("read marker: %w", err)
	}
	var m Marker
	if err := json.Unmarshal(b, &m); err != nil {
		return nil, fmt.Errorf("%w: %w", ErrMarkerBroken, err)
	}
	return &m, nil
}

func DeleteMarker(p Paths) error {
	if err := os.Remove(MarkerPath(p)); err != nil && !os.IsNotExist(err) {
		return fmt.Errorf("delete marker: %w", err)
	}
	syncDir(p.StateDir) // or a power cut brings it back
	return nil
}

// Op is one network operation. Undo is only for effects a snapshot can't hold.
type Op struct {
	Desc string
	Do   func(context.Context) error
	Undo func(context.Context) error
}

// Plan is a dry run; the UI shows Descriptions() first.
type Plan struct {
	RequestID string
	Ops       []Op
	Verdicts  []domain.Verdict
	// Window is how long it waits to be kept. Zero means ConfirmWindow.
	Window time.Duration
	// TokenHash goes into the marker once the work is done.
	TokenHash string
	// VPNChosen is copied to the marker.
	VPNChosen bool
	// Snapshot adds what only this plan changes, before the first op.
	Snapshot func(context.Context, *Snapshot) error
}

func (p Plan) window() time.Duration {
	if p.Window > 0 {
		return p.Window
	}
	return ConfirmWindow
}

func (p Plan) Descriptions() []string {
	out := make([]string, 0, len(p.Ops))
	for _, o := range p.Ops {
		out = append(out, o.Desc)
	}
	return out
}

// ApplyRecorder is the slice of ApplyRepository this needs.
type ApplyRecorder interface {
	Create(ctx context.Context, r *domain.ApplyRecord) error
	Latest(ctx context.Context) (*domain.ApplyRecord, error)
	SetPhase(ctx context.Context, id uint, phase domain.ApplyPhase, errMsg string) error
}

// Applier runs the two-phase commit: snapshot, apply, arm, confirm or revert.
type Applier struct {
	Snap  *Snapshotter
	Repo  ApplyRecorder
	Paths Paths
	// Reload makes networkd re-read its config.
	Reload func(context.Context) error
	// Now is injectable so tests skip the 90s wait. It is only a wall clock.
	Now func() time.Time
	// Clock is both clocks. Nil uses the real ones.
	Clock func() Moment
	// Before runs under the lock, ahead of the snapshot: the search for lines
	// has to be gone by then.
	Before func(context.Context)
	// OnRollback lets the caller emit wan.apply_rolled_back.
	OnRollback func(planID uint)
}

// Routing tables this feature owns. Miss one and a revert leaves a stale
// default inside it. 207-210 are the pool's per-WAN slices, 211-213 the
// backup domestic lines.
var tablesToSnapshot = []int{201, 202, WGTable, 204, 205, 206, 207, 208, 209, 210, 211, 212, 213}

// Moment is now, on the applier's clocks.
func (a *Applier) Moment() Moment {
	switch {
	case a.Clock != nil:
		return a.Clock()
	case a.Now != nil:
		return Moment{Wall: a.Now()}
	}
	return Now()
}

// marker reads the waiting change, and repairs the note a power cut spoiled.
func (a *Applier) marker(ctx context.Context) (*Marker, error) {
	m, err := ReadMarker(a.Paths)
	if !errors.Is(err, ErrMarkerBroken) {
		return m, err
	}
	rec, recErr := a.Repo.Latest(ctx)
	if recErr != nil && !errors.Is(recErr, gorm.ErrRecordNotFound) {
		return nil, fmt.Errorf("%w (and no record to go by: %v)", err, recErr)
	}
	if recErr != nil || rec.Phase == domain.PhaseConfirmed || rec.Phase == domain.PhaseRolledBack {
		return nil, DeleteMarker(a.Paths)
	}
	// The window is lost, so it counts like one from before a restart.
	m = &Marker{PlanID: rec.ID, RequestID: rec.RequestID, Snapshot: snapshotPath(a.Paths, rec.ID),
		BootID: "unknown", WindowSec: int64(SetupWindow / time.Second), Working: rec.Phase != domain.PhaseApplied}
	return m, WriteMarker(a.Paths, *m)
}

func snapshotPath(p Paths, planID uint) string {
	return filepath.Join(p.StateDir, fmt.Sprintf("snap-%d.json", planID))
}

// Apply snapshots, runs ops in order, reloads, arms. A failing op restores now, not in 90s.
func (a *Applier) Apply(ctx context.Context, p Plan, performedTakeover bool) (*domain.ApplyRecord, error) {
	unlock, err := TryNetworkLock(a.Paths)
	if err != nil {
		return nil, err
	}
	defer unlock()
	// One armed change at a time: a second apply orphans the first snapshot.
	m, err := a.marker(ctx)
	if err != nil {
		return nil, fmt.Errorf("read dead-man: %w", err)
	}
	if m != nil {
		return nil, fmt.Errorf("plan %d is still armed; confirm it or let it revert first", m.PlanID)
	}
	if a.Before != nil {
		a.Before(ctx)
	}

	rec := &domain.ApplyRecord{
		NodeID:            1,
		RequestID:         p.RequestID,
		Phase:             domain.PhasePlanned,
		Ops:               p.Descriptions(),
		PerformedTakeover: performedTakeover,
	}
	if err := a.Repo.Create(ctx, rec); err != nil {
		return nil, fmt.Errorf("record plan: %w", err)
	}

	snap, err := a.Snap.Capture(ctx, tablesToSnapshot)
	if err != nil {
		_ = a.Repo.SetPhase(ctx, rec.ID, domain.PhaseFailed, err.Error())
		return nil, fmt.Errorf("snapshot: %w", err)
	}
	if p.Snapshot != nil {
		if err := p.Snapshot(ctx, snap); err != nil {
			_ = a.Repo.SetPhase(ctx, rec.ID, domain.PhaseFailed, err.Error())
			return nil, fmt.Errorf("snapshot: %w", err)
		}
	}
	snapPath := snapshotPath(a.Paths, rec.ID)
	if err := a.Snap.Save(snap, snapPath); err != nil {
		_ = a.Repo.SetPhase(ctx, rec.ID, domain.PhaseFailed, err.Error())
		return nil, fmt.Errorf("save snapshot: %w", err)
	}
	rec.SnapshotPath = snapPath

	// Arm before the first mutation: a crash or severed request during apply
	// must leave the standalone timer enough information to restore intent.
	marker := Marker{PlanID: rec.ID, RequestID: rec.RequestID, Snapshot: snapPath,
		Working: true, VPNChosen: p.VPNChosen}
	marker.start(a.Moment(), p.window())
	if err := WriteMarker(a.Paths, marker); err != nil {
		_ = a.Repo.SetPhase(ctx, rec.ID, domain.PhaseFailed, err.Error())
		return nil, fmt.Errorf("arm dead-man: %w", err)
	}
	restoreFailure := func(cause error) (*domain.ApplyRecord, error) {
		recovery, cancel := context.WithTimeout(context.WithoutCancel(ctx), time.Minute)
		defer cancel()
		if err := a.Snap.Restore(recovery, snap); err != nil {
			cause = fmt.Errorf("%w (restore also failed; automatic recovery remains armed: %v)", cause, err)
		} else if err := DeleteMarker(a.Paths); err != nil {
			cause = fmt.Errorf("%w (disarm: %v)", cause, err)
		}
		_ = a.Repo.SetPhase(recovery, rec.ID, domain.PhaseFailed, cause.Error())
		return nil, cause
	}
	for _, op := range p.Ops {
		if err := op.Do(ctx); err != nil {
			return restoreFailure(fmt.Errorf("op %q: %w", op.Desc, err))
		}
	}
	if a.Reload != nil {
		if err := a.Reload(ctx); err != nil {
			return restoreFailure(fmt.Errorf("networkctl reload: %w", err))
		}
	}
	// Give the operator the full window once all operations have finished.
	at := a.Moment()
	marker.start(at, p.window())
	// Only from here on can it be kept.
	marker.Working, marker.TokenHash = false, p.TokenHash
	if err := WriteMarker(a.Paths, marker); err != nil {
		return restoreFailure(fmt.Errorf("update dead-man: %w", err))
	}

	deadline := at.Wall.Add(p.window())
	rec.Deadline, rec.Window = &deadline, p.window()
	rec.Phase = domain.PhaseApplied
	if err := a.Repo.SetPhase(ctx, rec.ID, domain.PhaseApplied, ""); err != nil {
		return restoreFailure(fmt.Errorf("record applied: %w", err))
	}
	return rec, nil
}

// restoreFailed disarms once the budget is spent, or the timer retries forever.
func (a *Applier) restoreFailed(ctx context.Context, m *Marker, cause error) error {
	m.Attempts++
	if m.Attempts < MaxRollbackAttempts {
		if werr := WriteMarker(a.Paths, *m); werr != nil {
			return fmt.Errorf("restore: %w (recording the attempt also failed: %v)", cause, werr)
		}
		return fmt.Errorf("restore: %w (attempt %d of %d)", cause, m.Attempts, MaxRollbackAttempts)
	}

	// Noted before the marker goes: gone without a note reads as put back.
	msg := fmt.Sprintf(gaveUp+" %d times, giving up: %v", m.Attempts, cause)
	perr := a.Repo.SetPhase(ctx, m.PlanID, domain.PhaseFailed, msg)
	if derr := DeleteMarker(a.Paths); derr != nil {
		return fmt.Errorf("restore: %w (disarming also failed: %v)", cause, derr)
	}
	if perr != nil {
		return fmt.Errorf("%s (recording it also failed: %v)", msg, perr)
	}
	return errors.New(msg)
}

// Rearm starts the window again after a reboot: nobody could keep the change
// while the router was away.
func (a *Applier) Rearm(ctx context.Context) error {
	unlock, err := TryNetworkLock(a.Paths)
	if err != nil {
		return err
	}
	defer unlock()
	m, err := a.marker(ctx)
	if err != nil || m == nil {
		return err
	}
	at := a.Moment()
	if m.BootID == "" || at.BootID == "" || m.BootID == at.BootID || m.Expired(at) {
		return nil
	}
	m.start(at, m.window())
	return WriteMarker(a.Paths, *m)
}

// Confirm disarms the dead-man.
func (a *Applier) Confirm(ctx context.Context, planID uint) error {
	unlock, err := TryNetworkLock(a.Paths)
	if err != nil {
		return err
	}
	defer unlock()
	m, err := a.marker(ctx)
	if err != nil {
		return err
	}
	if m == nil {
		return fmt.Errorf("nothing to confirm")
	}
	if planID != 0 && m.PlanID != planID {
		return fmt.Errorf("marker is for plan %d, not %d", m.PlanID, planID)
	}
	if m.Working {
		return domain.ErrStillApplying
	}
	if m.Expired(a.Moment()) {
		return fmt.Errorf("confirmation window expired; waiting for rollback")
	}
	if err := a.Repo.SetPhase(ctx, m.PlanID, domain.PhaseConfirmed, ""); err != nil {
		return err
	}
	return DeleteMarker(a.Paths)
}

// ErrStillArmed passes once the waiting change is kept or undone.
var ErrStillArmed = errors.New("a change can still be undone")

// Settled runs do when nothing can be undone any more, and removes the snapshots
// first. They hold the keys of every VPN and Wi-Fi there was.
func (a *Applier) Settled(ctx context.Context, do func(context.Context) error) error {
	unlock, err := TryNetworkLock(a.Paths)
	if err != nil {
		return err
	}
	defer unlock()
	m, err := ReadMarker(a.Paths)
	if err != nil {
		return err
	}
	if m != nil {
		return ErrStillArmed
	}
	old, err := filepath.Glob(filepath.Join(a.Paths.StateDir, "snap-*.json*"))
	if err != nil {
		return err
	}
	for _, path := range old {
		if err := os.Remove(path); err != nil && !os.IsNotExist(err) {
			return fmt.Errorf("remove an old snapshot: %w", err)
		}
	}
	syncDir(a.Paths.StateDir)
	return do(ctx)
}

// Rollback restores the armed snapshot. ifExpired no-ops before the deadline.
func (a *Applier) Rollback(ctx context.Context, ifExpired bool) (bool, error) {
	return a.RollbackPlan(ctx, ifExpired, 0)
}

// RollbackPlan prevents an old browser's Revert button undoing a newer plan.
func (a *Applier) RollbackPlan(ctx context.Context, ifExpired bool, planID uint) (bool, error) {
	unlock, err := TryNetworkLock(a.Paths)
	if err != nil {
		return false, err
	}
	defer unlock()
	m, err := a.marker(ctx)
	if err != nil {
		return false, err
	}
	if m == nil {
		if planID != 0 {
			return false, fmt.Errorf("plan %d is no longer pending; refresh to check its result", planID)
		}
		return false, nil
	}
	if planID != 0 && m.PlanID != planID {
		return false, fmt.Errorf("marker is for plan %d, not %d", m.PlanID, planID)
	}
	if ifExpired && !m.Expired(a.Moment()) {
		return false, nil
	}

	snap, err := LoadSnapshot(m.Snapshot)
	if err != nil {
		return false, a.restoreFailed(ctx, m, fmt.Errorf("load snapshot %s: %w", m.Snapshot, err))
	}
	if err := a.Snap.Restore(ctx, snap); err != nil {
		return false, a.restoreFailed(ctx, m, err)
	}
	if a.Reload != nil {
		if err := a.Reload(ctx); err != nil {
			return false, a.restoreFailed(ctx, m, err)
		}
	}
	if err := DeleteMarker(a.Paths); err != nil {
		return false, err
	}
	if err := a.Repo.SetPhase(ctx, m.PlanID, domain.PhaseRolledBack, "confirm window expired"); err != nil {
		return true, fmt.Errorf("record rollback: %w", err)
	}
	if a.OnRollback != nil {
		a.OnRollback(m.PlanID)
	}
	return true, nil
}

// ReloadNetworkd is the production Reload. it won't remove stale files under /run/systemd/network
func ReloadNetworkd(ctx context.Context) error {
	out, err := exec.CommandContext(ctx, "networkctl", "reload").CombinedOutput()
	if err != nil {
		return fmt.Errorf("networkctl reload: %w (output: %s)", err, strings.TrimSpace(string(out)))
	}
	return nil
}

// ErrNetworkBusy passes by itself, so it is worth another try.
var ErrNetworkBusy = errors.New("another network operation is in progress")

// TryNetworkLock coordinates the panel, health reconciliation and standalone timer.
// flock is released by the kernel if either process dies.
func TryNetworkLock(paths Paths) (func(), error) {
	if err := os.MkdirAll(paths.StateDir, 0o750); err != nil {
		return nil, err
	}
	f, err := os.OpenFile(filepath.Join(paths.StateDir, "net-apply.lock"), os.O_CREATE|os.O_RDWR, 0o600)
	if err != nil {
		return nil, err
	}
	if err := unix.Flock(int(f.Fd()), unix.LOCK_EX|unix.LOCK_NB); err != nil {
		_ = f.Close()
		return nil, fmt.Errorf("%w: %w", ErrNetworkBusy, err)
	}
	return func() { _ = unix.Flock(int(f.Fd()), unix.LOCK_UN); _ = f.Close() }, nil
}
