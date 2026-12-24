package usecase

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/nasnet-community/nasnet-panel-linux/internal/network/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/network/system"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/events"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/netmark"
)

// ErrBadInput maps to a 400 at the handler, like ErrBadTraceInput does.
var ErrBadInput = errors.New("bad input")

// Keeps the gateway path under the wg0 default; matches networkd's DHCP metric.
const probeRouteMetric = 100

// Operator override. Empty hands control back; addressed by if_name because
// that's the only identity the views expose.
func (u *networkUsecase) SetUplinkForce(ctx context.Context, ifName, state string) error {
	if state != "" && state != "up" && state != "down" {
		return fmt.Errorf("%w: force state must be up, down or empty", ErrBadInput)
	}
	rows, err := u.IfRepo.GetByRole(ctx, domain.RoleWAN)
	if err != nil {
		return err
	}
	for i := range rows {
		if rows[i].IfName != ifName {
			continue
		}
		if err := u.IfRepo.SetForceState(ctx, rows[i].ID, state); err != nil {
			return err
		}
		u.emit(events.EventWANForceState, map[string]any{"if_name": ifName, "state": state})
		return nil
	}
	return fmt.Errorf("%w: no such uplink", ErrBadInput)
}

// Also re-syncs the kill-switch set: the exemption must match the new targets.
func (u *networkUsecase) SetHealthConfig(cfg HealthConfig) {
	u.healthMu.Lock()
	prevPortMap := u.healthCfg.PortMapEnabled
	u.healthCfg = cfg
	u.healthMu.Unlock()
	ctx := context.Background()
	if uplinks, err := u.uplinks(ctx); err == nil && u.IfRepo != nil {
		rows, _ := u.IfRepo.GetByRole(ctx, domain.RoleWAN)
		_ = ApplyKillSwitchState(ctx, u.Nft, uplinks, secondaryGateways(uplinks, rows),
			cfg.probeExemptIPsBySlot())
	}
	// The operator just flipped the mapper; do not make them wait a tick.
	if prevPortMap != cfg.PortMapEnabled {
		u.kickPortMap()
	}
}

func (u *networkUsecase) healthConfigSnapshot() HealthConfig {
	u.healthMu.Lock()
	defer u.healthMu.Unlock()
	if u.healthCfg.DegradedRTTms == nil {
		u.healthCfg = DefaultHealthConfig()
	}
	return u.healthCfg
}

// Tests build the usecase as a bare literal. Callers hold healthMu.
func (u *networkUsecase) ensureHealthMaps() {
	if u.inetStates == nil {
		u.inetStates = map[string]*internetState{}
		u.bootTicks = map[string]int{}
		u.rings = map[string]*healthRing{}
		u.ladders = map[string]uplinkLadder{}
		u.degradedNow = map[string]bool{}
		u.lastEffective = map[string]bool{}
	}
	if u.alone == nil {
		u.alone = map[string]bool{}
	}
	if u.coldLooks == nil {
		u.coldLooks = map[string]int{}
	}
	if u.effectiveSince == nil {
		u.effectiveSince = map[string]time.Time{}
		u.linkBytes = map[string]system.LinkStat{}
		u.routesByIf = map[string][]string{}
	}
	if u.tunnelWasUp == nil {
		u.tunnelWasUp = map[string]bool{}
		u.tunnelLastResolve = map[string]time.Time{}
	}
	if u.serverTries == nil {
		u.serverTries = map[uint]serverTry{}
	}
	if u.viaByIf == nil {
		u.viaByIf = map[string]string{}
	}
	if u.reconnectSince == nil {
		u.reconnectSince = map[string]time.Time{}
	}
}

func (u *networkUsecase) targetProber() TargetProber {
	if u.Prober != nil {
		return u.Prober
	}
	return kernelProbe{}
}

func (u *networkUsecase) inetState(ifName string) *internetState {
	u.healthMu.Lock()
	u.ensureHealthMaps()
	defer u.healthMu.Unlock()
	s, ok := u.inetStates[ifName]
	if !ok {
		s = &internetState{}
		u.inetStates[ifName] = s
	}
	return s
}

func (u *networkUsecase) ring(ifName string) *healthRing {
	u.healthMu.Lock()
	u.ensureHealthMaps()
	defer u.healthMu.Unlock()
	r, ok := u.rings[ifName]
	if !ok {
		r = &healthRing{}
		u.rings[ifName] = r
	}
	return r
}

