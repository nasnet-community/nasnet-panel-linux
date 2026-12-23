package usecase

import (
	"context"
	"net/netip"

	"github.com/nasnet-community/nasnet-panel-linux/internal/network/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/network/system"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/oui"
)

// peerIfName is the port the browser comes in by, "" when it can't be told.
func (u *networkUsecase) peerIfName(ctx context.Context, c domain.Caller, rows []domain.NetworkInterface) string {
	name := u.peerLink(ctx, c)
	bridge := system.LANBridgeName
	if lan := u.lanConfig(ctx); lan != nil && lan.BridgeName != "" {
		bridge = lan.BridgeName
	}
	if name == bridge {
		return u.bridgePortOf(ctx, bridge, c.Peer, rows)
	}
	return name
}

func (u *networkUsecase) peerLink(ctx context.Context, c domain.Caller) string {
	peer, err := netip.ParseAddr(c.Peer)
	if err != nil || peer.IsLoopback() || u.Backend == nil {
		return ""
	}
	peer = peer.Unmap()
	local, _ := netip.ParseAddr(c.Local)
	local = local.Unmap()

	addrs, _ := u.Backend.Addrs(ctx)
	near, owner := "", ""
	for _, a := range addrs {
		p, err := netip.ParsePrefix(a.CIDR)
		if err != nil {
			continue
		}
		if p.Addr() == local {
			owner = a.IfName
		}
		if p.Contains(peer) && (near == "" || p.Addr() == local) {
			near = a.IfName
		}
	}
	// A device at home may have called the address of another line, so its own
	// network says more than the address it called.
	switch {
	case near != "":
		return near
	case owner != "":
		return owner
	}
	if r, err := u.Backend.RouteGet(ctx, peer.String(), 0); err == nil && r != nil {
		return r.OifName
	}
	return ""
}

// bridgePortOf is the home port a device hangs on. Only a port can be given up,
// never the bridge.
func (u *networkUsecase) bridgePortOf(ctx context.Context, bridge, peer string, rows []domain.NetworkInterface) string {
	var ports []string
	for _, r := range rows {
		if r.Present && (r.Role == domain.RoleLAN || r.Role == domain.RoleLANMember) {
			ports = append(ports, r.IfName)
		}
	}
	if len(ports) == 1 {
		return ports[0]
	}
	src, mac := u.deviceSource(), ""
	if ns, err := src.Neighbours(ctx, bridge); err == nil {
		for _, n := range ns {
			if n.IP == peer {
				mac = oui.Normalize(n.MAC)
			}
		}
	}
	if mac == "" {
		return ""
	}
	if fdb, err := src.FDB(ctx, bridge); err == nil {
		for _, e := range fdb {
			if oui.Normalize(e.MAC) == mac {
				return e.Port
			}
		}
	}
	return ""
}
