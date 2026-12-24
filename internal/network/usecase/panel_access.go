package usecase

import (
	"context"
	"errors"
	"net/netip"
	"slices"

	homevpn "github.com/nasnet-community/nasnet-panel-linux/internal/homevpn/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/network/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/network/system"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/logger"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/nft"
)

// Said when the panel can't be closed, because nothing would be left to open it from.
const sayNoWayIn = "There is no home network to open the panel from. Set one up first."

// panelGuard closes the panel's login on the lines and the VPN. Nil leaves it open.
func (u *networkUsecase) panelGuard(ctx context.Context, lan *domain.LANConfig, uplinks []Uplink,
	rows []domain.NetworkInterface, vpn VPNRouteState) *nft.PanelGuard {

	if lan == nil || !lan.PanelHomeOnly || u.PanelPort <= 0 || !u.opensFromHome(ctx, *lan, rows) {
		return nil
	}
	names := append(uplinkNames(uplinks), vpn.IfNames...)
	if len(names) == 0 {
		return nil
	}
	slices.Sort(names)
	return &nft.PanelGuard{Ports: []int{u.PanelPort}, IfNames: names}
}

// opensFromHome says whether there is a way in with every line closed. When the
// last one goes, the login opens again: nobody could undo it otherwise.
func (u *networkUsecase) opensFromHome(ctx context.Context, lan domain.LANConfig, rows []domain.NetworkInterface) bool {
	var wifi []domain.WifiConfig
	if u.WifiRepo != nil {
		wifi, _ = u.WifiRepo.List(ctx)
	}
	return slices.ContainsFunc(rows, func(r domain.NetworkInterface) bool {
		switch {
		case !r.Present:
			return false
		case r.Role == domain.RoleMgmt:
			return true
		case !lan.Enabled || (r.Role != domain.RoleLAN && r.Role != domain.RoleLANMember):
			return false
		case !isRadio(r):
			return true
		}
		i := slices.IndexFunc(wifi, func(c domain.WifiConfig) bool { return c.InterfaceID == r.ID })
		return i >= 0 && wantsAP(r, &wifi[i], &lan)
	})
}

// reapplyPanelGuard renders the login's rule from what is stored now.
func (u *networkUsecase) reapplyPanelGuard(ctx context.Context) error {
	if u.Nft == nil {
		return nil
	}
	lan, err := u.LANRepo.Get(ctx)
	if err != nil {
		return err
	}
	rows, err := u.IfRepo.List(ctx)
	if err != nil {
		return err
	}
	guard := u.panelGuard(ctx, lan, uplinksOf(rows), rows, u.vpnRouteState(ctx))
	return u.Nft.Update(ctx, func(rs *nft.Ruleset) { rs.PanelGuard = guard })
}

// openPanelAgain is for a router whose ports have no jobs anymore: the port that
// was a line may be the only way in now. Without a home network the rest of the
// table goes too, or an undone setup would leave its firewall behind.
func (u *networkUsecase) openPanelAgain(ctx context.Context, lan *domain.LANConfig) error {
	if u.Nft == nil {
		return nil
	}
	now := u.Nft.Snapshot()
	switch {
	case now.IsZero():
		return nil
	case lan == nil || !lan.Enabled:
		return u.Nft.Teardown(ctx)
	case now.PanelGuard == nil:
		return nil
	}
	return u.Nft.Update(ctx, func(rs *nft.Ruleset) { rs.PanelGuard = nil })
}

// warnOpenLogin: a start that fails before the rules are written leaves the login
// open, because closing it half blind could shut everybody out.
func (u *networkUsecase) warnOpenLogin(ctx context.Context) {
	lan := u.lanConfig(ctx)
	if lan == nil || !lan.PanelHomeOnly || u.Nft == nil || u.Nft.Snapshot().TargetWaits { // every full table has it
		return
	}
	logger.GetLogger().Warn("[Network] the firewall rules aren't written yet, so the panel's login may be open from outside until the next try works")
}

