package usecase

import (
	"context"

	"github.com/nasnet-community/nasnet-panel-linux/internal/homevpn/domain"
	networkDomain "github.com/nasnet-community/nasnet-panel-linux/internal/network/domain"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/logger"
)

var (
	_ networkDomain.HomeVPNHook  = (*Service)(nil)
	_ networkDomain.HomeVPNState = (*Service)(nil)
)

// Hold keeps what the router's setup asks for until the home network is
// confirmed. It changes nothing else.
func (s *Service) Hold(ctx context.Context, runID string, req *networkDomain.VPNServerRequest) error {
	if req == nil {
		return nil
	}
	who, key := whoAsks(ctx), s.seenKey(*req)
	s.mu.Lock()
	s.unsure = false // this setup is alive, it tells how it went
	if req.On {
		s.dropCheck() // its login would take the place of this one's
	}
	s.mu.Unlock()
	return s.save(ctx, func(v *saved) {
		v.Held = &held{ID: newID(), RunID: runID, Request: *req.WithoutSecrets(), By: who, HostKey: key}
		if !req.On && v.Server == nil {
			v.Held = nil // nothing to turn off
		}
	})
}

// Begin starts what was held. It waits for nothing, a new setup waits for it:
// while something else is under way it refuses and is asked again. A second one
// for the same setup does nothing.
func (s *Service) Begin(ctx context.Context, runID string) error {
	if err := s.known(ctx); err != nil {
		return err
	}
	if h := s.now().Held; h == nil || h.RunID != runID {
		return nil
	}
	s.mu.Lock()
	base := s.base
	s.mu.Unlock()
	if base == nil {
		return domain.ErrBusy
	}
	end, _, err := s.claimNow()
	if err != nil {
		return err
	}
	defer end()
	h := s.now().Held
	if h == nil || h.RunID != runID {
		return nil
	}
	if !h.Request.On {
		return s.beginOff(ctx, base, *h)
	}
	err = s.save(ctx, func(v *saved) {
		v.begin(h.ID, h.Request, runID, s.d.Nodes.LocalNodeID(), h.HostKey)
		v.Held = nil
	})
	if err != nil {
		return err
	}
	s.auditBy(ctx, h.By, auditSetUp, h.Request)
	s.launch()
	return nil
}

// beginOff only writes it down. Closing the connection takes a while.
func (s *Service) beginOff(ctx, base context.Context, h held) error {
	on := false
	err := s.save(ctx, func(v *saved) {
		if v.Held = nil; v.Server != nil {
			on, v.Server.Off = !v.Server.Off, true
		}
	})
	if err != nil || !on {
		return err
	}
	s.auditBy(ctx, h.By, auditTurn, map[string]any{"on": false})
	go s.settle(base)
	return nil
}

// Drop forgets what was held: the home network went back.
func (s *Service) Drop(runID string) {
	h := s.now().Held
	if h == nil || h.RunID != runID {
		return
	}
	s.mustSave(context.Background(), func(v *saved) {
		if v.Held != nil && v.Held.RunID == runID {
			v.Held = nil
		}
	})
	if h.Request.Way == domain.WayVPS {
		s.forgetLogin()
	}
}

// Answers is what is set up, in the wizard's own words. An error keeps the
// router from being set up again, so it is only for a row nobody can read.
func (s *Service) Answers(ctx context.Context) (*networkDomain.VPNServerRequest, error) {
	if err := s.known(ctx); err != nil {
		return nil, err
	}
	v := s.now()
	if v.Server == nil {
		return nil, nil
	}
	sv := *v.Server
	out := &domain.Request{On: !sv.Off, Way: sv.Way, Host: sv.Domain, Port: sv.Port}
	if sv.Site != nil && sv.Site.FoundIn == domain.FoundByHand {
		out.Site = sv.Site.Name
	}
	if sv.VPS != nil {
		out.VPS = &domain.VPSRequest{Address: sv.VPS.Address.String(), SSHPort: sv.VPS.SSHPort, User: sv.VPS.User}
	}
	members, err := s.members(ctx, sv)
	warn(err, "Can't tell who the first person is")
	for _, m := range members {
		if out.Person == "" || (v.Job != nil && v.Job.Person != nil && v.Job.Person.ID == m.sub.ID) {
			out.Person = m.sub.Label
		}
	}
	return out, nil
}

// NeedsLogin is false for a VPS that has our part already, or whose login is
// still in memory.
func (s *Service) NeedsLogin(at domain.VPSRequest) bool {
	v := s.now()
	if v.Server.onVPS(at.Address) && v.Server.installed() {
		return false
	}
	if v.Job != nil && v.Job.New.onVPS(at.Address) && v.Job.New.installed() {
		return false
	}
	return !s.logins.has(at.LoginID, at.Address)
}

// Settled is false while a job works, waits for a login or has failed.
func (s *Service) Settled() bool {
	j := s.now().Job
	return j == nil || j.Phase == domain.PhaseDone
}

// settleHeld decides about a request that was held when the panel stopped. The
// router's own setup knows how it went.
func (s *Service) settleHeld(ctx context.Context) {
	h, unsure := s.now().Held, false
	defer func() {
		s.mu.Lock()
		s.unsure = unsure
		s.mu.Unlock()
	}()
	if h == nil {
		return
	}
	run, err := s.p.Setup.SetupRun(ctx)
	if err != nil {
		unsure = true
		logger.GetLogger().WithError(err).Warn("[HomeVPN] Can't tell how the router's setup went; the VPN server waits")
		return
	}
	if run != nil && run.ID == h.RunID {
		switch run.Phase {
		case networkDomain.SetupApplying, networkDomain.SetupWaiting:
			return // it tells when it is over
		case networkDomain.SetupKept:
			if err := s.Begin(ctx, h.RunID); err != nil {
				unsure = true
				logger.GetLogger().WithError(err).Warn("[HomeVPN] The VPN server can't start yet")
			}
			return
		}
	}
	s.Drop(h.RunID)
}

// resume goes on with a job the last panel didn't finish.
func (s *Service) resume(ctx context.Context) {
	s.mu.Lock()
	runs := s.job != nil
	s.mu.Unlock()
	j := s.now().Job
	if runs || j == nil || j.Phase != domain.PhaseWorking {
		return
	}
	if on := j.New.VPS; on != nil && !on.Ready && j.Broke == nil {
		if _, ok := s.logins.at(on.Address.String()); !ok {
			at := domain.StepSignIn
			if j.did(at) {
				at = domain.StepInstall
			}
			s.waitForLogin(ctx, at)
			return
		}
	}
	s.launch()
}

// waitForLogin leaves the VPS as it is: without a login nothing can be taken
// back there, and the next install goes on with it.
func (s *Service) waitForLogin(ctx context.Context, at domain.StepID) {
	s.mustSave(ctx, func(v *saved) {
		j := v.Job
		for i := range j.Steps {
			switch {
			case j.Steps[i].ID == at:
				j.Steps[i] = domain.Step{ID: at, State: domain.StepFailed}
			case !j.did(j.Steps[i].ID):
				j.Steps[i] = domain.Step{ID: j.Steps[i].ID, State: domain.StepNext}
			}
		}
		j.Phase, j.Error = domain.PhaseNeedsLogin, domain.Fail(domain.CodeVPSLoginGone, nil, nil).At(at)
	})
}
