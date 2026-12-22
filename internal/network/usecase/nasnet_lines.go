package usecase

import (
	"context"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/netip"
	"slices"
	"sort"
	"time"

	"github.com/nasnet-community/nasnet-panel-linux/pkg/dohboot"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/httpclient"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/logger"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/nasnetapi"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/netmark"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/nft"
)

const (
	// One line's whole try: a lookup over dead resolvers alone takes 20 s.
	nasnetLineWait = 35 * time.Second
	nasnetDialWait = 8 * time.Second
	nasnetDNSWait  = 4 * time.Second
	// The API sits behind a CDN whose answers rotate; this many stay allowed.
	maxNasNetAPIIPs = 4
)

var (
	errNasNetUnreachable = errors.New("no line reached the NasNet API")
	errNoNasNetLine      = errors.New("no internet line is set up yet")
)

// NasNetLine is one way out of the box for the claim.
type NasNetLine struct {
	Name string
	// Mark routes the sockets. 0 is the box's own default route.
	Mark uint32
	// DNS is the line's own resolvers, tried before the bootstrap ones: a
	// domestic line often can't reach those.
	DNS []string
	// KillSwitched lines drop the request until the API is let through.
	KillSwitched bool
}

// NasNetAPI asks for the account over one line.
type NasNetAPI interface {
	Resolve(ctx context.Context, line NasNetLine) (netip.Addr, error)
	// Account connects to addr only, the one address the kill switch lets through.
	Account(ctx context.Context, line NasNetLine, addr netip.Addr, deviceID string) (*nasnetapi.Account, error)
}

type liveNasNetAPI struct{}

func (liveNasNetAPI) Resolve(ctx context.Context, line NasNetLine) (netip.Addr, error) {
	dialer := httpclient.MarkedDialer(line.Mark, nasnetDNSWait)
	for _, server := range line.DNS {
		r := &net.Resolver{PreferGo: true, Dial: func(ctx context.Context, network, _ string) (net.Conn, error) {
			return dialer.DialContext(ctx, network, net.JoinHostPort(server, "53"))
		}}
		dctx, cancel := context.WithTimeout(ctx, nasnetDNSWait)
		// The trailing dot keeps the box's search domains out of it.
		addrs, err := r.LookupNetIP(dctx, "ip4", nasnetapi.Host+".")
		cancel()
		if err == nil && len(addrs) > 0 {
			return addrs[0].Unmap(), nil
		}
	}
	return dohboot.New(line.Mark).Resolve(ctx, nasnetapi.Host)
}

func (liveNasNetAPI) Account(ctx context.Context, line NasNetLine, addr netip.Addr, deviceID string) (*nasnetapi.Account, error) {
	dialer := httpclient.MarkedDialer(line.Mark, nasnetDialWait)
	return nasnetapi.New(&http.Transport{
		// TLS still checks the name, so a poisoned lookup gets no device ID.
		DialContext: func(ctx context.Context, network, hostport string) (net.Conn, error) {
			_, port, err := net.SplitHostPort(hostport)
			if err != nil {
				return nil, err
			}
			return dialer.DialContext(ctx, network, net.JoinHostPort(addr.String(), port))
		},
		TLSHandshakeTimeout: nasnetDialWait,
		DisableKeepAlives:   true,
	}).VPN(ctx, deviceID)
}

func (u *networkUsecase) nasnetAPI() NasNetAPI {
	if u.NasNetAPI != nil {
		return u.NasNetAPI
	}
	return liveNasNetAPI{}
}

// askNasNet tries each line in turn and returns the first answer.
func (u *networkUsecase) askNasNet(ctx context.Context) (string, *nasnetapi.Account, error) {
	id, err := u.nasnetDeviceID()
	if err != nil {
		return "", nil, err
	}
	lines, err := u.nasnetLines(ctx)
	if err != nil {
		return "", nil, err
	}
	if len(lines) == 0 {
		return "", nil, errNoNasNetLine
	}
	failed := errNasNetUnreachable
	for _, line := range lines {
		acc, err := u.askNasNetOver(ctx, line, id)
		if err == nil {
			return id, acc, nil
		}
		logger.GetLogger().WithError(err).Infof("[NasNet] no VPN over %s", line.Name)
		// An answer says more than a timeout, but another line may get a better
		// one: some answers depend on the country asking.
		var api *nasnetapi.APIError
		if errors.As(err, &api) {
			failed = err
		}
		if ctx.Err() != nil {
			break
		}
	}
	return "", nil, failed
}

