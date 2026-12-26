package usecase

import (
	"context"
	"sort"
)

// Where one domestic table's default points this tick.
type domesticVia int

const (
	viaOwn     domesticVia = iota // its own gateway
	viaSibling                    // a healthy domestic's gateway, own kept for the probe
	viaPool                       // the VPN pool's nexthop set
	viaNone                       // withdrawn; the group rule walks on
)

// One domestic line as the tick measured it.
type domesticObs struct {
	Up         Uplink
	Gateway    string // own gateway, "" while unknown
	GatewayUp  bool
	InternetUp bool
	ForcedDown bool // persisted operator intent, including before the first healthy tick
	NeverCame  bool // down since the panel started, and not just slow to come up
}

type domesticRoute struct {
	Up         Uplink
	Gateway    string
	Via        domesticVia
	ForcedDown bool
	// Moved is a line that never came up and whose traffic has another way.
	Moved bool
	// Sibling is set only for viaSibling.
	Sibling domesticObs
}

func (o domesticObs) healthy() bool { return o.GatewayUp && o.InternetUp }

// The whole domestic failover policy, pure so tests can enumerate it. Slot
// order is priority: the first healthy line carries every dead one, the pool
// carries them all when none is healthy.
func domesticRoutePlan(obs []domesticObs, failoverOn, vpnUp bool) []domesticRoute {
	ordered := append([]domesticObs(nil), obs...)
	sort.Slice(ordered, func(i, j int) bool { return ordered[i].Up.UplinkIndex < ordered[j].Up.UplinkIndex })

	// A mirror needs a nexthop to write, so an unlearned gateway disqualifies.
	var best *domesticObs
	for i := range ordered {
		if ordered[i].healthy() && ordered[i].Gateway != "" {
			best = &ordered[i]
			break
		}
	}

	out := make([]domesticRoute, 0, len(ordered))
	for _, o := range ordered {
		r := domesticRoute{Up: o.Up, Gateway: o.Gateway, ForcedDown: o.ForcedDown,
			Moved: o.NeverCame && (best != nil || (failoverOn && vpnUp))}
		switch {
		case o.healthy():
			r.Via = viaOwn
		case best != nil && o.GatewayUp:
			r.Via, r.Sibling = viaSibling, *best
		case best != nil:
			// No gateway means no probe path to keep; withdraw and let the
			// group rule find the sibling's table itself.
			r.Via = viaNone
		case failoverOn && vpnUp:
			r.Via = viaPool
		case o.GatewayUp:
			// Gateway alive, nothing better: keep the route, or the probe
			// can't see the recovery.
			r.Via = viaOwn
		default:
			r.Via = viaNone
		}
		out = append(out, r)
	}
	return out
}

// neverCame ends the wait for a line that was already down when the panel
// started, say after a power cut during an outage. It never went down, so
// nothing else would move its traffic. A cable that is out needs no long wait.
func (u *networkUsecase) neverCame(ctx context.Context, ifName string, gatewayUp bool) bool {
	enough := u.health.Damping.SuccessesToUp
	if ok, err := u.health.Probe.Carrier(ctx, ifName); err == nil && !ok {
		enough = looksWhenAlone
	}
	coming := gatewayUp || u.health.EverUp(ifName) || u.health.comingBack(ifName)
	u.healthMu.Lock()
	defer u.healthMu.Unlock()
	u.ensureHealthMaps()
	if coming {
		u.coldLooks[ifName] = 0
		return false
	}
	u.coldLooks[ifName]++
	return u.coldLooks[ifName] >= enough
}

// domesticNamesOverVPN is false,false while no domestic line has shown yet
// whether it works, right after a start.
func (u *networkUsecase) domesticNamesOverVPN() (over, known bool) {
	u.healthMu.Lock()
	known = len(u.viaByIf) > 0
	u.healthMu.Unlock()
	return u.poolFailoverActive(), known
}

// syncDomesticNames has the home's resolver follow the domestic sites. It asks
// for their names over the domestic lines, and when the VPN carries the sites
// those lines are dead: without a name no site opens. Only then, because the
// restart empties the resolver's memory.
func (u *networkUsecase) syncDomesticNames(ctx context.Context, uplinks []Uplink) error {
	if u.LANRepo == nil || u.dnsmasq == nil {
		return nil
	}
	want, known := u.domesticNamesOverVPN()
	if over, ok := u.dnsmasq.DomesticOverVPN(); !ok || !known || over == want {
		return nil
	}
	lan, err := u.LANRepo.Get(ctx)
	if err != nil || !lan.Enabled {
		return err
	}
	pool, err := u.vpnPoolRead(ctx)
	if err != nil || (want && len(pool.Tunnels) == 0) {
		return err
	}
	_, nftSetOK, err := u.domesticSets(ctx)
	if err != nil {
		return err
	}
	cfg := LANDNSConfig(*lan, uplinks, DefaultDomesticDNS, poolForeignDNS(pool), DomesticSuffix, nftSetOK)
	guest, err := u.guestNet(ctx, lan)
	if err != nil {
		return err
	}
	cfg.Guest, cfg.DomesticOverVPN = guestDHCP(guest), want
	return u.dnsmasq.Replace(ctx, cfg)
}
