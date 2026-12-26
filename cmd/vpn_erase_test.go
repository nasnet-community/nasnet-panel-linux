package cmd

import (
	"bytes"
	"context"
	"errors"
	"os"
	"path/filepath"
	"testing"

	"github.com/glebarez/sqlite"
	"gorm.io/gorm"

	"github.com/nasnet-community/nasnet-panel-linux/config"
	networkDomain "github.com/nasnet-community/nasnet-panel-linux/internal/network/domain"
	networkSystem "github.com/nasnet-community/nasnet-panel-linux/internal/network/system"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/database"
)

// A box from before deleting erased anything: one VPN deleted, one in use, and
// the snapshots of old changes.
func TestEraseOldVPNKeys(t *testing.T) {
	dir := t.TempDir()
	paths := networkSystem.Paths{StateDir: filepath.Join(dir, "state")}
	file := filepath.Join(dir, "panel.db")
	ctx := context.Background()

	old, err := gorm.Open(sqlite.Open(file+"?_pragma=journal_mode(WAL)&_pragma=secure_delete(0)"), &gorm.Config{})
	if err != nil {
		t.Fatal(err)
	}
	if err := old.AutoMigrate(&networkDomain.VPNProfile{}); err != nil {
		t.Fatal(err)
	}
	gone := networkDomain.VPNProfile{Name: "gone", Config: `{"private_key":"OLDKEY"}`}
	kept := networkDomain.VPNProfile{Name: "kept", Config: `{"private_key":"OLDKEY, before an edit"}`}
	old.Create(&gone)
	old.Create(&kept)
	old.Model(&kept).Update("config", `{"private_key":"NEWKEY"}`)
	old.Delete(&gone)
	raw, _ := old.DB()
	_ = raw.Close()
	if err := os.MkdirAll(paths.StateDir, 0o750); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"snap-3.json", "snap-4.json", "net-detect.json"} {
		if err := os.WriteFile(filepath.Join(paths.StateDir, name), []byte("OLDKEY"), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	was, driver := database.DB, database.DriverName
	db, err := database.Connect(&config.DatabaseConfig{Driver: "sqlite", Path: file})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		database.DB, database.DriverName = was, driver
		raw, _ := db.DB()
		_ = raw.Close()
	})
	has := func(text string) bool {
		a, _ := os.ReadFile(file)
		b, _ := os.ReadFile(file + "-wal")
		return bytes.Contains(append(a, b...), []byte(text))
	}

	// Its delete can still be undone.
	if err := networkSystem.WriteMarker(paths, networkSystem.Marker{PlanID: 4, Snapshot: filepath.Join(paths.StateDir, "snap-4.json")}); err != nil {
		t.Fatal(err)
	}
	if err := eraseOldVPNKeys(ctx, db, paths); !errors.Is(err, networkSystem.ErrStillArmed) {
		t.Fatalf("err = %v", err)
	}
	var row networkDomain.VPNProfile
	if db.Unscoped().First(&row, gone.ID); row.Config != gone.Config {
		t.Fatalf("no way back: %q", row.Config)
	}

	if err := networkSystem.DeleteMarker(paths); err != nil {
		t.Fatal(err)
	}
	if err := eraseOldVPNKeys(ctx, db, paths); err != nil {
		t.Fatal(err)
	}
	if has("OLDKEY") || !has("NEWKEY") {
		t.Errorf("the old keys are there: %v, the one in use: %v", has("OLDKEY"), has("NEWKEY"))
	}
	left, _ := filepath.Glob(filepath.Join(paths.StateDir, "*.json"))
	if len(left) != 1 || filepath.Base(left[0]) != "net-detect.json" {
		t.Errorf("files left: %v", left)
	}
}

// Rewriting the database needs room for a second one. Without it the keys in the
// rows go all the same.
func TestEraseOldVPNKeys_WithoutRoomToRewrite(t *testing.T) {
	dir := t.TempDir()
	db, err := gorm.Open(sqlite.Open(filepath.Join(dir, "panel.db")+"?_pragma=secure_delete(1)"), &gorm.Config{})
	if err != nil {
		t.Fatal(err)
	}
	if err := db.AutoMigrate(&networkDomain.VPNProfile{}); err != nil {
		t.Fatal(err)
	}
	gone := networkDomain.VPNProfile{Name: "gone", Config: "OLDKEY"}
	db.Create(&gone)
	db.Delete(&gone)
	full := errors.New("database or disk is full")
	if err := db.Callback().Raw().Before("gorm:raw").Register("full", func(tx *gorm.DB) {
		if tx.Statement.SQL.String() == "VACUUM" {
			_ = tx.AddError(full)
		}
	}); err != nil {
		t.Fatal(err)
	}
	if err := eraseOldVPNKeys(context.Background(), db, networkSystem.Paths{StateDir: dir}); !errors.Is(err, full) {
		t.Errorf("nobody hears of it: %v", err)
	}
	var row networkDomain.VPNProfile
	if db.Unscoped().First(&row, gone.ID); row.Config == "OLDKEY" {
		t.Error("the key is still in its row")
	}
}