func (u *networkUsecase) effectiveChanged(ifName string, now bool) bool {
	u.healthMu.Lock()
	u.ensureHealthMaps()
	defer u.healthMu.Unlock()
	was, seen := u.lastEffective[ifName]
	u.lastEffective[ifName] = now
	changed := !seen || was != now
	if changed {
		u.effectiveSince[ifName] = time.Now()
	}
	return changed
}

// Cached per tick: the view must not dial the kernel on every poll.
func (u *networkUsecase) cacheLinkFacts(ctx context.Context, uplinks []Uplink) {
	stats, _ := u.flowSource().LinkStats(ctx)
	routes := map[string][]string{}
	for _, up := range uplinks {
		rs, err := u.Backend.RouteList(ctx, up.Table)
		if err != nil {
			continue
		}
		lines := make([]string, 0, len(rs))
		for _, r := range rs {
			lines = append(lines, routeLine(r))
		}
		routes[up.IfName] = lines
	}
	u.healthMu.Lock()
	defer u.healthMu.Unlock()
	u.ensureHealthMaps()
	if stats != nil {
		u.linkBytes = stats
	}
	for k, v := range routes {
		u.routesByIf[k] = v
	}
}

// One route the way ip route prints it, so an operator can paste it anywhere.
func routeLine(r system.Route) string {
	out := r.Dest
	if r.Gateway != "" {
		out += " via " + r.Gateway
	}
	if r.OifName != "" {
		out += " dev " + r.OifName
	}
	if r.Scope != "" {
		out += " scope " + r.Scope
	}
	if r.Metric > 0 {
		out += " metric " + strconv.Itoa(r.Metric)
	}
	return out
}

// noteAlone says per line whether another way has its traffic. If one has, it
// must prove itself before it gets the traffic back; if none has, it's back soon.
func (u *networkUsecase) noteAlone(uplinks []Uplink) {
	u.healthMu.Lock()
	defer u.healthMu.Unlock()
	u.ensureHealthMaps()
	for _, up := range uplinks {
		alone := u.viaByIf[up.IfName] == ""
		for _, o := range uplinks {
			if o.IfName != up.IfName && o.Slot.IsDomestic() == up.Slot.IsDomestic() && u.lastEffective[o.IfName] {
				alone = false
			}
		}
		u.alone[up.IfName] = alone
	}
}

func (u *networkUsecase) isAlone(ifName string) bool {
	u.healthMu.Lock()
	defer u.healthMu.Unlock()
	return u.alone[ifName]
}

func (u *networkUsecase) internetLimits(ifName string) internetLimits {
	if u.isAlone(ifName) {
		return defaultInternetLimits().alone()
	}
	return defaultInternetLimits()
}

// comingBack is true while something the home waits for has started to answer.
func (u *networkUsecase) comingBack() bool {
	u.healthMu.Lock()
	var names []string
	for name, alone := range u.alone {
		if alone {
			names = append(names, name)
		}
	}
	u.healthMu.Unlock()
	return slices.ContainsFunc(names, func(name string) bool {
		down, passes, _ := u.inetState(name).progress()
		return (down && passes > 0) || u.health.comingBack(name)
	})
}

// What the internet damper is still waiting for, nil when there is nothing to
// come back from.
func (u *networkUsecase) recoveryFor(ifName string) *RecoveryView {
	down, passes, lastDownAt := u.inetState(ifName).progress()
	if !down {
		return nil
	}
	lim := u.internetLimits(ifName)
	left := int((lim.Dwell - time.Since(lastDownAt)) / time.Second)
	if left < 0 {
		left = 0
	}
	return &RecoveryView{Passes: passes, Needed: lim.SuccsToUp, DwellSecondsLeft: left}
}

// poolConnectedNow: one member with a fresh handshake makes failover viable.
func (u *networkUsecase) poolConnectedNow(ctx context.Context) bool {
	for _, t := range u.vpnPoolNow(ctx).Tunnels {
		if st, err := u.wg().Status(ctx, t.IfName); err == nil && st.Connected() {
			return true
		}
	}
	return false
}

func (u *networkUsecase) currentPoolNexthops() []system.Nexthop {
	u.healthMu.Lock()
	defer u.healthMu.Unlock()
	return append([]system.Nexthop(nil), u.poolNH...)
}

