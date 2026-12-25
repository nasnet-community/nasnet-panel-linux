package usecase

import (
	"context"
	"errors"
	"slices"
	"time"

	"github.com/nasnet-community/nasnet-panel-linux/internal/homevpn/domain"
	nodeDomain "github.com/nasnet-community/nasnet-panel-linux/internal/node/domain"
	nodeUC "github.com/nasnet-community/nasnet-panel-linux/internal/node/usecase"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/logger"
)

// tunnelQuiet is how old the last sign of the tunnel may be. A VPS that is gone
// can't say so.
const tunnelQuiet = 4 * time.Minute

func (v saved) state() domain.State {
	switch {
	case v.working():
		return domain.SettingUp
	case v.Server != nil && v.Server.Off:
		return domain.SwitchedOff
	case v.Server != nil:
		return domain.On
	case v.Job != nil && v.Job.Phase == domain.PhaseNeedsLogin:
		return domain.NeedsLogin
	case v.Job != nil && v.Job.Phase == domain.PhaseFailed:
		return domain.Failed
	}
	return domain.NotSetUp
}

// View is everything the tab, the dashboard and the settings show.
func (s *Service) View(ctx context.Context) (domain.View, error) {
	if err := s.known(ctx); err != nil {
		return domain.View{}, err
	}
	v := s.now()
	out := domain.View{State: v.state(), People: []domain.Person{}, LeftOnVPS: s.leftView(v)}
	line, err := s.p.Lines.HomeLine(ctx)
	if err != nil && !errors.Is(err, domain.ErrNotReady) {
		return out, err
	}
	if out.WhyNot, err = s.whyNot(ctx, line); err != nil {
		return out, err
	}
	out.CanSetUp = out.WhyNot == ""
	if out.State == domain.NotSetUp {
		return out, nil
	}
	if line.InterfaceID != 0 {
		out.Line = &domain.LineInUse{Label: line.Label, IfName: line.IfName}
	}
	if v.Server == nil {
		s.showJob(&out, v.Job.New)
		return out, nil
	}
	out.Stopped = v.stopped()
	return out, s.showServer(ctx, &out, v, line)
}

// stopped is a later set-up that didn't get through, beside the server.
func (v saved) stopped() *domain.Stopped {
	j := v.Job
	if j == nil {
		return nil
	}
	// One that changes the server itself put our part nowhere else.
	out := &domain.Stopped{Way: j.Request.Way, OnVPS: j.New.installed() && !j.Again}
	switch j.Phase {
	case domain.PhaseFailed:
		out.Needs = domain.NeedsRetry
	case domain.PhaseNeedsLogin:
		out.Needs = domain.NeedsLoginAgain
	default:
		return nil
	}
	return out
}

func (s *Service) whyNot(ctx context.Context, line domain.LineStatus) (domain.WhyNot, error) {
	if line.InterfaceID != 0 {
		return "", nil
	}
	lines, err := s.p.HasLines(ctx)
	if err != nil {
		return "", err
	}
	if !lines {
		return domain.WhyNotRouterSetup, nil
	}
	return domain.WhyNoDomesticLine, nil
}

func (s *Service) showJob(out *domain.View, sv server) {
	out.Way, out.Host, out.OwnDomain, out.Port = sv.Way, sv.host(), sv.Domain != "", sv.Port
	if sv.VPS != nil {
		out.VPS = vpsView(sv, false, nil)
	}
}

func vpsView(sv server, up bool, since *time.Time) *domain.VPSInUse {
	out := &domain.VPSInUse{
		Address: sv.VPS.Address.String(), User: sv.VPS.User, HostKey: sv.VPS.HostKey, Tunnel: domain.TunnelDown, Since: since,
	}
	if sv.VPS.Ready {
		out.Port, out.NodeID = sv.Port, sv.NodeID
	}
	if up {
		out.Tunnel = domain.TunnelConnected
	}
	return out
}

func (s *Service) showServer(ctx context.Context, out *domain.View, v saved, line domain.LineStatus) error {
	sv := *v.Server
	out.Way, out.Host, out.OwnDomain, out.Port = sv.Way, sv.host(), sv.Domain != "", sv.Port
	out.AddressChanged = sv.Changed
	if sv.Site != nil {
		out.Site = &domain.SiteInUse{Name: sv.Site.Name, FoundIn: sv.Site.FoundIn, OK: !sv.Site.Silent}
	}
	if sv.Modem != nil {
		out.Modem = &domain.ModemInUse{OpenedBy: sv.Modem.OpenedBy, Name: sv.Modem.Name, Outside: sv.Modem.Outside, CheckedAt: sv.Modem.CheckedAt}
	}
	up := false
	if sv.VPS != nil {
		var since *time.Time
		var err error
		if up, since, err = s.tunnelState(ctx, sv, false); err != nil {
			return err
		}
		out.VPS = vpsView(sv, up, since)
	}
	members, err := s.members(ctx, sv)
	if err != nil {
		return err
	}
	for _, m := range members {
		p := s.personView(ctx, v, sv, m)
		out.People = append(out.People, p)
		if p.Online {
			out.Connected++
		}
	}
	if out.State == domain.On {
		out.Health = s.health(sv, line, up)
	}
	return nil
}

// health is the worst of what is wrong.
func (s *Service) health(sv server, line domain.LineStatus, tunnelUp bool) domain.Health {
	s.mu.Lock()
	fresh := s.d.Now().Sub(s.since) < s.waits.settle
	s.mu.Unlock()
	wrong := map[domain.Health]bool{
		domain.VPNDown:        !line.VPNUp,
		domain.LineDown:       !line.Up && !line.Unknown,
		domain.VPSDown:        sv.VPS != nil && !tunnelUp && !fresh,
		domain.PortClosed:     sv.Modem != nil && sv.Modem.Outside == domain.OutsideNotReached,
		domain.AddressChanged: sv.Changed != nil,
		domain.Starting:       line.Unknown || (sv.VPS != nil && !tunnelUp),
		domain.Working:        true,
	}
	return domain.Healths[slices.IndexFunc(domain.Healths, func(h domain.Health) bool { return wrong[h] })]
}

// connected is whether the VPS saw this router lately.
func connected(t *nodeUC.ReverseTunnelView, now time.Time) bool {
	return t.State == nodeDomain.ReverseTunnelConnected && (t.LastSeenAt == nil || now.Sub(*t.LastSeenAt) < tunnelQuiet)
}

func warn(err error, what string) {
	if err != nil {
		logger.GetLogger().WithError(err).Warn("[HomeVPN] " + what)
	}
}
