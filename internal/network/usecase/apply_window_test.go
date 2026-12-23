package usecase

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"testing"
	"time"

	"github.com/nasnet-community/nasnet-panel-linux/internal/network/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/network/system"
)

func TestApply_EachPlanHasItsOwnWindowCountedFromTheEndOfTheWork(t *testing.T) {
	for _, c := range []struct {
		name   string
		window time.Duration
		want   time.Duration
	}{{"any change", 0, 90 * time.Second}, {"a setup", system.SetupWindow, 180 * time.Second}} {
		t.Run(c.name, func(t *testing.T) {
			a, _, p := newApplier(t)
			now := time.Unix(1_800_000_000, 0)
			a.Now = func() time.Time { return now }
			plan := system.Plan{Window: c.window, Ops: []system.Op{{Desc: "slow", Do: func(context.Context) error {
				m, err := system.ReadMarker(p)
				if err != nil || m == nil || m.DeadlineUnix != now.Add(c.want).Unix() {
					t.Fatalf("armed with %+v (%v) before the work", m, err)
				}
				now = now.Add(70 * time.Second)
				return nil
			}}}}
			rec, err := a.Apply(context.Background(), plan, false)
			if err != nil {
				t.Fatal(err)
			}
			if got := rec.Deadline.Sub(now); got != c.want {
				t.Fatalf("window after the work = %v, want %v", got, c.want)
			}
			m, _ := system.ReadMarker(p)
			if m.DeadlineUnix != rec.Deadline.Unix() {
				t.Fatalf("the timer reads %d, the panel says %d", m.DeadlineUnix, rec.Deadline.Unix())
			}
		})
	}
}

func TestApply_ThePlanAddsItsOwnThingsToTheSnapshot(t *testing.T) {
	a, _, p := newApplier(t)
	ran := false
	plan := system.Plan{TokenHash: "hash", Snapshot: func(_ context.Context, s *system.Snapshot) error {
		if ran {
			t.Fatal("asked after the work began")
		}
		s.DropProfiles = []uint{7}
		return nil
	}, Ops: []system.Op{{Desc: "work", Do: func(context.Context) error { ran = true; return nil }}}}
	rec, err := a.Apply(context.Background(), plan, false)
	if err != nil {
		t.Fatal(err)
	}
	b, err := os.ReadFile(rec.SnapshotPath)
	if err != nil {
		t.Fatal(err)
	}
	var snap system.Snapshot
	if err := json.Unmarshal(b, &snap); err != nil || len(snap.DropProfiles) != 1 || snap.DropProfiles[0] != 7 {
		t.Fatalf("snapshot = %+v %v", snap.DropProfiles, err)
	}
	if m, _ := system.ReadMarker(p); m == nil || m.TokenHash != "hash" {
		t.Fatalf("marker = %+v", m)
	}
}

func TestApply_AFailedSnapshotStartsNothing(t *testing.T) {
	a, repo, p := newApplier(t)
	plan := system.Plan{Snapshot: func(context.Context, *system.Snapshot) error { return errors.New("no disk") },
		Ops: []system.Op{{Desc: "work", Do: func(context.Context) error { t.Fatal("ran anyway"); return nil }}}}
	if _, err := a.Apply(context.Background(), plan, false); err == nil {
		t.Fatal("no error")
	}
	if m, _ := system.ReadMarker(p); m != nil {
		t.Fatalf("armed: %+v", m)
	}
	if repo.records[0].Phase != domain.PhaseFailed {
		t.Fatalf("phase = %s", repo.records[0].Phase)
	}
}
