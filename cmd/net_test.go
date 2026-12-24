package cmd

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/spf13/cobra"
	"gorm.io/driver/sqlite"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"

	"github.com/nasnet-community/nasnet-panel-linux/internal/network/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/network/repository"
	"github.com/nasnet-community/nasnet-panel-linux/internal/network/system"
	"github.com/nasnet-community/nasnet-panel-linux/internal/network/usecase"
)

func TestNetCmd_Shape(t *testing.T) {
	c := newNetCmd()
	if c.Use != "net" {
		t.Errorf("Use = %q", c.Use)
	}
	var rollback *cobra.Command
	for _, sub := range c.Commands() {
		if strings.HasPrefix(sub.Use, "rollback") {
			rollback = sub
		}
	}
	if rollback == nil {
		t.Fatal("no rollback subcommand")
	}
	f := rollback.Flags().Lookup("if-expired")
	if f == nil {
		t.Fatal("no --if-expired flag")
	}
	if f.Value.String() != "false" {
		t.Errorf("--if-expired default = %q, want false", f.Value.String())
	}
	// The timer's only documentation for the next operator.
	if rollback.Long == "" {
		t.Error("rollback has no Long description")
	}
}

// Timer runs this ~8,640x/day with nothing pending; must exit 0 without a DB.
func TestRunNetRollback_NoMarkerExitsZeroWithoutADatabase(t *testing.T) {
	t.Setenv("NASNET_STATE_DIR", t.TempDir())
	if err := runNetRollback(true); err != nil {
		t.Fatalf("no-marker fast path returned an error: %v", err)
	}
}

func TestRollbackDue(t *testing.T) {
	paths := system.Paths{StateDir: t.TempDir()}
	past := system.Marker{PlanID: 3, DeadlineUnix: time.Now().Add(-time.Second).Unix()}
	future := system.Marker{PlanID: 3, DeadlineUnix: time.Now().Add(time.Minute).Unix()}
	for name, c := range map[string]struct {
		m         system.Marker
		ifExpired bool
		want      bool
	}{
		"over": {past, true, true}, "still open": {future, true, false}, "asked by hand": {future, false, true},
	} {
		if err := system.WriteMarker(paths, c.m); err != nil {
			t.Fatal(err)
		}
		if m, due, err := rollbackDue(paths, c.ifExpired); due != c.want || err != nil || m == nil {
			t.Errorf("%s: %+v %v %v", name, m, due, err)
		}
	}
	// A power cut can leave an empty file. It used to stop the timer for good.
	if err := os.WriteFile(system.MarkerPath(paths), nil, 0o600); err != nil {
		t.Fatal(err)
	}
	if _, due, err := rollbackDue(paths, true); !due || err != nil {
		t.Errorf("an empty marker: %v %v", due, err)
	}
}

// The panel is dead here: only the database, the snapshot and the marker are left.
func TestRollbackByTheTimer_PutsTheWifiRowsBack(t *testing.T) {
	t.Setenv("PATH", "") // a CI runner has a real systemctl
	db, err := gorm.Open(sqlite.Open(filepath.Join(t.TempDir(), "net.db")),
		&gorm.Config{Logger: logger.Default.LogMode(logger.Silent)})
	if err != nil {
		t.Fatal(err)
	}
	if err := db.AutoMigrate(&domain.NetworkInterface{}, &domain.LANConfig{}, &domain.WifiConfig{},
		&domain.VPNProfile{}, &domain.NasNetVPN{}, &domain.ApplyRecord{}); err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	wifi := repository.NewWifiRepository(db)
	old := domain.WifiConfig{InterfaceID: 7, Mode: "station", SSID: "line", PSK: "old-secret-1", Enabled: true}
	if err := wifi.Save(ctx, &old); err != nil {
		t.Fatal(err)
	}

	paths := system.Paths{StateDir: t.TempDir(), CloudInitDir: t.TempDir()}
	be := system.NewFakeBackend()
	panel := &system.Applier{Paths: paths, Repo: repository.NewApplyRepository(db), Now: time.Now,
		Snap: usecase.NewSnapshotter(usecase.Deps{Backend: be, Paths: paths, WifiRepo: wifi})}
	rec, err := panel.Apply(ctx, system.Plan{Ops: []system.Op{{Desc: "home Wi-Fi",
		Do: func(ctx context.Context) error {
			return wifi.ReplaceAll(ctx, []domain.WifiConfig{{InterfaceID: 7, Mode: "ap",
				SSID: "Home", PSK: "new-secret-1", Band: "2g", Enabled: true}})
		}}}}, false)
	if err != nil {
		t.Fatal(err)
	}

	timer := rollbackApplier(db, be, paths)
	timer.Snap.Nft = nil // no nft on a test machine
	timer.Reload = nil
	timer.Now = func() time.Time { return rec.Deadline.Add(time.Second) }
	if did, err := timer.Rollback(ctx, true); err != nil || !did {
		t.Fatalf("rollback: did=%v err=%v", did, err)
	}
	rows, err := wifi.List(ctx)
	if err != nil || len(rows) != 1 {
		t.Fatalf("rows = %+v, %v", rows, err)
	}
	if rows[0].Mode != "station" || rows[0].SSID != "line" || rows[0].PSK != old.PSK {
		t.Fatalf("the timer left the new Wi-Fi in place: mode=%s ssid=%s", rows[0].Mode, rows[0].SSID)
	}
}

