package usecase

import (
	"context"
	"fmt"
	"net/netip"
	"slices"
	"strconv"
	"strings"

	homevpn "github.com/nasnet-community/nasnet-panel-linux/internal/homevpn/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/node/domain"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/geoip"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/logger"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/xray"
)

// UseHomeVPN wires what the VPN server adds to a node's config. Called once,
// before the first config is built.
func (u *nodeUsecase) UseHomeVPN(source homevpn.XraySource) { u.homeVPN = source }

// UseDomesticRanges wires the list the router's own split uses.
func (u *nodeUsecase) UseDomesticRanges(fn func(context.Context) []netip.Prefix) {
	u.domesticRanges = fn
}

// homeVPNConfig is the one place every build gets the VPN server's part from,
// so that the diff never shows a change that isn't there.
func (u *nodeUsecase) homeVPNConfig(ctx context.Context, node *domain.Node) *xray.HomeVPNConfig {
	if u.homeVPN == nil {
		return nil
	}
	part, ok := u.homeVPN.XrayPart(node.ID)
	if !ok {
		return nil
	}
	return &xray.HomeVPNConfig{
		Role:          xray.HomeVPNRole(part.Role),
		InboundTags:   part.InboundTags,
		TunnelTags:    part.TunnelTags,
		Site:          part.Site,
		TargetPort:    part.TargetPort,
		DomesticCIDRs: u.domesticCIDRsFor(ctx, node),
		OwnAddrs:      part.OwnAddrs,
	}
}

// domesticCIDRsFor is the router's refreshed list for its own node. A VPS gets
// the build's own, so a refresh here never restarts Xray there.
func (u *nodeUsecase) domesticCIDRsFor(ctx context.Context, node *domain.Node) []string {
	if u.domesticRanges != nil && u.routerModeFor(node) {
		if live := u.domesticRanges(ctx); len(live) > 0 {
			out := make([]string, len(live))
			for i, p := range live {
				out[i] = p.String()
			}
			return out
		}
	}
	list, err := geoip.IranAnnounced()
	if err != nil {
		logger.GetLogger().WithError(err).Error("No list of domestic addresses, so all of it leaves at the VPS")
		return nil
	}
	return slices.Concat(list.V4, list.V6)
}

// DomesticTunnelEnds is where this router's own tunnels go over its domestic
// lines. A tunnel to a name is left out, for the same reason as below.
func (u *nodeUsecase) DomesticTunnelEnds(ctx context.Context) ([]netip.AddrPort, error) {
	id := u.LocalNodeID()
	if id == 0 {
		return nil, nil
	}
	_, bridges, err := u.reverseTunnelEnds(ctx, &domain.Node{ID: id})
	if err != nil {
		return nil, err
	}
	var ends []netip.AddrPort
	for _, b := range bridges {
		settings, _ := b.Outbound["settings"].(map[string]interface{})
		ip, err := netip.ParseAddr(strings.Trim(fmt.Sprint(settings["address"]), "[]"))
		port, perr := strconv.ParseUint(fmt.Sprint(settings["port"]), 10, 16)
		if b.Domestic && err == nil && perr == nil {
			ends = append(ends, netip.AddrPortFrom(ip.Unmap(), uint16(port)))
		}
	}
	return ends, nil
}

// domesticPortal reports whether a tunnel's link goes to a domestic address. A
// name isn't looked up: a build may not depend on what a resolver says.
func (u *nodeUsecase) domesticPortal(ctx context.Context, link map[string]interface{}) bool {
	settings, _ := link["settings"].(map[string]interface{})
	host := strings.ToLower(strings.Trim(fmt.Sprint(settings["address"]), "[]"))
	ip, err := netip.ParseAddr(host)
	if err != nil {
		return strings.HasSuffix(host, ".ir")
	}
	return u.domesticAddr != nil && u.domesticAddr(ctx, ip)
}