// SetPanelAccess closes the panel's login from outside, or opens it. Nothing
// changes while a verdict still needs a yes.
func (u *networkUsecase) SetPanelAccess(ctx context.Context, homeOnly, confirmed bool,
	from domain.Caller) (homevpn.PanelAccess, []domain.Verdict, error) {

	var now homevpn.PanelAccess
	var verdicts []domain.Verdict
	if !u.RouterMode || u.LANRepo == nil || u.Nft == nil {
		return now, nil, homevpn.ErrNotReady
	}
	err := whenFree(ctx, func() error {
		if err := u.noChangeWaiting(); err != nil {
			return err
		}
		unlock, err := u.lockHealthNetwork()
		if err != nil {
			return err
		}
		defer unlock()
		// One may have started while this waited for the lock.
		if err := u.noChangeWaiting(); err != nil {
			return err
		}
		now, verdicts, err = u.setPanelAccess(ctx, homeOnly, confirmed, from)
		return err
	})
	if errors.Is(err, system.ErrNetworkBusy) {
		err = homevpn.ErrNetworkBusy
	}
	return now, verdicts, err
}

// noChangeWaiting: undoing a change puts the firewall back as it was, and with it
// this setting.
func (u *networkUsecase) noChangeWaiting() error {
	if m, err := system.ReadMarker(u.Paths); err != nil || m != nil {
		return homevpn.ErrNetworkBusy
	}
	return nil
}

func (u *networkUsecase) setPanelAccess(ctx context.Context, homeOnly, confirmed bool,
	from domain.Caller) (homevpn.PanelAccess, []domain.Verdict, error) {

	lan, err := u.LANRepo.Get(ctx)
	if err != nil {
		return homevpn.PanelAccess{}, nil, err
	}
	was := homevpn.PanelAccess{HomeOnly: lan.PanelHomeOnly}
	if homeOnly {
		v, err := u.closingPanel(ctx, *lan, from)
		if err != nil {
			return was, nil, err
		}
		if v != nil && (v.Level == domain.LevelReject || !confirmed) {
			return was, []domain.Verdict{*v}, nil
		}
	}
	ctx = context.WithoutCancel(ctx) // half of it would be a setting that lies
	if err := u.LANRepo.SetPanelHomeOnly(ctx, homeOnly); err != nil {
		return was, nil, err
	}
	if err := u.reapplyPanelGuard(ctx); err != nil {
		return was, nil, errors.Join(err, u.LANRepo.SetPanelHomeOnly(ctx, was.HomeOnly))
	}
	return homevpn.PanelAccess{HomeOnly: homeOnly}, nil, nil
}

// closingPanel is what speaks against closing the login, nil when nothing does.
func (u *networkUsecase) closingPanel(ctx context.Context, lan domain.LANConfig, from domain.Caller) (*domain.Verdict, error) {
	rows, err := u.IfRepo.List(ctx)
	if err != nil {
		return nil, err
	}
	if !u.opensFromHome(ctx, lan, rows) {
		return &domain.Verdict{Rule: homevpn.Rule, Level: domain.LevelReject, Field: homevpn.FieldHome, Message: sayNoWayIn}, nil
	}
	lan.PanelHomeOnly = true
	guard := u.panelGuard(ctx, &lan, uplinksOf(rows), rows, u.vpnRouteState(ctx))
	if guard == nil {
		return nil, nil
	}
	by := u.peerLink(ctx, from)
	// A browser nobody can place gets asked too: a wrong guess would shut it out.
	if slices.Contains(guard.IfNames, by) || (by == "" && !throughThisRouter(from)) {
		return &domain.Verdict{Rule: homevpn.Rule, Level: domain.LevelConfirm, Field: homevpn.FieldHome, Message: homevpn.SayHomeOnly}, nil
	}
	return nil, nil
}

// throughThisRouter: a proxy on this router stands in front, and that stays open.
func throughThisRouter(c domain.Caller) bool {
	a, err := netip.ParseAddr(c.Peer)
	return err == nil && a.IsLoopback()
}

// proves says whether a yes from this browser shows that the panel still opens. A
// page from before the guard keeps its connection and would say yes for nothing.
func (u *networkUsecase) proves(ctx context.Context) error {
	from, ok := domain.CallerFrom(ctx)
	if !ok || u.Nft == nil {
		return nil
	}
	guard := u.Nft.Snapshot().PanelGuard
	if guard != nil && slices.Contains(guard.IfNames, u.peerLink(ctx, from)) {
		return domain.ErrKeepFromHome
	}
	return nil
}
