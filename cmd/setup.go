package cmd

import (
	"context"
	"errors"
	"net/http"
	"net/netip"
	"path/filepath"
	"sync/atomic"
	"time"

	"github.com/nasnet-community/nasnet-panel-linux/config"
	"github.com/nasnet-community/nasnet-panel-linux/internal/agent/probe"
	auditDomain "github.com/nasnet-community/nasnet-panel-linux/internal/audit/domain"
	networkDomain "github.com/nasnet-community/nasnet-panel-linux/internal/network/domain"
	networkUsecase "github.com/nasnet-community/nasnet-panel-linux/internal/network/usecase"
	settingDomain "github.com/nasnet-community/nasnet-panel-linux/internal/setting/domain"
	setupDomain "github.com/nasnet-community/nasnet-panel-linux/internal/setup/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/setup/system"
	setupUC "github.com/nasnet-community/nasnet-panel-linux/internal/setup/usecase"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/acme"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/cache"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/dohboot"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/events"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/httpclient"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/logger"
	"gorm.io/gorm"
)

// linkHold is how long a tried link has to stay open. Xray's client tries a
// refused one five times before it gives up.
const linkHold = 4 * time.Second

func setupRole(router bool) setupDomain.Role {
	if router {
		return setupDomain.RoleRouter
	}
	return setupDomain.RoleServer
}

// routerHasLines tells a router someone already set up from one nobody did.
// Nil on a VPN server.
func routerHasLines(db *gorm.DB, router bool) func(context.Context) (bool, error) {
	if !router {
		return nil
	}
	return func(ctx context.Context) (bool, error) {
		db := db.WithContext(ctx)
		if !db.Migrator().HasTable(&networkDomain.NetworkInterface{}) {
			return false, nil
		}
		var n int64
		err := db.Model(&networkDomain.NetworkInterface{}).Where("role = ?", networkDomain.RoleWAN).Count(&n).Error
		return n > 0, err
	}
}

type setupServices struct {
	State   *setupUC.StateService
	Address *setupUC.AddressService
	Server  *setupUC.ServerSetup
}

func newSetupServices(base context.Context, db *gorm.DB, cfg *config.Config, repos repositoryBundle, uc usecaseBundle, tunnels setupUC.Tunnels, bus *events.EventBus, factory *httpclient.Factory, acmeClient *http.Client, root string) setupServices {
	password := setupUC.NewInstallerPassword(filepath.Join(root, setupUC.CredentialsFile), func(ctx context.Context) string {
		if v, err := uc.Setting.GetByKey(ctx, settingDomain.AdminPasswordHashKey); err == nil && v != "" {
			return v
		}
		return cfg.Admin.PasswordHash
	})
	state := setupUC.NewStateService(setupUC.StateDeps{
		Repo:     repos.Setting,
		Role:     setupRole(cfg.Router.Enabled),
		Password: password,
		HasLines: routerHasLines(db, cfg.Router.Enabled),
		Audit:    uc.Audit,
		Bus:      bus,
	})
	address := setupUC.NewAddressService(setupUC.AddressDeps{
		Settings: repos.Setting,
		Router:   cfg.Router.Enabled,
		BaseURL:  cfg.App.BaseURL,
		// Never the outbound proxy: it would answer with the proxy's address.
		Client: func() *http.Client { return factory.DirectClient(httpclient.EgressAdvertised, 6*time.Second) },
		Fresh: func(ctx context.Context, host string) (netip.Addr, error) {
			return dohboot.New(0).Resolve(ctx, host)
		},
	})
	uc.SNI.SetACMEFallback(func() (*acme.CertManager, error) {
		return acme.NewCertManager(cfg.ACME.Email, cfg.ACME.CacheDir, cfg.ACME.Staging, acmeClient)
	})
	server := setupUC.NewServerSetup(setupUC.ServerDeps{
		Base:     base,
		Role:     setupRole(cfg.Router.Enabled),
		State:    state,
		Address:  address,
		Settings: uc.Setting,
		Repo:     repos.Setting,
		BaseURL:  cfg.App.BaseURL,
		Nodes:    uc.Node,
		Tunnels:  tunnels,
		Subs:     uc.Subscription,
		Remove:   uc.Admin,
		Accounts: uc.Account,
		Devices:  uc.WGDevice,
		Certs:    uc.SNI,
		Firewall: system.NewFirewall(nil),
		Ports:    system.NewPorts(),
		Counter:  system.NewCounter(nil),
		TryLink: func(ctx context.Context, link, site string) error {
			return probe.Holds(ctx, link, site, linkHold, false)
		},
		// Longer than a try, so a site that hangs up in between can't look like a refusal.
		Waits:  func(ctx context.Context, site string) error { return probe.Waits(ctx, site, linkHold+time.Second) },
		Queued: repos.Provisioning.HasUnfinished,
		Online: cache.IsOnlineOnNode,
	})
	return setupServices{State: state, Address: address, Server: server}
}

// lateSetupState is the setup state for a router that starts before it exists.
// The router asks again until it is noted, so a setup kept early isn't lost.
type lateSetupState struct {
	to atomic.Pointer[setupUC.StateService]
}

var errSetupStateNotReady = errors.New("the panel is still starting")

func (l *lateSetupState) MarkApplied(ctx context.Context, kind string) error {
	to := l.to.Load()
	if to == nil {
		return errSetupStateNotReady
	}
	return to.MarkApplied(ctx, kind)
}

// namedSetup remembers who pressed Apply; the router itself doesn't.
type namedSetup struct {
	networkUsecase.NetworkUsecase
	state *setupUC.StateService
}

func withNames(network networkUsecase.NetworkUsecase, state *setupUC.StateService) networkUsecase.NetworkUsecase {
	if network == nil {
		return nil
	}
	return namedSetup{network, state}
}

func (n namedSetup) ApplySetup(ctx context.Context, req networkDomain.SetupRequest) ([]networkDomain.Verdict, *networkDomain.SetupRun, error) {
	verdicts, run, err := n.NetworkUsecase.ApplySetup(ctx, req)
	if run != nil {
		if err := n.state.StartedBy(context.WithoutCancel(ctx), auditDomain.ActorFrom(ctx).Name); err != nil {
			logger.GetLogger().WithError(err).Warn("[Setup] Can't remember who started this setup")
		}
	}
	return verdicts, run, err
}

// lateSetupServer is the setup for the tunnels, which start before it exists.
type lateSetupServer struct {
	to atomic.Pointer[setupUC.ServerSetup]
}

// InboundsChanged misses nothing early: the setup looks by itself every minute.
func (l *lateSetupServer) InboundsChanged(ctx context.Context) error {
	if to := l.to.Load(); to != nil {
		return to.InboundsChanged(ctx)
	}
	return nil
}

// setupConfirmer is the router's side of POST /setup/confirm, nil when this
// panel has none.
func setupConfirmer(network any) setupDomain.Confirmer {
	c, _ := network.(setupDomain.Confirmer)
	return c
}
