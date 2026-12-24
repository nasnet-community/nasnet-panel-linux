package usecase

import (
	"context"
	"errors"
	"slices"
	"strings"
	"time"

	"gorm.io/gorm"

	"github.com/nasnet-community/nasnet-panel-linux/internal/homevpn/domain"
	networkDomain "github.com/nasnet-community/nasnet-panel-linux/internal/network/domain"
	nodeUC "github.com/nasnet-community/nasnet-panel-linux/internal/node/usecase"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/logger"
)

// cleanLimit is for a VPS that never answers: Remove still has to finish here.
const cleanLimit = 90 * time.Second

func refused(level domain.Level, field, say string) *Refused {
	return &Refused{Verdicts: networkDomain.HomeVPNVerdicts([]domain.Finding{{Level: level, Field: field, Message: say}})}
}

// TurnOn switches the VPN server on or off. People stay saved.
func (s *Service) TurnOn(ctx context.Context, on bool) (domain.View, error) {
	work, end, err := s.change(ctx)
	if err != nil {
		return domain.View{}, err
	}
	defer end()
	if err := s.switchTo(work, on); err != nil {
		return domain.View{}, err
	}
	s.audit(work, auditTurn, map[string]any{"on": on})
	return s.View(work)
}

func (s *Service) switchTo(ctx context.Context, on bool) error {
	sv, err := s.there()
	if err != nil {
		return err
	}
	if !on {
		if err = s.turnOff(ctx, sv); err != nil {
			s.tryLater() // it may still be open
		}
		return err
	}
	line, err := s.p.Lines.HomeLine(ctx)
	if err != nil {
		return err
	}
	if line.InterfaceID == 0 {
		return refused(domain.LevelReject, domain.FieldServer, domain.SayNoLine)
	}
	if err = s.turnBackOn(ctx, sv); err != nil {
		if undo := s.turnOff(ctx, sv); undo != nil {
			warn(undo, "The VPN server is half on; trying again to turn it off")
			s.tryLater()
		}
		return s.whyNotStarted(ctx, sv, err)
	}
	s.reopenLater(s.reopen(ctx, sv))
	return nil
}

// turnOff can run twice, so a restart in the middle just does it again.
func (s *Service) turnOff(ctx context.Context, sv server) error {
	// First in the row: the config loses its rules together with the connection.
	if err := s.saveServer(ctx, func(v *server) { v.Off = true }); err != nil {
		return err
	}
	push := ctx
	if sv.VPS != nil {
		// The tunnel has to go first, so nothing is sent before both are gone.
		push = nodeUC.ContextWithSkipPush(ctx)
		if err := s.closeTunnel(ctx, sv); err != nil {
			return err
		}
	}
	in, err := s.inboundOf(ctx, sv)
	if err != nil {
		return err
	}
	if in != nil && !in.IsDisabled {
		if _, err := s.d.Nodes.ToggleInboundDisabled(push, in.ID); err != nil {
			return err
		}
	}
	if sv.VPS != nil {
		return s.tellBothOff(ctx, sv)
	}
	s.closeOnModem(ctx)
	return nil
}

// tellBothOff sends both ends their config. One closed end is enough: with this router's
// gone, a VPS that is silent leads nowhere.
func (s *Service) tellBothOff(ctx context.Context, sv server) error {
	far := s.d.Xray.PushConfigViaAgent(ctx, sv.NodeID)
	warn(far, "The VPS doesn't know yet that the VPN server is off")
	near := s.d.Xray.PushConfigViaAgent(ctx, s.d.Nodes.LocalNodeID())
	if far != nil {
		return near
	}
	warn(near, "This router still tries to reach the VPS")
	return nil
}

func (s *Service) turnBackOn(ctx context.Context, sv server) error {
	if err := s.saveServer(ctx, func(v *server) { v.Off = false }); err != nil {
		return err
	}
	sv.Off = false
	s.mu.Lock()
	s.since = s.d.Now()
	s.mu.Unlock()
	in, err := s.inboundOf(ctx, sv)
	if err != nil {
		return err
	}
	if in == nil {
		return errors.New("the connection is gone")
	}
	return s.bringBack(ctx, in, sv, s.noteServer(ctx))
}

// closeTunnel deletes it and forgets its tags. The caller sends the configs.
func (s *Service) closeTunnel(ctx context.Context, sv server) error {
	t, err := s.tunnelOf(ctx, sv)
	if err != nil {
		return err
	}
	if t != nil {
		if err := s.d.Nodes.DeleteReverseTunnel(nodeUC.ContextWithSkipPush(ctx), t.ID); err != nil {
			return err
		}
	}
	return s.save(ctx, func(v *saved) {
		for _, x := range v.all() {
			if x.same(sv) {
				x.TunnelID, x.PortalTag, x.BridgeTag = 0, "", ""
			}
		}
	})
}

