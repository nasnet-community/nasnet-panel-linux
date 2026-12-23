package cmd

import (
	"context"
	"errors"
	"path/filepath"
	"strings"
	"testing"

	"github.com/glebarez/sqlite"
	auditDomain "github.com/nasnet-community/nasnet-panel-linux/internal/audit/domain"
	coreDomain "github.com/nasnet-community/nasnet-panel-linux/internal/core/domain"
	coreRepository "github.com/nasnet-community/nasnet-panel-linux/internal/core/repository"
	networkDomain "github.com/nasnet-community/nasnet-panel-linux/internal/network/domain"
	networkUsecase "github.com/nasnet-community/nasnet-panel-linux/internal/network/usecase"
	nodeDomain "github.com/nasnet-community/nasnet-panel-linux/internal/node/domain"
	nodeUsecase "github.com/nasnet-community/nasnet-panel-linux/internal/node/usecase"
	settingDomain "github.com/nasnet-community/nasnet-panel-linux/internal/setting/domain"
	settingRepo "github.com/nasnet-community/nasnet-panel-linux/internal/setting/repository"
	setupDomain "github.com/nasnet-community/nasnet-panel-linux/internal/setup/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/setup/system"
	setupUC "github.com/nasnet-community/nasnet-panel-linux/internal/setup/usecase"
	sniDomain "github.com/nasnet-community/nasnet-panel-linux/internal/sni/domain"
	"github.com/sirupsen/logrus"
	"gorm.io/gorm"
)

// The router starts before the setup state does, and asks again until it's noted.
func TestLateSetupState(t *testing.T) {
	ctx := context.Background()
	late := &lateSetupState{}
	if err := late.MarkApplied(ctx, "two_lines"); !errors.Is(err, errSetupStateNotReady) {
		t.Fatalf("too early: %v", err)
	}
	db, err := gorm.Open(sqlite.Open(filepath.Join(t.TempDir(), "panel.db")), &gorm.Config{})
	if err != nil {
		t.Fatal(err)
	}
	if err := db.AutoMigrate(&settingDomain.Setting{}); err != nil {
		t.Fatal(err)
	}
	state := setupUC.NewStateService(setupUC.StateDeps{Repo: settingRepo.NewSettingRepository(db), Role: setupDomain.RoleRouter})
	late.to.Store(state)
	if err := late.MarkApplied(ctx, "starlink_only"); err != nil {
		t.Fatal(err)
	}
	if v, err := state.View(ctx); err != nil || v.Wizard != setupDomain.WizardDone || v.Setup != "starlink_only" {
		t.Errorf("view = %+v %v", v, err)
	}
	src := readSource(t, "root.go")
	router, stored := strings.Index(src, "SetupState: setupState"), strings.Index(src, "setupState.to.Store(setup.State)")
	if router < 0 || stored < router {
		t.Errorf("root.go hands the state over at %d, the router starts at %d", stored, router)
	}
}

type applied struct {
	networkUsecase.NetworkUsecase
	run *networkDomain.SetupRun
}

func (a applied) ApplySetup(context.Context, networkDomain.SetupRequest) ([]networkDomain.Verdict, *networkDomain.SetupRun, error) {
	return nil, a.run, nil
}

type names struct {
	auditDomain.AuditLogUsecase
	who []string
}

func (n *names) Log(_ context.Context, e *auditDomain.AuditLog) { n.who = append(n.who, e.ActorName) }

func TestTheRoutersSetupIsWhoeverPressedApply(t *testing.T) {
	db, err := gorm.Open(sqlite.Open(filepath.Join(t.TempDir(), "panel.db")), &gorm.Config{})
	if err != nil {
		t.Fatal(err)
	}
	if err := db.AutoMigrate(&settingDomain.Setting{}); err != nil {
		t.Fatal(err)
	}
	log := &names{}
	state := setupUC.NewStateService(setupUC.StateDeps{Repo: settingRepo.NewSettingRepository(db), Role: setupDomain.RoleRouter, Audit: log})
	// The browser may be gone before this is saved.
	asked, gone := context.WithCancel(auditDomain.WithActor(context.Background(), auditDomain.Actor{Name: "admin"}))
	gone()
	for _, run := range []*networkDomain.SetupRun{nil, {}} { // refused, then started
		if _, got, err := withNames(applied{run: run}, state).ApplySetup(asked, networkDomain.SetupRequest{}); err != nil || got != run {
			t.Fatalf("%v, %v", got, err)
		}
		if err := state.MarkApplied(context.Background(), "two_lines"); err != nil {
			t.Fatal(err)
		}
	}
	if len(log.who) != 2 || log.who[0] != "" || log.who[1] != "admin" {
		t.Errorf("finished by %q", log.who)
	}
	if withNames(nil, state) != nil {
		t.Error("a VPN server got a router")
	}
	if !strings.Contains(readSource(t, "root.go"), "withNames(networkUC, setup.State)") {
		t.Error("root.go doesn't hand it to the web server")
	}
	if !strings.Contains(readSource(t, "../transport/http/server.go"), "adminAPI.Use(audit.KeepActor)") {
		t.Error("the web server doesn't pass on who asked")
	}
}

