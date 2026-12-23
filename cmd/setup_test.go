package cmd

import (
	"context"
	"path/filepath"
	"strings"
	"testing"

	"github.com/glebarez/sqlite"
	networkDomain "github.com/nasnet-community/nasnet-panel-linux/internal/network/domain"
	"gorm.io/gorm"
)

// Whatever writes a settings row first would make a new install look old.
func TestSetupIsSeededBeforeTheSettings(t *testing.T) {
	src := readSource(t, "bootstrap.go")
	seed := strings.Index(src, "setupUC.Seed(")
	for _, later := range []string{"adoptInstalledXray(context", "settingUsecase.SeedDefaults("} {
		if at := strings.Index(src, later); seed < 0 || at < seed {
			t.Errorf("the setup state is seeded at %d, after %s at %d", seed, later, at)
		}
	}
}

func TestSetupReachesTheHTTPLayerAndLinks(t *testing.T) {
	src := readSource(t, "root.go")
	for _, want := range []string{"Setup:              setupHttp.NewHandler(", "publicaddr.Use(setup.Address.Source())", "setup.Server.Start(bgCtx)", "setup.Server.Stop()", "setup.Server.WrapTLS(tlsCfg)"} {
		if !strings.Contains(src, want) {
			t.Errorf("root.go has no %s", want)
		}
	}
}

func TestRouterHasLines(t *testing.T) {
	ctx := context.Background()
	if routerHasLines(nil, false) != nil {
		t.Fatal("a VPN server has no lines to ask about")
	}
	db, err := gorm.Open(sqlite.Open(filepath.Join(t.TempDir(), "panel.db")), &gorm.Config{})
	if err != nil {
		t.Fatal(err)
	}
	defer func() {
		if c, err := db.DB(); err == nil {
			c.Close()
		}
	}()
	check := func(want bool) {
		t.Helper()
		if got, err := routerHasLines(db, true)(ctx); err != nil || got != want {
			t.Fatalf("got %v, %v; want %v", got, err, want)
		}
	}
	check(false) // before the network tables exist
	if err := db.AutoMigrate(&networkDomain.NetworkInterface{}); err != nil {
		t.Fatal(err)
	}
	db.Create(&networkDomain.NetworkInterface{NodeID: 1, Key: "a", IfName: "eth1", Role: networkDomain.RoleLAN})
	check(false)
	db.Create(&networkDomain.NetworkInterface{NodeID: 1, Key: "b", IfName: "eth0", Role: networkDomain.RoleWAN})
	check(true)
}

type keeper struct{}

func (keeper) ConfirmByToken(context.Context, string) error { return nil }

func TestSetupConfirmerIsOptional(t *testing.T) {
	if setupConfirmer(nil) != nil || setupConfirmer(struct{}{}) != nil {
		t.Error("a panel without a router got a confirmer")
	}
	if setupConfirmer(keeper{}) == nil {
		t.Error("the router's confirmer was missed")
	}
}
