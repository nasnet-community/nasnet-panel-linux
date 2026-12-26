package usecase

import (
	"context"
	"errors"
	"net/netip"
	"slices"

	"github.com/nasnet-community/nasnet-panel-linux/internal/network/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/network/system"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/nft"
)

// guestNet is the network guests are on, nil without a guest Wi-Fi.
func (u *networkUsecase) guestNet(ctx context.Context, lan *domain.LANConfig) (*nft.GuestNet, error) {
	if lan == nil || !lan.Enabled {
		return nil, nil
	}
	nets, err := u.addedNetworks(ctx)
	if err != nil || !slices.ContainsFunc(nets, func(n domain.WifiNetwork) bool { return n.Guest && n.Enabled }) {
		return nil, err
	}
	rows, err := u.IfRepo.List(ctx)
	if err != nil {
		return nil, err
	}
	addr, err := netip.ParsePrefix(domain.GuestCIDR(*lan, rows, defaultMgmtCIDR))
	if err != nil {
		return nil, errors.New("this router has no free network left for guests; change the addresses of the home network")
	}
	return &nft.GuestNet{BridgeName: domain.GuestBridgeName, Addr: addr}, nil
}

func guestDHCP(g *nft.GuestNet) *system.GuestDHCP {
	if g == nil {
		return nil
	}
	low, high := dhcpRangeFor(g.Addr)
	return &system.GuestDHCP{BridgeName: g.BridgeName, Addr: g.Addr.Addr().String(), RangeLow: low.String(), RangeHigh: high.String()}
}

// guestBridge brings the guests' bridge up, which has to wait for the rules. That's
// why networkd doesn't do it: at boot it would be long before them.
func (u *networkUsecase) guestBridge(ctx context.Context, g *nft.GuestNet) error {
	if g == nil {
		return nil
	}
	addrs, err := u.Backend.Addrs(ctx)
	if err != nil {
		return err
	}
	if !system.HasAddr(addrs, g.BridgeName, g.CIDR()) {
		// hostapd makes a missing bridge itself, and takes it along when it stops
		if u.hostapd != nil && slices.ContainsFunc(u.hostapd.Serves(), func(s system.Served) bool { return s.Guest }) {
			if err := u.hostapd.Stopper(ctx); err != nil {
				return err
			}
		}
		if err := u.Backend.LinkDel(ctx, g.BridgeName); err != nil {
			return err
		}
	}
	return u.Backend.BridgeUp(ctx, g.BridgeName, g.CIDR())
}

// segment is one of the networks devices are on.
type segment struct {
	bridge string
	net    netip.Prefix
	guest  bool
}

// segments are the home's network and the guests', if there is one.
func (u *networkUsecase) segments(ctx context.Context, lan *domain.LANConfig) []segment {
	home := segment{bridge: lan.BridgeName}
	if home.bridge == "" {
		home.bridge = system.LANBridgeName
	}
	home.net, _ = netip.ParsePrefix(lan.CIDR)
	out := []segment{home}
	if g, err := u.guestNet(ctx, lan); err == nil && g != nil {
		out = append(out, segment{bridge: g.BridgeName, net: g.Addr, guest: true})
	}
	return out
}