// oneServer is a VPN server without connections, its firewall and its programs.
type oneServer struct {
	nodeUsecase.NodeUsecase
	open map[system.Port]bool
}

func (s oneServer) LocalNodeID() uint { return 1 }
func (s oneServer) GetNode(context.Context, uint) (*nodeDomain.Node, error) {
	return &nodeDomain.Node{ID: 1}, nil
}
func (s oneServer) ListInbounds(context.Context, uint) ([]*nodeDomain.Inbound, error) {
	return nil, nil
}
func (s oneServer) ListInboundsByNode(context.Context, uint) ([]*nodeDomain.Inbound, error) {
	return nil, nil
}
func (s oneServer) Detect(context.Context) system.Tool { return system.ToolUFW }
func (s oneServer) Missing(_ context.Context, tool system.Tool, p system.Port) ([]system.Rule, error) {
	if s.open[p] {
		return nil, nil
	}
	return []system.Rule{{Tool: tool, Port: p}}, nil
}
func (s oneServer) Add(_ context.Context, r system.Rule) error {
	s.open[r.Port] = true
	return nil
}
func (s oneServer) Remove(_ context.Context, r system.Rule) error {
	delete(s.open, r.Port)
	return nil
}
func (s oneServer) Holder(system.Port) (string, bool)                  { return "", false }
func (s oneServer) Answers(context.Context, system.Port, string) error { return nil }

type noCerts struct{ setupUC.Certificates }

func (noCerts) List(context.Context) ([]*sniDomain.SNI, error) { return nil, nil }

// On a VPN server the setup closes the port of a tunnel that is moved or gone.
func TestATunnelsPortFollowsIt(t *testing.T) {
	ctx := context.Background()
	db, err := gorm.Open(sqlite.Open(filepath.Join(t.TempDir(), "panel.db")), &gorm.Config{})
	if err != nil {
		t.Fatal(err)
	}
	if err := db.AutoMigrate(&settingDomain.Setting{}, &coreDomain.CoreInbound{}, &coreDomain.CoreUser{}, &coreDomain.NodeCoreSetting{}); err != nil {
		t.Fatal(err)
	}
	var late lateSetupServer
	box := oneServer{open: map[system.Port]bool{}}
	tunnels := newTunnelUsecase(tunnelDeps{
		Repo: coreRepository.NewCoreRepository(db), Nodes: box, NodeUC: box, InboundsChanged: late.InboundsChanged, Log: logrus.New(),
	})
	ssh := &coreDomain.CoreInbound{NodeID: 1, Protocol: coreDomain.CoreProtoSSH, Port: 2222}
	if err := tunnels.CreateInbound(ctx, ssh); err != nil { // before there is a setup
		t.Fatal(err)
	}
	server := setupUC.NewServerSetup(setupUC.ServerDeps{
		Role: setupDomain.RoleServer, Repo: settingRepo.NewSettingRepository(db),
		Nodes: box, Tunnels: tunnels, Certs: noCerts{}, Firewall: box, Ports: box,
	})
	late.to.Store(server)
	open := func(port int) {
		t.Helper()
		out, err := server.OpenPort(ctx, setupDomain.OpenPortRequest{TunnelID: ssh.ID}, setupDomain.Actor{})
		if err != nil || out.State != setupDomain.PortOpened || out.Port != port {
			t.Fatalf("%+v, %v", out, err)
		}
		if len(box.open) != 1 || !box.open[system.Port{Number: port, Proto: "tcp"}] {
			t.Fatalf("open: %v", box.open)
		}
	}
	open(2222)
	ssh.IsDisabled = true
	if err := tunnels.UpdateInbound(ctx, ssh); err != nil || len(box.open) != 1 {
		t.Fatalf("turned off: open %v, %v", box.open, err)
	}
	ssh.Port = 2223
	if err := tunnels.UpdateInbound(ctx, ssh); err != nil || len(box.open) != 0 {
		t.Fatalf("moved: open %v, %v", box.open, err)
	}
	open(2223)
	if err := tunnels.DeleteInbound(ctx, ssh.ID); err != nil || len(box.open) != 0 {
		t.Fatalf("deleted: open %v, %v", box.open, err)
	}

	src := readSource(t, "root.go")
	for _, line := range []string{"tunnelFirewall := setupServer.InboundsChanged", "setupServer.to.Store(setup.Server)"} {
		if !strings.Contains(src, line) {
			t.Errorf("root.go doesn't have %q", line)
		}
	}
}