// closeOnModem doesn't fail the rest: a modem that is gone can't close anything.
func (s *Service) closeOnModem(ctx context.Context) {
	if err := s.p.Modem.CloseModemPort(ctx); err != nil {
		logger.GetLogger().WithError(err).Warn("[HomeVPN] The modem may still have the port open")
	}
}

// SetHost changes what the links carry: an own name, or the address when empty.
// Old codes keep working while both lead here. The same name again only looks
// where it leads now.
func (s *Service) SetHost(ctx context.Context, host string) (domain.View, []networkDomain.Verdict, error) {
	host = strings.ToLower(host)
	if host != "" && !domain.IsDomain(host) {
		return domain.View{}, nil, refused(domain.LevelReject, domain.FieldHost, domain.SayNotADomain)
	}
	work, end, err := s.change(ctx)
	if err != nil {
		return domain.View{}, nil, err
	}
	defer end()
	sv, err := s.there()
	if err != nil {
		return domain.View{}, nil, err
	}
	if err := s.reshape(work, sv, func(v *server) { v.Domain = host }); err != nil {
		return domain.View{}, nil, err
	}
	was := sv.Domain
	if was != host {
		s.audit(work, auditHost, map[string]any{"host": host})
	}
	var verdicts []networkDomain.Verdict
	sv.Domain = host
	leads := host == "" || s.leadsHere(work, sv)
	if !leads {
		verdicts = refused(domain.LevelWarn, domain.FieldHost, domain.SayElsewhere).Verdicts
	}
	if err := s.hostSettled(work, sv, was, leads); err != nil {
		return domain.View{}, nil, err
	}
	view, err := s.View(work)
	return view, verdicts, err
}

// hostSettled ends the notice about a new address once the links are right again.
// Codes with a name that still leads to the old one don't work any more.
func (s *Service) hostSettled(ctx context.Context, sv server, was string, leads bool) error {
	everybody, err := s.peopleOn(ctx, sv)
	if err != nil {
		return err
	}
	return s.save(ctx, func(v *saved) {
		if v.Server == nil {
			return
		}
		if j := v.Job; j != nil && j.Again && j.Phase != domain.PhaseDone {
			j.Request.Host = sv.Domain // or the next try would put the old one back
		}
		if v.Server.Changed == nil {
			return
		}
		if was != "" && was != sv.Domain {
			v.NewCodes = with(v.NewCodes, everybody...)
		}
		if leads && (sv.Domain != "" || len(v.NewCodes) == 0) {
			v.Server.Changed = nil
		}
	})
}

// leadsHere is whether the own name points where people come in.
func (s *Service) leadsHere(ctx context.Context, sv server) bool {
	want, ok := addrOf(sv.Home)
	if sv.VPS != nil {
		want, ok = sv.VPS.Address, true
	}
	if !ok {
		return false
	}
	got, err := s.p.Resolve(ctx, sv.Domain)
	return err == nil && got.Unmap() == want.Unmap()
}

// reshape changes the server and its connection together, or neither.
func (s *Service) reshape(ctx context.Context, sv server, change func(*server)) error {
	next := sv
	change(&next)
	in, err := s.inboundOf(ctx, sv)
	if err != nil {
		return err
	}
	if in == nil {
		return errors.New("the connection is gone")
	}
	// The row first: the config is built from it.
	if err := s.saveServer(ctx, change); err != nil {
		return err
	}
	if !fit(in, next) {
		return nil
	}
	if err := s.d.Nodes.UpdateInbound(ctx, in); err != nil {
		back := s.saveServer(ctx, func(v *server) { *v = sv })
		if back == nil {
			back = s.d.Xray.PushConfigViaAgent(ctx, sv.NodeID)
		}
		if back != nil {
			logger.GetLogger().WithError(back).Warn("[HomeVPN] Can't put the VPN server back as it was")
		}
		return err
	}
	if sv.VPS != nil && !sv.Off {
		// This router's own connection dials the same way as a phone.
		return s.d.Xray.PushConfigViaAgent(ctx, s.d.Nodes.LocalNodeID())
	}
	return nil
}

