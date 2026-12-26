package cmd

import (
	"path/filepath"
	"testing"

	"github.com/glebarez/sqlite"
	"gorm.io/gorm"

	networkDomain "github.com/nasnet-community/nasnet-panel-linux/internal/network/domain"
	networkUC "github.com/nasnet-community/nasnet-panel-linux/internal/network/usecase"
	settingDomain "github.com/nasnet-community/nasnet-panel-linux/internal/setting/domain"
)

// A backup from before the roles goes through migrateModels before the panel starts
// on it, so the move to failover has to be part of that.
func TestMigrateModels_MovesAnOldBackupToFailover(t *testing.T) {
	db, err := gorm.Open(sqlite.Open(filepath.Join(t.TempDir(), "old.db")), &gorm.Config{})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { raw, _ := db.DB(); _ = raw.Close() })
	if err := autoMigrate(db); err != nil {
		t.Fatal(err)
	}
	if err := db.Migrator().DropTable(&networkDomain.VPNTraffic{}); err != nil {
		t.Fatal(err)
	}
	way := func() string {
		var s settingDomain.Setting
		db.First(&s, "key = ?", networkUC.PoolStrategyKey)
		return s.Value
	}
	db.Create(&settingDomain.Setting{Key: networkUC.PoolStrategyKey, Value: "spread"})
	if err := migrateModels(db); err != nil || way() != "order" {
		t.Fatalf("%q, %v", way(), err)
	}
	// Only once: from now on sharing is somebody's choice
	db.Model(&settingDomain.Setting{}).Where("key = ?", networkUC.PoolStrategyKey).Update("value", "spread")
	if err := migrateModels(db); err != nil || way() != "spread" {
		t.Errorf("%q, %v", way(), err)
	}
}