// publishPoolNH records the set table 203's default now holds and announces a
// move. Every writer of that route calls it, or a reader gets a stale set.
func (u *networkUsecase) publishPoolNH(nh []system.Nexthop) {
	var key strings.Builder
	for _, n := range nh {
		fmt.Fprintf(&key, "%s/%d ", n.OifName, n.Weight)
	}
	u.healthMu.Lock()
	u.ensureHealthMaps()
	// Boot is not a change — but neither is an emptied pool a boot, so the flag
	// tracks it rather than the key, which is "" in both cases.
	changed := u.poolKeyKnown && key.String() != u.lastPoolKey
	u.lastPoolKey, u.poolKeyKnown = key.String(), true
	u.poolNH = append([]system.Nexthop(nil), nh...)
	u.healthMu.Unlock()

	if changed {
		names := make([]string, 0, len(nh))
		for _, n := range nh {
			names = append(names, n.OifName)
		}
		u.emit(events.EventVPNPoolChanged, map[string]any{"active": names})
	}
}

// One route op per secondary per tick. A kernel refusal bubbles up so the
// caller can't record a recovery that never happened.
func (u *networkUsecase) applyRouteState(ctx context.Context, up Uplink, gw string, st routeState) error {
	guarded := gw != "" && (st == routeUp || u.health.EverUp(up.IfName))
	if !guarded {
		return nil
	}
	switch st {
	case routeUp:
		return u.Backend.RouteReplace(ctx, system.Route{
			Table: up.Table, Dest: "default", Gateway: gw, OifName: up.IfName, OnLink: up.GatewayOnLink,
		})
	case routeWithdraw:
		_ = u.Backend.RouteDel(ctx, system.Route{Table: up.Table, Dest: "default"})
	}
	return nil
}

// One route op per domestic per tick, from the group plan. Whatever leaves the
// table with a foreign default keeps the own gateway at metric 100: the probe
// binds to the device, and an oif-bound lookup skips nexthops on other devices.
func (u *networkUsecase) applyDomesticRoute(ctx context.Context, r domesticRoute) error {
	if !u.domesticReady(r) {
		return nil
	}
	probeHelper := system.Route{
		Table: r.Up.Table, Dest: "default", Gateway: r.Gateway, OifName: r.Up.IfName, OnLink: r.Up.GatewayOnLink,
		Metric: probeRouteMetric,
	}
	via := ""
	switch r.Via {
	case viaOwn:
		if err := u.Backend.RouteReplace(ctx, system.Route{
			Table: r.Up.Table, Dest: "default", Gateway: r.Gateway, OifName: r.Up.IfName, OnLink: r.Up.GatewayOnLink,
		}); err != nil {
			return err
		}
		_ = u.Backend.RouteDel(ctx, probeHelper)
	case viaSibling:
		if err := u.Backend.RouteReplace(ctx, system.Route{
			Table: r.Up.Table, Dest: "default", Gateway: r.Sibling.Gateway, OifName: r.Sibling.Up.IfName, OnLink: r.Sibling.Up.GatewayOnLink,
		}); err != nil {
			return err
		}
		if r.Gateway != "" {
			_ = u.Backend.RouteReplace(ctx, probeHelper)
		}
		via = r.Sibling.Up.IfName
	case viaPool:
		nh := u.domesticPoolNexthops(ctx)
		if len(nh) == 0 {
			// The VPNUp gate should prevent this; never install an empty default.
			return nil
		}
		if err := u.Backend.RouteReplace(ctx, system.Route{
			Table: r.Up.Table, Dest: "default", Nexthops: nh,
		}); err != nil {
			return err
		}
		if r.Gateway != "" {
			_ = u.Backend.RouteReplace(ctx, probeHelper)
		}
		via = "pool"
	case viaNone:
		_ = u.Backend.RouteDel(ctx, system.Route{Table: r.Up.Table, Dest: "default"})
		// The kernel deletes only the lowest metric; the probe helper goes too.
		_ = u.Backend.RouteDel(ctx, system.Route{Table: r.Up.Table, Dest: "default", Metric: probeRouteMetric})
	}
	u.recordVia(r.Up.IfName, via, r.Via == viaNone)
	return nil
}

// Automatic measurements need boot warm-up; a persisted force-down does
// not. Otherwise a restart restores the disabled primary ahead of backups.
func (u *networkUsecase) domesticReady(r domesticRoute) bool {
	if r.Via == viaOwn {
		return r.Gateway != ""
	}
	return r.ForcedDown || r.Moved || u.health.EverUp(r.Up.IfName) || u.viaOf(r.Up.IfName) != ""
}

func (u *networkUsecase) domesticPoolNexthops(ctx context.Context) []system.Nexthop {
	if nh := u.currentPoolNexthops(); len(nh) > 0 {
		return nh
	}
	// First tick after boot: the pool loop hasn't published a set yet.
	return poolNexthops(u.poolMembers(u.vpnPoolNow(ctx)), u.poolStrategyNow(), u.poolCarrierNow())
}

