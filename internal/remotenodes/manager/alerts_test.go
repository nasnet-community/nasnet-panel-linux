// SPDX-License-Identifier: AGPL-3.0-or-later

package manager

import (
	"maps"
	"sync"
	"testing"
	"testing/synctest"
	"time"

	"github.com/nasnet-community/nasnet-panel-linux/internal/remotenodes/bridgespec"
	"github.com/nasnet-community/nasnet-panel-linux/internal/remotenodes/model"
	"github.com/nasnet-community/nasnet-panel-linux/internal/remotenodes/panel"
	"github.com/nasnet-community/nasnet-panel-linux/internal/remotenodes/routerfacts"
)

// fakePanel holds what the panel would: the problems raised and not cleared.
type fakePanel struct {
	mu      sync.Mutex
	open    map[string]panel.Notice
	cleared map[string]bool
}

func (p *fakePanel) Raise(n panel.Notice) {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.open[n.Key] = n
}

func (p *fakePanel) Clear(key string) {
	p.mu.Lock()
	defer p.mu.Unlock()
	delete(p.open, key)
	p.cleared[key] = true
}

func (p *fakePanel) want(t *testing.T, when string, keys ...string) {
	t.Helper()
	p.mu.Lock()
	defer p.mu.Unlock()
	want := map[string]bool{}
	for _, k := range keys {
		want[k] = true
	}
	got := map[string]bool{}
	for k := range p.open {
		got[k] = true
	}
	if !maps.Equal(got, want) {
		t.Fatalf("%s: open alerts %v, want %v", when, got, want)
	}
}

func (p *fakePanel) wasCleared(key string) bool {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.cleared[key]
}

// freshFacts is a router that keeps writing its report.
type freshFacts struct {
	now func() time.Time
	mu  sync.Mutex
	f   routerfacts.Facts
}

func (r *freshFacts) Read() (routerfacts.Facts, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	f := r.f
	f.Updated = r.now()
	return f, nil
}

func (r *freshFacts) set(change func(*routerfacts.Facts)) {
	r.mu.Lock()
	defer r.mu.Unlock()
	change(&r.f)
}

type alertRig struct {
	*bridgeRig
	panel  *fakePanel
	router *freshFacts
}

func newAlertRig(t *testing.T) *alertRig {
	t.Helper()
	a := &alertRig{panel: &fakePanel{open: map[string]panel.Notice{}, cleared: map[string]bool{}}, router: &freshFacts{f: healthy(epoch)}}
	a.bridgeRig = newBridgeRig(t, func(c *Config) {
		a.router.now = c.Now
		c.Alerts, c.Facts = a.panel, a.router
	})
	return a
}

// startWithTunnel runs the manager with one node whose tunnel is up.
func (a *alertRig) startWithTunnel(t *testing.T) (id uint, tag string) {
	t.Helper()
	n := addNode(t, a.cfg.Store)
	a.start()
	a.advance(5 * time.Second)
	tags := a.bridge.tags()
	if len(tags) != 1 {
		t.Fatalf("the bridge carries %v", tags)
	}
	a.bridge.tunnel(tags[0], up(0, 0, 0))
	a.advance(time.Minute)
	if s := a.m.tunnelNow(n.ID); s.State != TunnelUp {
		t.Fatalf("tunnel = %+v", s)
	}
	return n.ID, tags[0]
}

func TestAHealthyRouterRaisesNothingAndEndsWhatAnEarlierRunLeft(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		a := newAlertRig(t)
		id, _ := a.startWithTunnel(t)
		defer a.stop()
		a.panel.want(t, "healthy")
		for _, key := range []string{keyDomestic, keyVPN, keyUnreachable(id), keyTunnel(id)} {
			if !a.panel.wasCleared(key) {
				t.Errorf("%s was not cleared", key)
			}
		}
		// crashes from before the start can't be ruled out until the window has passed
		if a.panel.wasCleared(keyCrashing(id)) {
			t.Error("the crash alert was ended by a hub that can't tell yet")
		}
		a.advance(crashWindow)
		if !a.panel.wasCleared(keyCrashing(id)) {
			t.Error("the crash alert was not ended after the window")
		}
	})
}

func TestANodeOutOfReachIsOneAlertAndAShortGapIsNone(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		a := newAlertRig(t)
		id, tag := a.startWithTunnel(t)
		defer a.stop()
		ag := a.net.agent(id)

		ag.setDown(true)
		a.advance(time.Minute)
		ag.setDown(false)
		a.advance(time.Minute)
		a.panel.want(t, "after a short gap")

		ag.setDown(true)
		a.bridge.tunnel(tag, bridgespec.NodeStatus{})
		a.advance(4 * time.Minute)
		a.panel.want(t, "out of reach", keyUnreachable(id))

		ag.setDown(false)
		a.bridge.tunnel(tag, up(0, 0, 0))
		a.advance(time.Minute)
		a.panel.want(t, "back")
	})
}

func TestATunnelThatIsDownWhileTheNodeAnswers(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		a := newAlertRig(t)
		id, tag := a.startWithTunnel(t)
		defer a.stop()
		a.bridge.tunnel(tag, bridgespec.NodeStatus{})
		a.advance(time.Minute)
		a.panel.want(t, "down for a minute")
		a.advance(2 * time.Minute)
		a.panel.want(t, "down for three", keyTunnel(id))
		a.bridge.tunnel(tag, up(0, 0, 0))
		a.advance(30 * time.Second)
		a.panel.want(t, "up again")
	})
}