// Remove takes the VPN server away with the people made here.
func (s *Service) Remove(ctx context.Context, onVPS domain.OnVPS) (domain.Removed, error) {
	work, end, err := s.change(ctx)
	if err != nil {
		return domain.Removed{}, err
	}
	defer end()
	v := s.now()
	if v.Server == nil && v.Job == nil && len(v.Down) == 0 {
		return domain.Removed{}, domain.ErrNotSetUp
	}
	all := v.Down
	for _, sv := range []*server{v.jobServer(), v.Server} {
		if sv != nil && !slices.ContainsFunc(all, sv.same) {
			all = append(all, *sv)
		}
	}
	out := domain.Removed{}
	for _, sv := range all {
		after, command, err := s.takeDown(work, sv, onVPS)
		if err != nil {
			return out, err
		}
		if after != "" && (out.VPS == "" || command != "") {
			out = domain.Removed{VPS: after, Command: command}
		}
	}
	if err := s.save(work, func(v *saved) { *v = saved{Held: v.Held, Left: v.Left} }); err != nil {
		return out, err
	}
	s.forgetLogin()
	s.pushWithoutIt(work)
	s.audit(work, auditRemove, map[string]any{"vps": out.VPS})
	return out, nil
}

// LeaveRun forgets a set-up that didn't get through. The server that is there
// goes on, and what the job built is taken away like any other.
func (s *Service) LeaveRun(ctx context.Context) error {
	work, end, err := s.change(ctx)
	if err != nil {
		return err
	}
	defer end()
	j := s.now().Job
	if j == nil || j.Phase == domain.PhaseDone {
		return nil
	}
	err = s.save(work, func(v *saved) {
		if sv := v.jobServer(); sv != nil && sv.there() {
			v.Down = append(v.Down, *sv)
		}
		v.Job = nil
	})
	if err != nil {
		return err
	}
	s.forgetLogin()
	s.tryLater() // the way back may have stopped halfway
	s.audit(work, auditLeave, map[string]any{"way": j.Request.Way})
	s.mu.Lock()
	base := s.base
	s.mu.Unlock()
	if base != nil {
		go s.sweep(base)
	}
	return nil
}

// jobServer is what an unfinished job built.
func (v saved) jobServer() *server {
	if v.Job == nil || v.Job.Phase == domain.PhaseDone || v.Job.Again {
		return nil
	}
	return &v.Job.New
}

// takeDown removes one server with everybody still on it. It can run twice. A
// silent VPS doesn't keep it here: then command is what cleans it later.
func (s *Service) takeDown(ctx context.Context, sv server, onVPS domain.OnVPS) (after domain.VPSAfter, command string, err error) {
	members, err := s.members(ctx, sv)
	if err != nil {
		return "", "", err
	}
	for _, m := range members {
		if err := s.removeMember(ctx, m); err != nil {
			return "", "", err
		}
	}
	if sv.Way == domain.WayPublicIP {
		err := s.deleteInbound(ctx, sv)
		if err == nil && sv.Modem != nil {
			s.closeOnModem(ctx)
		}
		return "", "", err
	}
	if sv.NodeID == 0 {
		return domain.VPSCleaned, "", nil // nothing ever got there
	}
	was := sv.VPS.VPSInstalled
	was.NodeID = sv.NodeID
	if after, err = s.partWith(ctx, was, onVPS); err != nil {
		return "", "", err
	}
	if after != domain.VPSCleaned {
		command = s.p.VPS.CleanCommand(was)
	}
	if err := s.closeTunnel(ctx, sv); err != nil {
		return after, command, err
	}
	if after == domain.VPSLeft {
		// It stays, but nobody comes in through it any more.
		if err := s.deleteInbound(ctx, sv); err != nil {
			return after, command, err
		}
	}
	return after, command, s.deleteNode(ctx, sv.NodeID)
}

func (s *Service) deleteInbound(ctx context.Context, sv server) error {
	in, err := s.inboundOf(ctx, sv)
	if err != nil || in == nil {
		return err
	}
	return s.d.Nodes.DeleteInbound(ctx, in.ID)
}

// deleteNode takes the row of the VPS away. The VPS itself was seen to already.
func (s *Service) deleteNode(ctx context.Context, id uint) error {
	if _, err := s.d.Nodes.GetNode(ctx, id); errors.Is(err, gorm.ErrRecordNotFound) {
		return nil
	}
	return s.d.Nodes.DeleteNode(nodeUC.LeaveAgent(ctx), id, true)
}

