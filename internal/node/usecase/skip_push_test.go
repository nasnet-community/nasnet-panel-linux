package usecase

import (
	"context"
	"testing"
	"time"

	"github.com/glebarez/sqlite"
	"github.com/nasnet-community/nasnet-panel-linux/internal/node/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/node/repository"
	sniUC "github.com/nasnet-community/nasnet-panel-linux/internal/sni/usecase"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"
)

type noSNI struct{ sniUC.SNIUsecase }

func (noSNI) UnlinkInbound(context.Context, uint) error { return nil }

// Turning a connection on and giving it its tunnel is one change for the node:
// with the first half alone people would leave from the wrong place.
func TestSeveralChangesInOneConfig(t *testing.T) {
	db, err := gorm.Open(sqlite.Open(":memory:"), &gorm.Config{DisableForeignKeyConstraintWhenMigrating: true, Logger: logger.Default.LogMode(logger.Silent)})
	if err != nil {
		t.Fatal(err)
	}
	conn, err := db.DB()
	if err != nil {
		t.Fatal(err)
	}
	conn.SetMaxOpenConns(1)
	t.Cleanup(func() { _ = conn.Close() })
	if err := db.AutoMigrate(&domain.Node{}, &domain.Inbound{}, &domain.Host{}, &domain.Outbound{}, &domain.RoutingRule{},
		&domain.ReverseProxy{}, &domain.BalancingRule{}, &domain.ReverseTunnel{}); err != nil {
		t.Fatal(err)
	}
	router, vps, people := uint(1), uint(2), uint(20)
	in := realityInbound(people, vps, "people-vps")
	in.IsDisabled = true
	for _, row := range []any{
		&domain.Node{ID: router, Name: "home", UUID: "n1", ConnectMode: domain.ConnectModeLocal, IsActive: true},
		&domain.Node{ID: vps, Name: "vps", UUID: "n2", IP: "192.0.2.45", ConnectMode: domain.ConnectModeDirect, IsActive: true}, in,
	} {
		if err := db.Create(row).Error; err != nil {
			t.Fatal(err)
		}
	}
	u := &nodeUsecase{nodeRepo: repository.NewNodeRepository(db), accountRepo: noAccounts{}, sniUsecase: noSNI{}, routerMode: true}
	u.localNodeID.Store(uint32(router))

	// Nobody answers here, but a push that is tried leaves its state.
	pushed := func() (n int) {
		time.Sleep(20 * time.Millisecond)
		u.pushStateMu.Lock()
		defer u.pushStateMu.Unlock()
		n, u.pushState = len(u.pushState), nil
		return n
	}
	var tunnel uint
	steps := []struct {
		name string
		do   func(ctx context.Context) error
		to   int // how many nodes get a config, when nobody asks to wait
	}{
		{"turn on", func(ctx context.Context) error { _, err := u.ToggleInboundDisabled(ctx, people); return err }, 1},
		{"make the tunnel", func(ctx context.Context) error {
			v, err := u.CreateReverseTunnel(ctx, &domain.ReverseTunnel{Name: "home", PortalNodeID: &vps, PortalInboundID: &people, InboundTags: []string{in.Tag}, BridgeNodeID: &router})
			if err == nil {
				tunnel = v.ID
			}
			return err
		}, 2},
		{"delete the tunnel", func(ctx context.Context) error { return u.DeleteReverseTunnel(ctx, tunnel) }, 2},
		{"turn off", func(ctx context.Context) error { _, err := u.ToggleInboundDisabled(ctx, people); return err }, 1},
	}
	for _, step := range steps {
		if err := step.do(t.Context()); err != nil {
			t.Fatalf("%s: %v", step.name, err)
		}
		if n := pushed(); n != step.to {
			t.Errorf("%s: %d configs, want %d", step.name, n, step.to)
		}
	}
	for _, step := range steps {
		if err := step.do(ContextWithSkipPush(t.Context())); err != nil {
			t.Fatalf("%s, quietly: %v", step.name, err)
		}
		if n := pushed(); n != 0 {
			t.Errorf("%s: %d configs go out all the same", step.name, n)
		}
	}
	in.Port = 8443
	if err := u.UpdateInbound(ContextWithSkipPush(t.Context()), in); err != nil || pushed() != 0 {
		t.Errorf("another port: %v", err)
	}
	if got, err := u.GetInbound(t.Context(), people); err != nil || got.Port != 8443 {
		t.Errorf("%+v %v", got, err)
	}
}
