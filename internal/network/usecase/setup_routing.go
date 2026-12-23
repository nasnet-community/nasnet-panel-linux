package usecase

import (
	"context"
	"net"
	"net/netip"
	"sort"
	"time"

	"github.com/nasnet-community/nasnet-panel-linux/internal/network/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/network/repository"
	"github.com/nasnet-community/nasnet-panel-linux/internal/network/system"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/dohboot"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/httpclient"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/netmark"
)

// uplinksOf builds the routing identities from the line rows.
func uplinksOf(rows []domain.NetworkInterface) []Uplink {
	kind := domain.SetupKindOf(rows)
	out := make([]Uplink, 0, len(rows))
	for _, r := range rows {
		if r.Role != domain.RoleWAN || !r.Present || r.Slot == domain.SlotNone {
			continue
		}
		out = append(out, Uplink{
			IfName: r.IfName, Key: r.Key, Table: tableFor(r.Slot),
			UplinkIndex: uplinkIndexFor(r.Slot), Slot: r.Slot, Setup: kind,
			GroupIndex: groupIndexFor(r.Slot), DNSServer: r.DNSServer, DNSServer2: r.DNSServer2,
			GatewayOnLink: r.Method == domain.MethodStatic && r.GatewayOnLink,
		})
	}
	return out
}

// carriesVPN: a tunnel rides Starlink. With no Starlink in this home it rides
// the domestic line.
func (u Uplink) carriesVPN() bool {
	return u.Slot.IsSecondary() || (u.Setup == domain.SetupDomesticOnly && u.Slot.IsDomestic())
}

func vpnLinesOf(uplinks []Uplink) []Uplink {
	var out []Uplink
	for _, up := range uplinks {
		if up.carriesVPN() {
			out = append(out, up)
		}
	}
	return out
}

// vpnRidesDomestic also means domestic traffic must never fail over into the
// VPN: that would send the tunnel into itself.
func vpnRidesDomestic(uplinks []Uplink) bool {
	for _, up := range uplinks {
		if up.Slot.IsDomestic() && up.carriesVPN() {
			return true
		}
	}
	return false
}

// domesticTakesVPN: with only Starlink here, domestic sites go through the VPN too.
func domesticTakesVPN(uplinks []Uplink) bool {
	for _, up := range uplinks {
		if up.Setup == domain.SetupStarlinkOnly {
			return true
		}
	}
	return false
}

// guardedLines are the domestic lines foreign traffic must not leave by.
func guardedLines(uplinks []Uplink) []string {
	ordered := append([]Uplink(nil), uplinks...)
	sort.Slice(ordered, func(i, j int) bool { return ordered[i].UplinkIndex < ordered[j].UplinkIndex })
	var out []string
	for _, up := range ordered {
		if up.Slot.IsDomestic() && up.carriesVPN() {
			out = append(out, up.IfName)
		}
	}
	return out
}

// transportsOf deals a stored pool over the stored lines, for a caller with no
// health to go by.
func transportsOf(ctx context.Context, repo repository.InterfaceRepository, pool []domain.VPNProfile) map[string]Uplink {
	if repo == nil {
		return nil
	}
	rows, err := repo.GetByRole(ctx, domain.RoleWAN)
	if err != nil {
		return nil
	}
	var p vpnPool
	for i := range pool {
		if pool[i].WGSlot != nil {
			p.Tunnels = append(p.Tunnels, tunnel{Profile: &pool[i], IfName: system.WGLinkNameFor(*pool[i].WGSlot)})
		}
	}
	sort.Slice(p.Tunnels, func(i, j int) bool {
		return *p.Tunnels[i].Profile.WGSlot < *p.Tunnels[j].Profile.WGSlot
	})
	return assignTransport(p, vpnLinesOf(uplinksOf(rows)), nil)
}

const resolveWait = 4 * time.Second

// lineResolver looks a VPN server up over a domestic line: the line's own DNS
// first, because the public resolvers often don't answer there.
type lineResolver struct {
	mark    uint32
	servers []string
	next    dohboot.Resolver
}

func (r lineResolver) Resolve(ctx context.Context, host string) (netip.Addr, error) {
	if addr, err := netip.ParseAddr(host); err == nil {
		return addr, nil
	}
	dialer := httpclient.MarkedDialer(r.mark, resolveWait)
	for _, server := range r.servers {
		res := &net.Resolver{PreferGo: true, Dial: func(ctx context.Context, network, _ string) (net.Conn, error) {
			return dialer.DialContext(ctx, network, net.JoinHostPort(server, "53"))
		}}
		dctx, cancel := context.WithTimeout(ctx, resolveWait)
		addrs, err := res.LookupNetIP(dctx, "ip4", host+".")
		cancel()
		if err != nil {
			continue
		}
		for _, a := range addrs {
			// A blocked name comes back as a private address.
			if a = a.Unmap(); domain.ValidWANIPv4(a.String()) && !a.IsPrivate() {
				return a, nil
			}
		}
	}
	return r.next.Resolve(ctx, host)
}

// bootstrapResolver finds a VPN server before any tunnel is up, over the line
// that tunnel will ride.
func bootstrapResolver(uplinks []Uplink) dohboot.Resolver {
	var best *Uplink
	for _, up := range vpnLinesOf(uplinks) {
		if best == nil || up.UplinkIndex < best.UplinkIndex {
			best = &up
		}
	}
	if best == nil {
		return dohboot.New(netmark.PinMark(uplinkIndexFor(domain.SlotSecondary)))
	}
	doh := dohboot.New(transportMark(*best))
	if best.Slot.IsSecondary() {
		return doh
	}
	return lineResolver{mark: transportMark(*best), servers: domesticDNSOf(*best), next: doh}
}

func domesticDNSOf(up Uplink) []string {
	var out []string
	for _, s := range []string{up.DNSServer, up.DNSServer2} {
		if s != "" {
			out = append(out, s)
		}
	}
	if len(out) == 0 {
		out = []string{DefaultDomesticDNS}
	}
	return out
}
