// SPDX-License-Identifier: AGPL-3.0-or-later

package manager

import (
	"context"
	"errors"
	"math/rand/v2"
	"slices"
	"sync"
	"time"

	"github.com/nasnet-community/nasnet-panel-linux/internal/remotenodes/agentops"
	"github.com/nasnet-community/nasnet-panel-linux/internal/remotenodes/api"
	"github.com/nasnet-community/nasnet-panel-linux/internal/remotenodes/jobs"
	"github.com/nasnet-community/nasnet-panel-linux/internal/remotenodes/model"
)

// A node's Reality target is the hub's to look after when the plugin chose
// it. Once a day the node checks it; after two failed checks in a row the node
// finds a new one. A node on one of the foreign sites older releases chose
// gets a new one found as soon as its agent can look nearby. A target a person
// typed is theirs and is left alone.
//
// Clients carry the old name in their links, and there is no subscription URL
// to hand them a new one. So a switch the hub makes on its own looks for a
// target that also answers the old name, and the entry keeps accepting that
// name (Node.RealityKeptNames): links already handed out keep working. When no
// site does, a switch from a dead target takes one that changes the links
// anyway: REALITY dials its target on every connection, so the old links died
// with it, and the node's events say every link changed. A switch from an old
// foreign default, which still works, waits for one that keeps them.
const (
	targetCheckFirst = 3 * time.Minute  // after the manager starts, so that the nodes are reached first
	targetTick       = 30 * time.Minute // how often the nodes are looked at
	targetCheckEvery = 24 * time.Hour   // a found target is checked once a day
	targetJitter     = 2 * time.Hour    // spread over this, so that nodes don't all check at once
	targetRecheck    = 30 * time.Minute // a failed check is tried again this soon
	targetFailures   = 2                // failed checks in a row before a new target is found
	targetRetry      = 24 * time.Hour   // a search the hub started is not started again sooner
	// targetUnkeptRetry is how long the hub waits after its switch from an old
	// foreign default found sites but none that keeps the old links: the
	// answer rarely changes overnight
	targetUnkeptRetry = 7 * 24 * time.Hour
)

// retargetWhy is who started a search, which decides what it may take.
type retargetWhy int

const (
	// retargetAsked is a person's: when no target keeps the old links
	// working, one that changes them will do, since they asked.
	retargetAsked retargetWhy = iota
	// retargetLegacy is the hub's, for a node on an old foreign default. It
	// waits for an agent that can look nearby, and keeps the links.
	retargetLegacy
	// retargetFailing is the hub's, for a target that stopped working. It
	// keeps the links when a target that does so can be found, and otherwise
	// takes one that changes them, since they stopped working with the target.
	retargetFailing
)

// targetBook is what the hub remembers of each node's target between looks.
// It is not kept: after a restart the day starts again.
type targetBook struct {
	mu    sync.Mutex
	notes map[uint]*targetNote
}

type targetNote struct {
	checkedAt time.Time // when the last check ran
	ok        bool      // what it said
	failures  int       // failed checks in a row
	next      time.Time // when the next one is due
	tried     time.Time // when the hub last started a search of its own
	// noScan is the agent version found unable to scan, so that it isn't
	// asked again until the node runs another
	noScan string
	// unkeptAt is when the hub's own search last found sites, none of which
	// keeps the old links; the page says so until a switch is made
	unkeptAt time.Time
}

func (b *targetBook) note(id uint) targetNote {
	b.mu.Lock()
	defer b.mu.Unlock()
	if n := b.notes[id]; n != nil {
		return *n
	}
	return targetNote{}
}

func (b *targetBook) update(id uint, fn func(n *targetNote)) {
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.notes == nil {
		b.notes = map[uint]*targetNote{}
	}
	n := b.notes[id]
	if n == nil {
		n = &targetNote{}
		b.notes[id] = n
	}
	fn(n)
}

// checked takes in the result of a check, and says how many have failed in a
// row.
func (b *targetBook) checked(id uint, now time.Time, ok bool) int {
	var failures int
	b.update(id, func(n *targetNote) {
		n.checkedAt, n.ok = now, ok
		if ok {
			n.failures = 0
			n.next = now.Add(targetCheckEvery + rand.N(targetJitter))
		} else {
			n.failures++
			n.next = now.Add(targetRecheck)
		}
		failures = n.failures
	})
	return failures
}

// fresh is a node whose target was just chosen: it works, as the search found.
func (b *targetBook) fresh(id uint, now time.Time) {
	b.update(id, func(n *targetNote) {
		n.checkedAt, n.ok, n.failures, n.unkeptAt = now, true, 0, time.Time{}
		n.next = now.Add(targetCheckEvery + rand.N(targetJitter))
	})
}

