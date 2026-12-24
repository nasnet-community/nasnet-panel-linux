package usecase

import (
	"context"
	"errors"
	"net/netip"
	"slices"
	"time"

	"github.com/nasnet-community/nasnet-panel-linux/internal/homevpn/domain"
	nodeUC "github.com/nasnet-community/nasnet-panel-linux/internal/node/usecase"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/logger"
)

// leftFor is how long a silent VPS is tried again. After that only a person can
// clean it.
const leftFor = 24 * time.Hour

// partWith cleans a VPS that isn't used any more, or leaves it as it is.
func (s *Service) partWith(ctx context.Context, was domain.VPSInstalled, onVPS domain.OnVPS) (domain.VPSAfter, error) {
	if onVPS == domain.VPSKeep {
		return domain.VPSLeft, nil
	}
	v := s.now()
	if slices.Contains(v.Cleaned, was.NodeID) {
		if v.leftAt(was.Address) {
			return domain.VPSSilent, nil
		}
		return domain.VPSCleaned, nil
	}
	err := s.cleanVPS(ctx, was)
	if err != nil && ctx.Err() != nil {
		return "", ctx.Err() // the panel stops; the VPS isn't to blame
	}
	after := domain.VPSCleaned
	if err != nil {
		logger.GetLogger().WithError(s.logins.clean(err).Cause).Warnf("[HomeVPN] The VPS at %s couldn't be cleaned", was.Address)
		after = domain.VPSSilent
	}
	// Before its row goes: asked once more, a clean VPS is as silent as a broken one.
	return after, s.save(ctx, func(v *saved) {
		v.Cleaned = with(v.Cleaned, was.NodeID)
		if after == domain.VPSSilent {
			v.forget(was.Address)
			v.Left = append(v.Left, left{VPSInstalled: was, At: s.d.Now().UTC()})
		}
	})
}

func (s *Service) cleanVPS(ctx context.Context, was domain.VPSInstalled) error {
	ctx, cancel := context.WithTimeout(ctx, cleanLimit)
	defer cancel()
	return s.p.VPS.RemoveFromVPS(ctx, was)
}

func (v saved) leftAt(address netip.Addr) bool {
	return slices.ContainsFunc(v.Left, func(l left) bool { return l.Address == address })
}

func (v *saved) forget(address netip.Addr) {
	v.Left = slices.DeleteFunc(v.Left, func(l left) bool { return l.Address == address })
}

// leftView is the oldest one. The next is shown when that is done.
func (s *Service) leftView(v saved) *domain.LeftOnVPS {
	if len(v.Left) == 0 {
		return nil
	}
	l := v.Left[0]
	return &domain.LeftOnVPS{Address: l.Address.String(), Command: s.p.VPS.CleanCommand(l.VPSInstalled)}
}

// ForgetLeft is for a person who cleaned the VPS, or won't.
func (s *Service) ForgetLeft(ctx context.Context) error {
	if err := s.known(ctx); err != nil {
		return err
	}
	v := s.now()
	if len(v.Left) == 0 {
		return nil
	}
	address := v.Left[0].Address
	if err := s.save(ctx, func(v *saved) { v.forget(address) }); err != nil {
		return err
	}
	s.audit(ctx, auditLeft, map[string]any{"address": address, "vps": "forgotten"})
	return nil
}

// cleanLeft tries the silent ones again. Their agents know this panel, so it
// takes no login.
func (s *Service) cleanLeft(ctx context.Context) {
	for _, l := range s.now().Left {
		if l.GaveUp || l.AgentPort == 0 || s.d.Now().Sub(l.At) >= leftFor {
			continue
		}
		warn(guard(func() error { return s.cleanAgain(ctx, l) }), "Can't note how it went with the old VPS")
	}
}

// cleanAgain takes no turn: a VPS that is silent would hold up everybody who
// clicks. Only a set-up on the same VPS waits for it, see cleaned.
func (s *Service) cleanAgain(ctx context.Context, l left) error {
	if line, err := s.p.Lines.HomeLine(ctx); err != nil || !line.Up {
		return nil
	}
	over := make(chan struct{})
	defer close(over)
	s.mu.Lock()
	s.cleaning = over
	s.mu.Unlock()
	if s.uses(l.Address) {
		return nil
	}
	err := s.p.Lines.OverHomeLine(ctx, domain.LinePick{}, func(ctx context.Context, dial domain.DialFunc) error {
		at := netip.AddrPortFrom(l.Address, uint16(l.AgentPort))
		return s.cleanVPS(nodeUC.WithOldAgent(ctx, nodeUC.OldAgent{At: at, Dial: dial}), l.VPSInstalled)
	})
	switch {
	case err == nil:
		if err := s.save(ctx, func(v *saved) { v.forget(l.Address) }); err != nil {
			return err
		}
		s.auditBy(ctx, by{}, auditLeft, map[string]any{"address": l.Address, "vps": domain.VPSCleaned})
	case ctx.Err() == nil && hopeless(err):
		logger.GetLogger().WithError(s.logins.clean(err).Cause).Warnf("[HomeVPN] The VPS at %s can only be cleaned by hand", l.Address)
		return s.save(ctx, func(v *saved) {
			for i := range v.Left {
				if v.Left[i].Address == l.Address {
					v.Left[i].GaveUp = true
				}
			}
		})
	}
	return nil
}

// uses is whether a server, or a set-up under way, is on the VPS at address.
func (s *Service) uses(address netip.Addr) bool {
	v, at := s.now(), address.String()
	return v.working() && v.Job.New.onVPS(at) || s.has(func(v server) bool { return v.onVPS(at) })
}

// cleaned waits until no VPS is being cleaned any more. The set-up that asks is
// in the row already, so none begins on its VPS after this.
func (s *Service) cleaned(ctx context.Context) error {
	s.mu.Lock()
	over := s.cleaning
	s.mu.Unlock()
	if over == nil {
		return nil
	}
	select {
	case <-over:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}

// hopeless is a VPS that did answer, and will say the same next time.
func hopeless(err error) bool {
	code := domain.ProblemOf(err).Code
	return errors.Is(err, nodeUC.ErrOldAgentRefused) || code == domain.CodeVPSInUse || code == domain.CodeVPSUnfit
}