// recordVia is the failover feed: entering or moving announces where the
// traffic went, coming home says restored, and an empty table says lost.
func (u *networkUsecase) recordVia(ifName, via string, withdrawn bool) {
	u.healthMu.Lock()
	u.ensureHealthMaps()
	was, seen := u.viaByIf[ifName]
	u.viaByIf[ifName] = via
	u.healthMu.Unlock()
	if seen && was == via {
		return
	}
	switch {
	case via != "":
		u.emit(events.EventWANFailover, map[string]any{"if_name": ifName, "to": via})
	case !seen:
		// First observation and the line stands on its own: nothing to say.
	case withdrawn:
		u.emit(events.EventWANFailoverLost, map[string]any{"if_name": ifName})
	default:
		u.emit(events.EventWANFailoverRestored, map[string]any{"if_name": ifName})
	}
}

// A vanished port isn't riding anything; keep it and the banner sticks.
func (u *networkUsecase) pruneVia(uplinks []Uplink) {
	keep := make(map[string]bool, len(uplinks))
	for _, up := range uplinks {
		keep[up.IfName] = true
	}
	u.healthMu.Lock()
	defer u.healthMu.Unlock()
	for name := range u.viaByIf {
		if !keep[name] {
			delete(u.viaByIf, name)
		}
	}
}

func (u *networkUsecase) viaOf(ifName string) string {
	u.healthMu.Lock()
	defer u.healthMu.Unlock()
	u.ensureHealthMaps()
	return u.viaByIf[ifName]
}

// Domestic traffic on the pool is the state the banner and the mirror care about.
func (u *networkUsecase) poolFailoverActive() bool {
	u.healthMu.Lock()
	defer u.healthMu.Unlock()
	for _, v := range u.viaByIf {
		if v == "pool" {
			return true
		}
	}
	return false
}

func (u *networkUsecase) observeDegraded(up Uplink, cfg HealthConfig, ring *healthRing) {
	samples := ring.snapshot()
	loss, rtt := lossPct(samples, 20), medianRTT(samples, 20)
	limit, lossLimit := cfg.DegradedRTTms[up.Slot], cfg.degradedLossFor(up.Slot)
	degraded := len(samples) >= 20 && (loss >= lossLimit || (limit > 0 && rtt > limit))
	u.healthMu.Lock()
	u.ensureHealthMaps()
	was := u.degradedNow[up.IfName]
	u.degradedNow[up.IfName] = degraded
	u.healthMu.Unlock()
	if degraded != was {
		u.emit(events.EventWANDegraded, map[string]any{
			"if_name": up.IfName, "slot": string(up.Slot), "entered": degraded,
			"loss_pct": loss, "median_rtt_ms": rtt,
		})
	}
}

func (u *networkUsecase) storeLadder(ctx context.Context, up Uplink, force string, gatewayUp, inetUp, inetKnown bool, results []ProbeResult) {
	carrier := "unknown"
	hasCarrier := true
	if ok, err := u.health.Probe.Carrier(ctx, up.IfName); err == nil {
		hasCarrier = ok
		carrier = "down"
		if ok {
			carrier = "up"
		}
	}
	// A cold damper reads down through its first streak; warm-up, not an outage.
	gwKnown := gatewayUp || u.health.EverUp(up.IfName) ||
		u.tickCount(up.IfName) > u.health.Damping.SuccessesToUp
	layer := func(up bool) string {
		if up {
			return "up"
		}
		return "down"
	}
	gw := "unknown"
	if gwKnown {
		gw = layer(gatewayUp)
	}
	inet := "unknown"
	if inetKnown {
		inet = layer(inetUp)
	}
	u.healthMu.Lock()
	u.ensureHealthMaps()
	degraded := u.degradedNow[up.IfName]
	u.ladders[up.IfName] = uplinkLadder{
		Carrier:  carrier,
		Gateway:  gw,
		Internet: inet,
		Degraded: degraded,
		Verdict:  verdictFor(force, hasCarrier, gwKnown, gatewayUp, inetUp, inetKnown, degraded),
		Results:  results,
	}
	u.healthMu.Unlock()
}

func (u *networkUsecase) tickCount(ifName string) int {
	u.healthMu.Lock()
	defer u.healthMu.Unlock()
	u.ensureHealthMaps()
	u.bootTicks[ifName]++
	return u.bootTicks[ifName]
}