// Only the setup that closed the panel's login opens it again. Any other change
// that didn't work must leave it closed.
func TestRollbackByTheTimer_KnowsWhoClosedThePanel(t *testing.T) {
	t.Setenv("PATH", "")
	ctx := context.Background()
	for name, c := range map[string]struct {
		before bool
		setup  bool // it says what was set before
		sets   bool
		want   bool
	}{
		"a setup closed it":            {before: false, setup: true, sets: true, want: false},
		"it was closed before":         {before: true, setup: true, sets: true, want: true},
		"a setup without a home":       {before: true, setup: true, sets: false, want: true},
		"another change, closed":       {before: true, sets: true, want: true},
		"another change, never closed": {before: false, sets: false, want: false},
	} {
		t.Run(name, func(t *testing.T) {
			db, err := gorm.Open(sqlite.Open(filepath.Join(t.TempDir(), "net.db")),
				&gorm.Config{Logger: logger.Default.LogMode(logger.Silent)})
			if err != nil {
				t.Fatal(err)
			}
			if err := db.AutoMigrate(&domain.NetworkInterface{}, &domain.LANConfig{}, &domain.WifiConfig{},
				&domain.VPNProfile{}, &domain.NasNetVPN{}, &domain.ApplyRecord{}); err != nil {
				t.Fatal(err)
			}
			lans := repository.NewLANRepository(db)
			if err := lans.SetPanelHomeOnly(ctx, c.before); err != nil {
				t.Fatal(err)
			}
			paths := system.Paths{StateDir: t.TempDir(), CloudInitDir: t.TempDir()}
			be := system.NewFakeBackend()
			panel := &system.Applier{Paths: paths, Repo: repository.NewApplyRepository(db), Now: time.Now,
				Snap: usecase.NewSnapshotter(usecase.Deps{Backend: be, Paths: paths, LANRepo: lans})}
			plan := system.Plan{Ops: []system.Op{{Desc: "home", Do: func(ctx context.Context) error { return lans.SetPanelHomeOnly(ctx, c.sets) }}}}
			if c.setup {
				plan.Snapshot = func(_ context.Context, s *system.Snapshot) error {
					s.PanelHomeOnly = &c.before
					return nil
				}
			}
			rec, err := panel.Apply(ctx, plan, false)
			if err != nil {
				t.Fatal(err)
			}
			timer := rollbackApplier(db, be, paths)
			timer.Snap.Nft, timer.Reload = nil, nil
			timer.Now = func() time.Time { return rec.Deadline.Add(time.Second) }
			if did, err := timer.Rollback(ctx, true); err != nil || !did {
				t.Fatalf("rollback: did=%v err=%v", did, err)
			}
			if lan, err := lans.Get(ctx); err != nil || lan.PanelHomeOnly != c.want {
				t.Errorf("closed: %v, want %v (%v)", lan.PanelHomeOnly, c.want, err)
			}
		})
	}
}
