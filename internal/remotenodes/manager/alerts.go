// SPDX-License-Identifier: AGPL-3.0-or-later

package manager

import (
	"context"
	"fmt"
	"time"

	"github.com/nasnet-community/nasnet-panel-linux/internal/remotenodes/model"
	"github.com/nasnet-community/nasnet-panel-linux/internal/remotenodes/panel"
	"github.com/nasnet-community/nasnet-panel-linux/internal/remotenodes/routerfacts"
)

// Alerts is where the owner is told what needs them. *panel.Client is one.
type Alerts interface {
	Raise(panel.Notice)
	Clear(key string)
}

const (
	alertsEvery = 15 * time.Second
	// alertAfter is how long something is wrong before the owner hears of it:
	// a node that restarts, or a link that drops for a moment, is not news.
	alertAfter = 2 * time.Minute

	keyDomestic = "domestic-link-down"
	keyVPN      = "vpn-down"
)

func keyUnreachable(id uint) string { return fmt.Sprintf("node-%d-unreachable", id) }
func keyTunnel(id uint) string      { return fmt.Sprintf("node-%d-tunnel-down", id) }
func keyCrashing(id uint) string    { return fmt.Sprintf("node-%d-xray-crashing", id) }

func nodeKeys(id uint) []string {
	return []string{keyUnreachable(id), keyTunnel(id), keyCrashing(id)}
}

// verdict is what a look found of one problem. Unknown leaves the alert as it
// is: a look that can't tell must not end one, nor start one.
type verdict int

const (
	unknown verdict = iota
	fine
	wrong
)

// alertBook is what the alerts' loop remembers between looks.
type alertBook struct {
	started time.Time
	since   map[string]time.Time // when each problem was first seen
	nodes   map[uint]bool        // the nodes looked at, to end the alerts of one that is removed
	crashed map[uint]bool        // the nodes whose crashes were told on this run
}

// watchAlerts keeps the owner's alerts in line with the links and the nodes.
func (m *Manager) watchAlerts(ctx context.Context) {
	if m.cfg.Alerts == nil {
		return
	}
	b := &alertBook{started: m.now(), since: map[string]time.Time{}, nodes: map[uint]bool{}, crashed: map[uint]bool{}}
	// a node may have been removed before an earlier run could end its alerts
	for id := uint(1); id < m.cfg.Store.Read().NextNodeID; id++ {
		b.nodes[id] = true
	}
	for sleep(ctx, alertsEvery) {
		m.lookForAlerts(b)
	}
}

// settle raises a notice once its problem has lasted for after, and clears it
// when all is fine. It says whether the notice was raised. A look that can't tell
// makes the time start over: the problem may have been gone in between.
func (m *Manager) settle(b *alertBook, v verdict, after time.Duration, n panel.Notice) bool {
	switch v {
	case unknown:
		delete(b.since, n.Key)
		return false
	case fine:
		delete(b.since, n.Key)
		m.cfg.Alerts.Clear(n.Key)
		return false
	}
	now := m.now()
	first, seen := b.since[n.Key]
	if !seen {
		first = now
		b.since[n.Key] = now
	}
	if now.Sub(first) < after {
		return false
	}
	m.cfg.Alerts.Raise(n)
	return true
}

func (m *Manager) lookForAlerts(b *alertBook) {
	st := m.cfg.Store.Read()
	inUse := st.Local.Enabled
	for _, n := range st.Nodes {
		inUse = inUse || n.State == model.NodeRegistered
	}
	domestic, vpn := m.linkVerdicts(inUse)
	linkTold := m.settle(b, domestic, alertAfter, panel.Notice{Key: keyDomestic, Severity: panel.Warning, Code: "domestic-link-down"})
	m.settle(b, vpn, alertAfter, panel.Notice{Key: keyVPN, Severity: panel.Warning, Code: "vpn-down"})

	there := map[uint]bool{}
	for _, n := range st.Nodes {
		if n.State != model.NodeRegistered {
			continue
		}
		there[n.ID], b.nodes[n.ID] = true, true
		if m.cfg.Jobs != nil {
			if _, busy := m.cfg.Jobs.Running(n.ID); busy {
				// what an update or an install restarts is not a failure
				for _, key := range nodeKeys(n.ID) {
					delete(b.since, key)
				}
				continue
			}
		}
		m.lookAtNode(b, n, domestic != wrong, linkTold)
	}
	for id := range b.nodes {
		if there[id] {
			continue
		}
		for _, key := range nodeKeys(id) {
			delete(b.since, key)
			m.cfg.Alerts.Clear(key)
		}
		delete(b.nodes, id)
		delete(b.crashed, id)
	}
}

// linkVerdicts is how the router's two links are doing. Without a fresh report
// from the router neither can be told, and they don't matter while nothing
// uses them.
func (m *Manager) linkVerdicts(inUse bool) (domestic, vpn verdict) {
	if !inUse {
		return fine, fine
	}
	m.mu.RLock()
	e := m.entry
	m.mu.RUnlock()
	if e.CheckedAt == nil || e.Stale {
		return unknown, unknown
	}
	of := func(state string) verdict {
		if state == routerfacts.LinkOnline {
			return fine
		}
		return wrong
	}
	return of(e.Domestic), of(e.VPN.State)
}

// lookAtNode settles a node's three alerts. The nodes are reached through the
// Domestic link, so while that is down (linked is false) none of them is
// blamed, and a node that is out of reach is not reported for its tunnel too. Once
// the link's own alert is raised (linkTold), it takes the place of theirs.
func (m *Manager) lookAtNode(b *alertBook, n model.Node, linked, linkTold bool) {
	reach, tunnel, crash := unknown, unknown, unknown
	m.mu.RLock()
	l := m.nodes[n.ID]
	if l != nil {
		switch {
		case l.unreachable:
			if linked {
				reach = wrong
			}
		case !l.seen.IsZero():
			reach = fine
		}
		if l.tunnel.set {
			switch cur := m.tunnelLocked(n.ID); {
			case cur.State != TunnelDown:
				tunnel = fine
			case linked && !l.unreachable:
				tunnel = wrong
			}
		}
		if l.agent != nil && !l.unreachable {
			switch {
			case l.agent.Xray.CrashLoop:
				crash = wrong
			case b.crashed[n.ID] || m.now().Sub(b.started) >= crashWindow:
				crash = fine // a hub that has just started can't tell yet
			}
		}
	}
	m.mu.RUnlock()
	if crash != unknown {
		b.crashed[n.ID] = crash == wrong
	}

	if linkTold {
		reach, tunnel = fine, fine
	}

	name := panel.Params{Name: n.Name}
	if m.settle(b, reach, alertAfter, panel.Notice{Key: keyUnreachable(n.ID), Severity: panel.Warning, Code: "node-unreachable", Params: name}) {
		tunnel = fine // the node's alert takes its place
	}
	m.settle(b, tunnel, alertAfter, panel.Notice{Key: keyTunnel(n.ID), Severity: panel.Warning, Code: "tunnel-down", Params: name})
	m.settle(b, crash, 0, panel.Notice{Key: keyCrashing(n.ID), Severity: panel.Warning, Code: "xray-crashing", Params: name})
}