// Foreign group mark, so each socket walks the same path real traffic takes.
func (u *networkUsecase) probePool(ctx context.Context, cfg HealthConfig) {
	// A failed read is not an empty pool: pruning on one would drop every
	// damper and re-admit tunnels the ladder had already ejected.
	pool, err := u.vpnPoolRead(ctx)
	if err != nil {
		return
	}
	want := map[string]bool{}
	for _, t := range pool.Tunnels {
		want[t.IfName] = true
	}
	// Members gone: drop the readings or their cards freeze.
	u.healthMu.Lock()
	u.ensureHealthMaps()
	for name := range u.ladders {
		if system.IsWGLink(name) && !want[name] {
			delete(u.ladders, name)
			delete(u.rings, name)
			delete(u.inetStates, name)
			delete(u.degradedNow, name)
			delete(u.alone, name)
		}
	}
	for _, t := range pool.Tunnels {
		u.alone[t.IfName] = !slices.ContainsFunc(pool.Tunnels, func(o tunnel) bool {
			s := u.inetStates[o.IfName]
			if o.IfName == t.IfName || s == nil {
				return false
			}
			down, ever := s.snapshot()
			return ever && !down
		})
	}
	u.healthMu.Unlock()
	if !pool.Active() || len(cfg.TargetsForeign) == 0 {
		return
	}

	for _, t := range pool.Tunnels {
		results := probeAll(ctx, u.targetProber(), t.IfName,
			netmark.GroupMark(netmark.GroupForeign), cfg.TargetsForeign)
		answered := anyUp(results)
		state := u.inetState(t.IfName)
		up, _ := state.observe(answered, u.internetLimits(t.IfName), time.Now())
		_, everAnswered := state.snapshot()
		u.ring(t.IfName).push(tickSample(time.Now(), results))

		samples := u.ring(t.IfName).snapshot()
		loss, rtt := lossPct(samples, 20), medianRTT(samples, 20)
		limit := cfg.DegradedRTTms[domain.SlotSecondary]
		degraded := len(samples) >= 20 && (loss >= cfg.degradedGroupLossFor(domain.SlotSecondary) || (limit > 0 && rtt > limit))

		inet := "down"
		if up {
			inet = "up"
		}
		u.healthMu.Lock()
		u.ensureHealthMaps()
		wasDegraded := u.degradedNow[t.IfName]
		u.degradedNow[t.IfName] = degraded
		u.ladders[t.IfName] = uplinkLadder{
			Internet: inet,
			Degraded: degraded,
			Verdict:  tunnelVerdict(everAnswered, up, degraded),
			Results:  results,
		}
		u.healthMu.Unlock()
		if degraded != wasDegraded {
			u.emit(events.EventVPNDegraded, map[string]any{
				"profile_id": t.Profile.ID, "name": t.Profile.Name, "entered": degraded,
				"loss_pct": loss, "median_rtt_ms": rtt,
			})
		}
	}
	// Elect before the routes are written, so this tick carries on the winner.
	u.announceCarrier(u.electCarrier(u.poolMembers(pool), cfg.PoolStrategy), pool)
	_ = u.applyPoolRoutes(ctx)
}

// The box moved the traffic, not the operator, so the feed says why.
func (u *networkUsecase) announceCarrier(sw *carrierSwitch, pool vpnPool) {
	if sw == nil {
		return
	}
	names := map[string]string{}
	for _, t := range pool.Tunnels {
		names[t.IfName] = t.Profile.Name
	}
	u.emit(events.EventVPNCarrierSwitched, map[string]any{
		"from": names[sw.From], "to": names[sw.To],
		"from_if_name": sw.From, "to_if_name": sw.To, "reason": sw.Reason,
		"from_rtt_ms": sw.FromRTT, "to_rtt_ms": sw.ToRTT,
	})
}

// applyPoolRoutes rewrites the pool defaults from current dampers and roles and
// mirrors them into the domestic table while failover holds.
func (u *networkUsecase) applyPoolRoutes(ctx context.Context) error {
	// Same reason as probePool: an unreadable pool must not clear table 203.
	pool, err := u.vpnPoolRead(ctx)
	if err != nil {
		return err
	}
	uplinks, err := u.uplinks(ctx)
	if err != nil {
		return err
	}
	if err := u.applyVPNRoutes(ctx, pool, uplinks); err != nil {
		return err
	}
	nh := u.currentPoolNexthops()
	if len(nh) == 0 || vpnRidesDomestic(uplinks) {
		return nil
	}
	// The failover route is a mirror; a pool reshuffle has to reach it too.
	for _, up := range uplinks {
		if up.Slot.IsDomestic() && u.viaOf(up.IfName) == "pool" {
			_ = u.Backend.RouteReplace(ctx, system.Route{
				Table: up.Table, Dest: "default", Nexthops: nh,
			})
		}
	}
	return nil
}
