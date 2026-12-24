package cmd

import (
	"context"
	"net/netip"

	"gorm.io/gorm"

	"github.com/nasnet-community/nasnet-panel-linux/internal/homevpn/sites"
	homevpnUC "github.com/nasnet-community/nasnet-panel-linux/internal/homevpn/usecase"
	"github.com/nasnet-community/nasnet-panel-linux/internal/homevpn/vps"
	networkUsecase "github.com/nasnet-community/nasnet-panel-linux/internal/network/usecase"
	setupUC "github.com/nasnet-community/nasnet-panel-linux/internal/setup/usecase"
	xrayUsecase "github.com/nasnet-community/nasnet-panel-linux/internal/xray/usecase"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/cache"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/dohboot"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/events"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/httpclient"
)

// newHomeVPN is the VPN server for people away from home, nil on a panel that is
// no router. It exists before the router's network does: the first Xray config
// asks it already, and so does a setup that a restart cut short.
func newHomeVPN(ctx context.Context, router bool, repos repositoryBundle, uc usecaseBundle, bus *events.EventBus) *homevpnUC.Service {
	if !router {
		return nil
	}
	return homevpnUC.New(ctx, homevpnUC.Deps{
		Rows:     repos.Setting,
		Nodes:    uc.Node,
		Xray:     uc.Node.(homevpnUC.XrayConfig),
		Subs:     uc.Subscription,
		Switches: uc.Admin,
		Accounts: uc.Account,
		Audit:    uc.Audit,
		Bus:      bus,
		Online:   cache.IsOnlineOnNode,
	})
}

// homeVPNRouter is what the router's network does for it, beside NetworkUsecase.
type homeVPNRouter interface {
	homevpnUC.PanelLogin
	homevpnUC.HomeLines
	homevpnUC.PublicIPChecker
	homevpnUC.ModemPorts
	homevpnUC.OutsideCaller
	homevpnUC.AddressWatcher
}

// homeVPNParts is what the job works with once the router's network is up.
func homeVPNParts(db *gorm.DB, uc usecaseBundle, network networkUsecase.NetworkUsecase, server *setupUC.ServerSetup, f *httpclient.Factory) homevpnUC.Parts {
	router := network.(homeVPNRouter)
	return homevpnUC.Parts{
		Server: server,
		Setup:  network,
		Login:  router,
		Sites:  sites.New(uc.Node.(sites.Nodes), network.IsDomesticAddr),
		VPS: vps.New(vps.Deps{
			Certs: uc.Certificate, Nodes: uc.Node, InIran: network.IsDomesticAddr,
			Xray: xrayUsecase.NewBinaryManager(xrayUsecase.CacheDir, f),
		}),
		Lines:    router,
		PublicIP: router,
		Modem:    router,
		Outside:  router,
		Address:  router,
		InIran:   network.IsDomesticAddr,
		Resolve: func(ctx context.Context, name string) (netip.Addr, error) {
			return dohboot.New(0).Resolve(ctx, name)
		},
		HasLines: routerHasLines(db, true),
	}
}