// unkept is whether the hub's last search for a node found no site that keeps
// its old links.
func (b *targetBook) unkept(id uint) bool { return !b.note(id).unkeptAt.IsZero() }

func (b *targetBook) forget(id uint) {
	b.mu.Lock()
	defer b.mu.Unlock()
	delete(b.notes, id)
}

// view is the last check, for the page; nil before the first.
func (b *targetBook) view(id uint) *api.TargetCheck {
	n := b.note(id)
	if n.checkedAt.IsZero() {
		return nil
	}
	return &api.TargetCheck{OK: n.ok, CheckedAt: n.checkedAt.UTC()}
}

// FindNodeTarget has a node find itself a new Reality target, as a job, which
// gives the id: the button a person presses. It keeps the links handed out
// working when a target that does so can be found, and otherwise takes one
// that changes them.
func (m *Manager) FindNodeTarget(_ context.Context, id uint) (string, error) {
	n, err := m.settled(id)
	if err != nil {
		return "", err
	}
	ops, err := m.operate()
	if err != nil {
		return "", err
	}
	if _, err := m.link(n); err != nil {
		return "", err
	}
	return m.startRetarget(n, ops, retargetAsked)
}

func (m *Manager) startRetarget(n model.Node, ops Ops, why retargetWhy) (string, error) {
	return m.startJob(jobs.Spec{
		Kind: jobs.KindFindTarget, NodeID: n.ID, Target: n.Name,
		Steps:   []string{agentops.StepChooseTarget, agentops.StepApplyConfig, StepSaveNode},
		Secrets: []string{n.RealityPrivateKey},
	}, func(ctx context.Context, r *jobs.Run) error { return m.runRetarget(ctx, r, ops, n.ID, why) })
}

func (m *Manager) runRetarget(ctx context.Context, r *jobs.Run, ops Ops, id uint, why retargetWhy) error {
	n, err := m.nodeFor(id)
	if err != nil {
		return err
	}
	c, err := m.link(n)
	if err != nil {
		return err
	}
	r.Begin(agentops.StepChooseTarget)
	old := serverName(n)
	in := agentops.FindInput{
		Node: n, Avoid: otherNames(m.cfg.Store.Read(), id), Keep: old, RequireScan: why == retargetLegacy,
		Progress: func(d string) { r.Detail(agentops.StepChooseTarget, d) },
	}
	found, err := ops.FindTarget(ctx, c, in)
	kept := err == nil
	// a person who asked, or a dead target whose links died with it, takes
	// one that changes the links when none keeps them
	if errors.Is(err, agentops.ErrUnkept) && (why == retargetAsked || why == retargetFailing) {
		in.Keep = ""
		found, err = ops.FindTarget(ctx, c, in)
	}
	if err != nil {
		if errors.Is(err, agentops.ErrUnkept) {
			m.targets.update(id, func(t *targetNote) { t.unkeptAt = m.now() })
		}
		r.Fail(agentops.StepChooseTarget, err)
		return err
	}
	r.Detail(agentops.StepChooseTarget, found.Detail())
	r.Done(agentops.StepChooseTarget)

	sni := found.SNI
	if sni == "" {
		sni = hostOf(found.Target)
	}
	p, err := m.beginPush(ctx, id)
	if err != nil {
		return err
	}
	defer p.unlock()
	names := keptNames(p.node.RealityKeptNames, old, sni, kept)
	next := p.old
	next.RealityDest, next.ServerNames = found.Target, append([]string{sni}, names...)
	r.Begin(agentops.StepApplyConfig)
	if err := m.pushOrUndo(ctx, ops, p.link, p.old, next); err != nil {
		r.Fail(agentops.StepApplyConfig, err)
		return err
	}
	r.Done(agentops.StepApplyConfig)

	r.Begin(StepSaveNode)
	err = m.cfg.Store.Update(func(s *model.State) error {
		n := s.FindNode(id)
		if n == nil {
			return errNodeGone
		}
		n.RealityTarget, n.RealitySNI, n.RealitySource, n.RealityKeptNames = found.Target, sni, found.Source, names
		return nil
	})
	if err != nil {
		err = m.restore(ctx, ops, p.link, p.old, err)
		r.Fail(StepSaveNode, err)
		return err
	}
	m.targets.fresh(id, m.now())
	// the bridge dials the new name
	m.Sync()
	m.Event(id, EventTargetChanged, found.Name)
	if !kept && sni != old {
		m.Event(id, EventLinksChanged, sni)
	}
	r.Done(StepSaveNode)
	m.log.Info("a node has a new Reality target", "node", id, "target", found.Target, "sni", sni, "source", found.Source, "kept", names, "why", int(why))
	return nil
}