func TestALinkThatIsDownIsOneAlertAndNoNodeIsBlamed(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		a := newAlertRig(t)
		id, tag := a.startWithTunnel(t)
		defer a.stop()
		a.router.set(func(f *routerfacts.Facts) { f.Domestic = false })
		a.advance(31 * time.Second) // the report is read every thirty
		a.net.agent(id).setDown(true)
		a.bridge.tunnel(tag, bridgespec.NodeStatus{})
		a.advance(5 * time.Minute)
		a.panel.want(t, "no domestic link", keyDomestic)

		a.router.set(func(f *routerfacts.Facts) { f.Domestic, f.VPN = true, false })
		a.net.agent(id).setDown(false)
		a.advance(5 * time.Minute)
		a.panel.want(t, "no VPN", keyVPN)

		a.router.set(func(f *routerfacts.Facts) { f.VPN = true })
		a.advance(45 * time.Second)
		a.bridge.tunnel(tag, up(0, 0, 0))
		a.advance(5 * time.Minute)
		a.panel.want(t, "both back")
	})
}

func TestLinksDoNotMatterWhileNothingUsesThem(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		a := newAlertRig(t)
		a.router.set(func(f *routerfacts.Facts) { f.Domestic, f.VPN = false, false })
		a.start()
		defer a.stop()
		a.advance(10 * time.Minute)
		a.panel.want(t, "a plugin that was never set up")
	})
}

func TestAReportThatStoppedSaysNothingOfTheLinks(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		a := newAlertRig(t)
		a.startWithTunnel(t)
		defer a.stop()
		a.router.set(func(f *routerfacts.Facts) { f.VPN = false })
		a.advance(3 * time.Minute)
		a.panel.want(t, "no VPN", keyVPN)
		a.router.mu.Lock()
		a.router.now = func() time.Time { return epoch.Add(-time.Hour) }
		a.router.f.VPN = true
		a.router.mu.Unlock()
		a.advance(30 * time.Minute)
		a.panel.want(t, "a stale report", keyVPN)
	})
}

func TestACrashLoopIsAnAlertUntilXrayIsQuiet(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		a := newAlertRig(t)
		id, _ := a.startWithTunnel(t)
		defer a.stop()
		for pid := int64(101); pid <= 103; pid++ {
			a.net.agent(id).set(func(ag *fakeAgent) { ag.pid, ag.started = pid, ag.started+60 })
			a.advance(10 * time.Second)
		}
		a.advance(alertsEvery)
		a.panel.want(t, "crashing", keyCrashing(id))
		a.advance(crashWindow + time.Minute)
		a.panel.want(t, "quiet")
	})
}

func TestARemovedNodeTakesItsAlertsWithIt(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		a := newAlertRig(t)
		id, _ := a.startWithTunnel(t)
		defer a.stop()
		a.net.agent(id).setDown(true)
		a.advance(4 * time.Minute)
		if a.panel.open[keyUnreachable(id)].Code == "" {
			t.Fatal("not raised")
		}
		removeNode(t, a.cfg.Store, id)
		a.advance(30 * time.Second)
		a.panel.want(t, "removed")
	})
}

func TestANoticeOfANodeSaysItsCurrentName(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		a := newAlertRig(t)
		id, tag := a.startWithTunnel(t)
		defer a.stop()
		a.bridge.tunnel(tag, bridgespec.NodeStatus{})
		a.advance(3 * time.Minute)
		editNode(t, a.cfg.Store, id, func(n *model.Node) { n.Name = "Berlin" })
		a.advance(alertsEvery)
		want := panel.Notice{Key: keyTunnel(id), Severity: panel.Warning, Code: "tunnel-down", Params: panel.Params{Name: "Berlin"}}
		if got := a.panel.open[keyTunnel(id)]; got != want {
			t.Fatalf("notice %+v, want %+v", got, want)
		}
	})
}

func TestABiggerProblemTakesThePlaceOfTheSmallerOnes(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		a := newAlertRig(t)
		id, tag := a.startWithTunnel(t)
		defer a.stop()
		a.bridge.tunnel(tag, bridgespec.NodeStatus{})
		a.advance(3 * time.Minute)
		a.panel.want(t, "tunnel down", keyTunnel(id))
		a.net.agent(id).setDown(true)
		a.advance(4 * time.Minute)
		a.panel.want(t, "node out of reach", keyUnreachable(id))
		a.router.set(func(f *routerfacts.Facts) { f.Domestic = false })
		a.advance(4 * time.Minute)
		a.panel.want(t, "no domestic link", keyDomestic)
		a.router.set(func(f *routerfacts.Facts) { f.Domestic = true })
		a.advance(4 * time.Minute)
		a.panel.want(t, "link back, node still out of reach", keyUnreachable(id))
	})
}

func TestTheAlertsOfANodeRemovedBeforeAnEarlierRunEndedAreCleared(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		a := newAlertRig(t)
		gone := addNode(t, a.cfg.Store)
		removeNode(t, a.cfg.Store, gone.ID)
		a.start()
		defer a.stop()
		a.advance(alertsEvery)
		for _, key := range nodeKeys(gone.ID) {
			if !a.panel.wasCleared(key) {
				t.Errorf("%s was not cleared", key)
			}
		}
	})
}

func TestAProblemCountsFromAfterALookThatCouldNotTell(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		a := newAlertRig(t)
		a.start()
		defer a.stop()
		b := &alertBook{since: map[string]time.Time{}}
		n := panel.Notice{Key: "x"}
		look := func(v verdict, wait time.Duration) bool {
			told := a.m.settle(b, v, alertAfter, n)
			a.advance(wait)
			return told
		}
		look(wrong, time.Minute)
		look(unknown, 5*time.Minute)
		if look(wrong, alertAfter) {
			t.Fatal("the time before the gap was counted")
		}
		if !look(wrong, 0) {
			t.Fatal("not raised after its own two minutes")
		}
	})
}
