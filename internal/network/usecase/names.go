package usecase

import (
	"context"
	"net/netip"
	"slices"

	"github.com/nasnet-community/nasnet-panel-linux/internal/network/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/network/system"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/netmark"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/nft"
)

// nameView is a resolver of its own for the networks the home's one is wrong for.
type nameView struct {
	name  string
	guest bool
	group uint32 // the way out they are held to, zero for the usual split
	port  int
}

var nameViews = []nameView{
	{"guest", true, 0, 5401},
	{"guest-vpn", true, netmark.GroupForeign, 5402},
	{"guest-domestic", true, netmark.GroupHomeLine, 5403},
	{"home-vpn", false, netmark.GroupForeign, 5404},
	{"home-domestic", false, netmark.GroupHomeLine, 5405},
}

// viewsFor picks those that have a network. Read from the same rows as the rules.
func (u *networkUsecase) viewsFor(ctx context.Context, lan *domain.LANConfig) ([]nameView, error) {
	if lan == nil || !lan.Enabled {
		return nil, nil
	}
	nets, err := u.addedNetworks(ctx)
	if err != nil {
		return nil, err
	}
	var out []nameView
	for _, v := range nameViews {
		if slices.ContainsFunc(nets, func(n domain.WifiNetwork) bool {
			return n.Enabled && n.Guest == v.guest && routeGroup(n.Route) == v.group
		}) {
			out = append(out, v)
		}
	}
	return out, nil
}

func routeGroup(route string) uint32 {
	switch route {
	case domain.WifiSplit:
		return 0
	case domain.WifiDomestic:
		return netmark.GroupHomeLine
	}
	return netmark.GroupForeign // anything else stays inside the VPN
}

func (v nameView) bridge(lan *domain.LANConfig) string {
	switch {
	case v.guest:
		return domain.GuestBridgeName
	case lan.BridgeName == "":
		return system.LANBridgeName
	}
	return lan.BridgeName
}

// nameRules send the devices to those resolvers.
func nameRules(views []nameView, lan *domain.LANConfig) []nft.NamesView {
	var out []nft.NamesView
	for _, v := range views {
		out = append(out, nft.NamesView{BridgeName: v.bridge(lan), Group: v.group, Port: v.port})
	}
	return out
}

// namesFrom gives each view the servers cfg asks, by the way out it is held to.
func namesFrom(views []nameView, lan domain.LANConfig, cfg system.DNSMasqConfig) []system.NamesView {
	var out []system.NamesView
	for _, v := range views {
		c := cfg
		if v.group != 0 {
			c.DomesticOverVPN, c.DomesticSuffix, c.DomainSets = false, "", nil
			// Without a domestic line there is nobody to ask
			if v.group == netmark.GroupHomeLine {
				c.Foreign = nil
				for _, d := range cfg.Domestic {
					if d.Server == system.DNSDomesticListen { // that one follows the home into the VPN
						d.Server = system.DNSHomeLineListen
					}
					c.Foreign = append(c.Foreign, system.ForeignServer(d))
				}
			}
		}
		n := system.NamesView{Name: v.name, BridgeName: v.bridge(&lan), Port: v.port, Servers: c}
		if v.guest {
			n.Hidden, n.Servers.Records = c.Records, nil
		} else if at, err := netip.ParsePrefix(lan.CIDR); err == nil {
			n.Home, n.HomeCIDR = at.Addr().String(), lan.CIDR
		}
		out = append(out, n)
	}
	return out
}

func (u *networkUsecase) names() *system.Names {
	u.dns.making.Lock()
	defer u.dns.making.Unlock()
	if u.dns.names == nil {
		u.dns.names = system.NewNames(u.Paths)
	}
	return u.dns.names
}

// forgetNames empties the memory of every resolver.
func (u *networkUsecase) forgetNames(ctx context.Context) error {
	if err := u.dnsmasq.Forget(ctx); err != nil {
		return err
	}
	return u.names().Forget(ctx)
}