// keptNames is the names the entry keeps accepting after a switch from old to
// sni: the ones it kept, and old, when the new target answers it. A switch
// that changes the links keeps none, since the new target was asked about
// none of them. The oldest go first when there are too many.
func keptNames(prev []string, old, sni string, kept bool) []string {
	if !kept {
		return nil
	}
	var out []string
	for _, n := range prev {
		if n != sni && n != old {
			out = append(out, n)
		}
	}
	if old != sni {
		out = append(out, old)
	}
	if len(out) > model.MaxKeptNames {
		out = out[len(out)-model.MaxKeptNames:]
	}
	return out
}

// otherNames is the server names the hub's other nodes use.
func otherNames(st model.State, id uint) []string {
	var out []string
	for _, n := range st.Nodes {
		if n.ID != id && n.State == model.NodeRegistered {
			out = append(out, serverName(n))
		}
	}
	return out
}

// ForgetOldNames stops a node's entry accepting the names it kept for links
// handed out before its target changed, as a job, which gives the id. Those
// links stop working.
func (m *Manager) ForgetOldNames(_ context.Context, id uint) (string, error) {
	n, err := m.settled(id)
	if err != nil {
		return "", err
	}
	if len(n.RealityKeptNames) == 0 {
		return "", invalidf("this node accepts no old server names")
	}
	ops, err := m.operate()
	if err != nil {
		return "", err
	}
	if _, err := m.link(n); err != nil {
		return "", err
	}
	return m.startJob(jobs.Spec{
		Kind: jobs.KindChangeSettings, NodeID: id, Target: n.Name,
		Steps: []string{agentops.StepApplyConfig, StepSaveNode}, Secrets: []string{n.RealityPrivateKey},
	}, func(ctx context.Context, r *jobs.Run) error { return m.runForget(ctx, r, ops, id) })
}

func (m *Manager) runForget(ctx context.Context, r *jobs.Run, ops Ops, id uint) error {
	p, err := m.beginPush(ctx, id)
	if err != nil {
		return err
	}
	defer p.unlock()
	next := p.old
	next.ServerNames = []string{serverName(p.node)}
	r.Begin(agentops.StepApplyConfig)
	if err := m.pushOrUndo(ctx, ops, p.link, p.old, next); err != nil {
		r.Fail(agentops.StepApplyConfig, err)
		return err
	}
	r.Done(agentops.StepApplyConfig)

	r.Begin(StepSaveNode)
	err = m.cfg.Store.Update(func(s *model.State) error {
		n := s.FindNode(id)
		if n == nil {
			return errNodeGone
		}
		n.RealityKeptNames = nil
		return nil
	})
	if err != nil {
		err = m.restore(ctx, ops, p.link, p.old, err)
		r.Fail(StepSaveNode, err)
		return err
	}
	r.Done(StepSaveNode)
	m.log.Info("a node stopped accepting its old server names", "node", id, "names", p.node.RealityKeptNames)
	return nil
}

// watchTargets looks after the targets the plugin chose, as the comment at the
// top of this file says: the nodes', and the router's own entry's.
func (m *Manager) watchTargets(ctx context.Context) {
	for wait := targetCheckFirst; sleep(ctx, wait); wait = targetTick {
		if m.cfg.NewOps != nil && m.cfg.Jobs != nil {
			m.checkTargets(ctx)
		}
		m.checkLocalTarget(ctx)
	}
}

// checkLocalTarget replaces the router's own entry's target when it is one of
// the old foreign defaults. The hub can't scan from the router yet, so it
// takes a popular Iranian site, and only one that also answers the old name:
// the links handed out keep working, and the entry keeps accepting that name.
// One try a day.
func (m *Manager) checkLocalTarget(ctx context.Context) {
	l := m.cfg.Store.Read().Local
	if !l.Enabled || !l.HasKeys() || l.RealitySource != model.TargetLegacy || m.cfg.LocalProbe == nil {
		return
	}
	now := m.now()
	m.mu.Lock()
	wait := m.local.choosing || (!m.local.legacyTried.IsZero() && now.Sub(m.local.legacyTried) < targetRetry) ||
		(!m.local.unkeptAt.IsZero() && now.Sub(m.local.unkeptAt) < targetUnkeptRetry)
	if !wait {
		m.local.legacyTried = now
	}
	m.mu.Unlock()
	if wait {
		return
	}
	old := localServerName(l)
	cctx, cancel := context.WithTimeout(ctx, localTargetWait)
	found, err := agentops.FindTargetHere(cctx, m.cfg.LocalProbe, agentops.FindInput{Keep: old, Avoid: otherNames(m.cfg.Store.Read(), 0)})
	cancel()
	if err != nil {
		if errors.Is(err, agentops.ErrUnkept) {
			m.mu.Lock()
			m.local.unkeptAt = now
			m.mu.Unlock()
		}
		m.log.Info("the entry keeps its old foreign Reality target for now", "target", l.RealityTarget, "err", err)
		return
	}
	saved := false
	err = m.cfg.Store.Update(func(s *model.State) error {
		cur := s.Local
		if !cur.Enabled || cur.RealityTarget != l.RealityTarget || cur.RealitySource != model.TargetLegacy {
			return nil // changed while this looked
		}
		s.Local.RealityTarget, s.Local.RealitySNI, s.Local.RealitySource = found.Target, "", found.Source
		s.Local.RealityKeptNames = keptNames(cur.RealityKeptNames, old, found.Name, true)
		saved = true
		return nil
	})
	if err != nil || !saved {
		if err != nil {
			m.log.Error("the entry's new Reality target could not be saved", "err", err)
		}
		return
	}
	m.mu.Lock()
	m.local.unkeptAt = time.Time{}
	m.localEventLocked(EventTargetChanged, found.Name)
	m.mu.Unlock()
	m.log.Info("the entry has a new Reality target", "target", found.Target, "kept", old)
	m.kickBridge()
}

