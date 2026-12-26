package usecase

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"slices"

	"github.com/nasnet-community/nasnet-panel-linux/internal/network/domain"
)

// Nil storage still takes a strategy; it just forgets it at the next boot.
type PoolSettings interface {
	Set(ctx context.Context, key, value string) error
}

// Instant like a pin: the worst it does is move traffic between trusted tunnels.
func (u *networkUsecase) SetPoolStrategy(ctx context.Context, strategy string) error {
	s, ok := ParsePoolStrategy(strategy)
	if !ok {
		return fmt.Errorf("%w: %q is not a way to use the pool", ErrValidationFailed, strategy)
	}
	if u.PoolSettings != nil {
		if err := u.PoolSettings.Set(ctx, PoolStrategyKey, string(s)); err != nil {
			return err
		}
	}
	// The settings callback is boot-time wiring; a control that waits reads broken.
	u.healthMu.Lock()
	if u.healthCfg.DegradedRTTms == nil {
		u.healthCfg = DefaultHealthConfig()
	}
	u.healthCfg.PoolStrategy = s
	// The old carrier belongs to the old strategy.
	u.poolCarrier, u.poolChallenger, u.poolChallengeTicks = "", "", 0
	u.healthMu.Unlock()

	pool := u.vpnPoolNow(ctx)
	u.announceCarrier(u.electCarrier(u.poolMembers(pool), s), pool)
	return u.applyPoolRoutes(ctx)
}

// The drag order, first to last. Stored under every strategy, so switching to
// the chain finds the order the operator left behind.
func (u *networkUsecase) SetPoolOrder(ctx context.Context, ids []uint) error {
	if u.VPNRepo == nil {
		return errors.New("no VPN storage configured")
	}
	u.planMu.Lock() // a change under way may turn one of them off
	defer u.planMu.Unlock()
	enabled, err := u.VPNRepo.Enabled(ctx)
	if err != nil {
		return err
	}
	known := make(map[uint]bool, len(enabled))
	for i := range enabled {
		known[enabled[i].ID] = true
	}
	seen := make(map[uint]bool, len(ids))
	for _, id := range ids {
		if !known[id] {
			return fmt.Errorf("%w: %d is not in the pool", ErrValidationFailed, id)
		}
		if seen[id] {
			return fmt.Errorf("%w: %d is listed twice", ErrValidationFailed, id)
		}
		seen[id] = true
	}
	if len(ids) != len(enabled) {
		// A partial order leaves the rest sharing a position.
		return fmt.Errorf("%w: the order must name every tunnel in the pool", ErrValidationFailed)
	}
	return u.useOrder(ctx, ids)
}

func (u *networkUsecase) useOrder(ctx context.Context, ids []uint) error {
	if err := u.VPNRepo.SetOrder(ctx, ids); err != nil {
		return err
	}
	// Someone asked for this, so the feed must not call it a failover.
	u.electCarrier(u.poolMembers(u.vpnPoolNow(ctx)), u.poolStrategyNow())
	return u.applyPoolRoutes(ctx)
}

// chainOf is the pool in failover order. A tie goes by slot, as in the routes.
func chainOf(enabled []domain.VPNProfile) []domain.VPNProfile {
	slot := func(p domain.VPNProfile) int {
		if p.WGSlot == nil {
			return domain.MaxEnabledProfiles
		}
		return *p.WGSlot
	}
	out := slices.Clone(enabled)
	slices.SortStableFunc(out, func(a, b domain.VPNProfile) int {
		return cmp.Or(cmp.Compare(a.Priority, b.Priority), cmp.Compare(slot(a), slot(b)))
	})
	return out
}

func idsOf(rows []domain.VPNProfile) []uint {
	out := make([]uint, 0, len(rows))
	for i := range rows {
		out = append(out, rows[i].ID)
	}
	return out
}

// placesOf is each member's place in the failover order, first is 0.
func placesOf(pool vpnPool) map[uint]int {
	rows := make([]domain.VPNProfile, 0, len(pool.Tunnels))
	for _, t := range pool.Tunnels {
		rows = append(rows, *t.Profile)
	}
	out := make(map[uint]int, len(rows))
	for i, id := range idsOf(chainOf(rows)) {
		out[id] = i
	}
	return out
}

// vpnRolesOf names the role of every VPN: the one it has, or would get when it is
// turned on. Empty unless they fail over.
func (u *networkUsecase) vpnRolesOf(profiles []domain.VPNProfile) map[uint]domain.VPNRole {
	out := map[uint]domain.VPNRole{}
	if u.poolStrategyNow() != StrategyOrder {
		return out
	}
	on := chainOf(slices.DeleteFunc(slices.Clone(profiles), func(p domain.VPNProfile) bool { return !p.Enabled }))
	for i := range profiles {
		p := &profiles[i]
		at := placeAmong(p, on)
		if p.Enabled {
			at = slices.IndexFunc(on, func(o domain.VPNProfile) bool { return o.ID == p.ID })
		}
		out[p.ID] = domain.VPNRoleAt(at)
	}
	return out
}

// SetVPNRole gives one VPN a role. Whoever had it gets the old one, so there are
// never two of the same. Instant like the order.
func (u *networkUsecase) SetVPNRole(ctx context.Context, id uint, role domain.VPNRole) error {
	if u.VPNRepo == nil {
		return errors.New("no VPN storage configured")
	}
	to, ok := role.Place()
	if !ok {
		return fmt.Errorf("%w: %q is not a role", ErrValidationFailed, role)
	}
	u.planMu.Lock()
	defer u.planMu.Unlock()
	if _, err := u.VPNRepo.Get(ctx, id); err != nil {
		return err
	}
	enabled, err := u.VPNRepo.Enabled(ctx)
	if err != nil {
		return err
	}
	chain := chainOf(enabled)
	at := slices.IndexFunc(chain, func(p domain.VPNProfile) bool { return p.ID == id })
	if at < 0 {
		return fmt.Errorf("%w: turn this VPN on first", ErrValidationFailed)
	}
	if domain.VPNRoleAt(at) == role {
		return nil
	}
	if to >= len(chain) {
		return fmt.Errorf("%w: only %d VPNs are on, so there is no such role", ErrValidationFailed, len(chain))
	}
	ids := idsOf(chain)
	ids[at], ids[to] = ids[to], ids[at]
	return u.useOrder(ctx, ids)
}

// joinChain gives a VPN that was just turned on its place: the role asked for,
// the place it had before, or the end. The ones behind it move down.
func (u *networkUsecase) joinChain(ctx context.Context, id uint, role domain.VPNRole) error {
	p, err := u.VPNRepo.Get(ctx, id)
	if err != nil {
		return err
	}
	enabled, err := u.VPNRepo.Enabled(ctx)
	if err != nil {
		return err
	}
	others := slices.DeleteFunc(chainOf(enabled), func(o domain.VPNProfile) bool { return o.ID == id })
	at := placeAmong(p, others)
	if to, ok := role.Place(); ok {
		at = min(to, len(others))
	}
	return u.VPNRepo.SetOrder(ctx, slices.Insert(idsOf(others), at, id))
}

// placeAmong is the place it had before it was turned off, or the end.
func placeAmong(p *domain.VPNProfile, others []domain.VPNProfile) int {
	if p.HasPlace {
		if i := slices.IndexFunc(others, func(o domain.VPNProfile) bool { return o.Priority >= p.Priority }); i >= 0 {
			return i
		}
	}
	return len(others)
}