func (u *networkUsecase) askNasNetOver(ctx context.Context, line NasNetLine, id string) (*nasnetapi.Account, error) {
	ctx, cancel := context.WithTimeout(ctx, nasnetLineWait)
	defer cancel()
	addr, err := u.nasnetAPI().Resolve(ctx, line)
	if err != nil {
		return nil, fmt.Errorf("look up %s: %w", nasnetapi.Host, err)
	}
	if line.KillSwitched {
		if err := u.allowNasNetAPI(ctx, addr); err != nil {
			return nil, fmt.Errorf("let the request past the kill switch: %w", err)
		}
	}
	return u.nasnetAPI().Account(ctx, line, addr, id)
}

// nasnetLines is where to ask, in order: the secondaries in the open, then a
// tunnel that works, then the domestic lines. A domestic line is the likeliest
// to get no answer or a wrong one, so it only asks when nothing else can.
func (u *networkUsecase) nasnetLines(ctx context.Context) ([]NasNetLine, error) {
	uplinks, err := u.uplinks(ctx)
	if err != nil {
		return nil, err
	}
	if len(uplinks) == 0 {
		// Nothing assigned yet, so the box still has its own default route.
		return []NasNetLine{{Name: "the default route"}}, nil
	}
	sort.Slice(uplinks, func(i, j int) bool { return uplinks[i].UplinkIndex < uplinks[j].UplinkIndex })

	labels, healthy := u.uplinkLabels(ctx), u.healthyKeys(ctx)
	name := func(up Uplink) string {
		if l := labels[up.IfName]; l != "" {
			return l
		}
		return up.IfName
	}
	var all, up []NasNetLine
	add := func(l NasNetLine, works bool) {
		all = append(all, l)
		if works {
			up = append(up, l)
		}
	}
	for _, s := range secondariesOf(uplinks) {
		add(NasNetLine{Name: name(s), Mark: transportMark(s), KillSwitched: true}, healthy[s.Key])
	}
	if u.poolConnectedNow(ctx) {
		add(NasNetLine{Name: "the VPN", Mark: netmark.GroupMark(netmark.GroupForeign)}, true)
	}
	for _, d := range uplinks {
		if !d.Slot.IsDomestic() {
			continue
		}
		dns := slices.DeleteFunc([]string{d.DNSServer, d.DNSServer2}, func(s string) bool { return s == "" })
		if len(dns) == 0 {
			dns = []string{DefaultDomesticDNS}
		}
		add(NasNetLine{Name: name(d), Mark: netmark.PinMark(d.UplinkIndex), DNS: dns}, healthy[d.Key])
	}
	// Just after boot nothing is measured yet, so nothing reads as up.
	if len(up) == 0 {
		return all, nil
	}
	return up, nil
}

// allowNasNetAPI lets the claim's own sockets reach addrs past the kill switch;
// with none it closes that again. It stays open between failed tries, because
// every render of the table empties the sets dnsmasq fills.
func (u *networkUsecase) allowNasNetAPI(ctx context.Context, addrs ...netip.Addr) error {
	if u.Nft == nil {
		return nil
	}
	k := u.Nft.Snapshot().KillSwitch
	if k == nil {
		return nil
	}
	var want []string
	if len(addrs) > 0 {
		want = slices.Clone(k.APIIPs)
		for _, a := range addrs {
			if !slices.Contains(want, a.String()) {
				want = append(want, a.String())
			}
		}
		want = want[max(0, len(want)-maxNasNetAPIIPs):]
	}
	if slices.Equal(want, k.APIIPs) {
		return nil
	}
	return u.Nft.Update(context.WithoutCancel(ctx), func(rs *nft.Ruleset) {
		if rs.KillSwitch == nil {
			return
		}
		next := *rs.KillSwitch
		next.APIIPs = want
		rs.KillSwitch = &next
	})
}