// undo takes back what the job made. A VPS keeps our part once it is on it, so
// the next try is quick. Each part is crossed off in the row when it is gone.
func (s *Service) undo(ctx context.Context) error {
	if err := s.undoPerson(ctx); err != nil {
		return err
	}
	v := s.now()
	j := v.Job
	if v.Server != nil && !j.Again {
		if err := s.moveBack(ctx, *v.Server, j.New); err != nil {
			return err
		}
	}
	switch {
	case j.Again:
		return s.restore(ctx, *v.Server)
	case j.New.Way == domain.WayPublicIP:
		if err := s.deleteInbound(ctx, j.New); err != nil {
			return err
		}
		if j.New.Modem != nil || j.did(domain.StepModem) || j.Broke.Step == domain.StepModem {
			s.closeOnModem(ctx)
		}
		if err := s.saveJob(ctx, func(j *job) { j.New.Tag, j.New.InboundID, j.New.Modem = "", 0, nil }); err != nil {
			return err
		}
		s.pushWithoutIt(ctx)
		return nil
	case !j.New.VPS.Ready && j.New.NodeID != 0 && !j.New.VPS.Begun:
		// Nothing of ours is there. A VPS that may have a part of it keeps its row.
		if err := s.deleteNode(ctx, j.New.NodeID); err != nil {
			return err
		}
		return s.saveJob(ctx, func(j *job) { j.New.NodeID = 0 })
	}
	return nil
}

func (s *Service) undoPerson(ctx context.Context) error {
	j := s.now().Job
	id, mine := j.Person.ID, j.Person.Mine
	if id == 0 && j.Person.After > 0 {
		members, err := s.members(ctx, j.New)
		if err != nil {
			return err
		}
		for _, m := range members {
			if m.sub.ID > j.Person.After && m.sub.Label == j.Person.Name {
				id, mine = m.sub.ID, true
			}
		}
		if err := s.dropHalfMade(ctx, *j.Person); err != nil {
			return err
		}
	}
	if id != 0 && mine {
		if _, err := s.d.Subs.GetByID(ctx, id); err == nil {
			if err := s.d.Switches.DeleteSubscription(ctx, id); err != nil {
				return err
			}
		} else if !errors.Is(err, gorm.ErrRecordNotFound) {
			return err
		}
	}
	return s.save(ctx, func(v *saved) {
		if id != 0 && mine {
			v.Made, v.NewCodes = without(v.Made, id), without(v.NewCodes, id)
		}
		v.Job.Person = &newPerson{Name: v.Job.Person.Name}
	})
}

// moveBack gives people their old way again, so they aren't cut off by a try
// that failed.
func (s *Service) moveBack(ctx context.Context, old, next server) error {
	in, err := s.inboundOf(ctx, old)
	if err != nil {
		return err
	}
	if in != nil && in.IsDisabled && !old.Off {
		if _, err := s.d.Nodes.ToggleInboundDisabled(ctx, in.ID); err != nil {
			return err
		}
	}
	moved, err := s.members(ctx, next)
	if err != nil {
		return err
	}
	if len(moved) > 0 {
		if err := s.move(ctx, next, old); err != nil {
			return err
		}
	}
	return s.saveJob(ctx, func(j *job) { j.Moved = false })
}

// restore puts the server that was there back as it was.
func (s *Service) restore(ctx context.Context, sv server) error {
	if err := s.saveJob(ctx, func(j *job) { j.New = sv }); err != nil {
		return err
	}
	if sv.Off {
		return s.turnOff(ctx, sv)
	}
	in, err := s.inboundOf(ctx, sv)
	if err != nil {
		return err
	}
	if in == nil {
		return errors.New("the connection is gone")
	}
	s.reopenLater(s.reopen(ctx, sv))
	return s.bringBack(ctx, in, sv, s.noteServer(ctx))
}

// sweep takes away what a change of the way left.
func (s *Service) sweep(ctx context.Context) {
	for len(s.now().Down) > 0 {
		end, err := s.claimLater(ctx)
		if err != nil {
			return
		}
		err = guard(func() error { return s.sweepOne(ctx) })
		end()
		if err != nil {
			logger.GetLogger().WithError(err).Warn("[HomeVPN] The old way in is still there; trying again later")
			return
		}
	}
}

func (s *Service) sweepOne(ctx context.Context) error {
	down := s.now().Down
	if len(down) == 0 {
		return nil
	}
	sv := down[0]
	if now := s.now().Server; now != nil {
		if err := s.gather(ctx, *now); err != nil {
			return err
		}
	}
	after, _, err := s.takeDown(ctx, sv, domain.VPSClean)
	if err != nil {
		return err
	}
	s.auditBy(ctx, by{}, auditRemove, map[string]any{"way": sv.Way, "vps": after})
	err = s.save(ctx, func(v *saved) {
		v.Down = slices.DeleteFunc(v.Down, sv.same)
		v.Cleaned = without(v.Cleaned, sv.NodeID)
	})
	if err == nil && sv.Way == domain.WayVPS {
		s.pushWithoutIt(ctx)
	}
	return err
}

// pushWithoutIt sends this router's config once more: until the row forgets a
// server, every config still has its part.
func (s *Service) pushWithoutIt(ctx context.Context) {
	warn(s.d.Xray.PushConfigViaAgent(ctx, s.d.Nodes.LocalNodeID()), "This router's config still has a part of the old VPN server")
}