// ForgetLocalOldNames stops the router's own entry accepting the names it
// kept for links handed out before its target changed. Those links stop
// working.
func (m *Manager) ForgetLocalOldNames(_ context.Context) (api.Local, error) {
	if len(m.cfg.Store.Read().Local.RealityKeptNames) == 0 {
		return api.Local{}, invalidf("the entry accepts no old server names")
	}
	if err := m.cfg.Store.Update(func(s *model.State) error {
		s.Local.RealityKeptNames = nil
		return nil
	}); err != nil {
		return api.Local{}, err
	}
	m.log.Info("the entry stopped accepting its old server names")
	m.kickBridge()
	return m.localView(), nil
}

// checkTargets is one look at every node. A node with a job running, or one
// that can't be reached, waits for the next look.
func (m *Manager) checkTargets(ctx context.Context) {
	st := m.cfg.Store.Read()
	now := m.now()
	for _, n := range st.Nodes {
		if n.State != model.NodeRegistered || !model.TargetFound(n.RealitySource) {
			continue
		}
		if _, running := m.cfg.Jobs.Running(n.ID); running {
			continue
		}
		c, ok := m.Client(n.ID)
		if !ok {
			continue
		}
		ops, err := m.Ops()
		if err != nil {
			return
		}
		note := m.targets.note(n.ID)
		if n.RealitySource == model.TargetLegacy {
			// the switch waits for an agent that can look nearby: asked first,
			// so that an old one doesn't put a failed job in the tray each day
			if note.noScan != "" && note.noScan == n.AgentVersion {
				continue
			}
			can, err := ops.CanScan(ctx, c)
			if err != nil {
				continue
			}
			if !can {
				m.targets.update(n.ID, func(t *targetNote) { t.noScan = n.AgentVersion })
				continue
			}
			m.retargetSoon(n, ops, note, now, retargetLegacy)
			continue
		}
		if now.Before(note.next) {
			continue
		}
		chk, err := ops.CheckTargetAs(ctx, c, n.RealityTarget, n.RealitySNI)
		if err != nil {
			// the check didn't run, which says nothing of the target
			m.targets.update(n.ID, func(t *targetNote) { t.next = now.Add(targetRecheck) })
			m.log.Info("a node's Reality target could not be checked", "node", n.ID, "err", err)
			continue
		}
		if failures := m.targets.checked(n.ID, now, chk.OK); !chk.OK {
			m.log.Warn("a node's Reality target failed its check", "node", n.ID, "target", n.RealityTarget, "failures", failures, "why", chk.Error)
			if failures >= targetFailures {
				m.retargetSoon(n, ops, note, now, retargetFailing)
			}
		}
	}
}

// retargetSoon starts a search of the hub's own, unless one was started in
// the last day.
func (m *Manager) retargetSoon(n model.Node, ops Ops, note targetNote, now time.Time, why retargetWhy) {
	if !note.tried.IsZero() && now.Sub(note.tried) < targetRetry {
		return
	}
	if !note.unkeptAt.IsZero() && now.Sub(note.unkeptAt) < targetUnkeptRetry {
		return
	}
	m.targets.update(n.ID, func(t *targetNote) { t.tried = now })
	id, err := m.startRetarget(n, ops, why)
	if err != nil {
		m.log.Warn("a node's Reality target search could not start", "node", n.ID, "err", err)
		return
	}
	m.log.Info("finding a node a new Reality target", "node", n.ID, "target", n.RealityTarget, "job", id, "why", int(why))
}

// serverNames is the names a node's entry accepts: its own, then the ones it
// keeps for old links.
func serverNames(n model.Node) []string {
	return append([]string{serverName(n)}, slices.DeleteFunc(slices.Clone(n.RealityKeptNames), func(s string) bool { return s == serverName(n) })...)
}
