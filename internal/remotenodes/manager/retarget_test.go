// SPDX-License-Identifier: AGPL-3.0-or-later

package manager

import (
	"context"
	"errors"
	"slices"
	"testing"
	"testing/synctest"
	"time"

	"github.com/nasnet-community/nasnet-panel-linux/internal/remotenodes/agentops"
	"github.com/nasnet-community/nasnet-panel-linux/internal/remotenodes/api"
	"github.com/nasnet-community/nasnet-panel-linux/internal/remotenodes/jobs"
	"github.com/nasnet-community/nasnet-panel-linux/internal/remotenodes/model"
)

var nearby = agentops.Found{Target: "185.7.172.54:443", SNI: "ravinodesign.ir", Name: "ravinodesign.ir", Source: model.TargetNearby, Range: "185.7.172.0/24"}

func findJobs(r *opsRig) []jobs.Job {
	var out []jobs.Job
	for _, j := range r.jobs.List() {
		if j.Kind == jobs.KindFindTarget {
			out = append(out, j)
		}
	}
	return out
}

func TestFindingANodeANewTargetKeepsItsLinksWorking(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		s := newSetUp(t, func(n *model.Node) { n.RealitySource = model.TargetSite })
		s.start()
		defer s.stop()
		s.ops.find = func(in agentops.FindInput) (agentops.Found, error) {
			if in.Keep != "www.example.com" || in.RequireScan || in.Node.ID != s.node.ID {
				t.Errorf("asked %+v", in)
			}
			return nearby, nil
		}
		id, err := s.m.FindNodeTarget(context.Background(), s.node.ID)
		must(t, err)
		j := s.ok(id)
		if want := []string{agentops.StepChooseTarget, agentops.StepApplyConfig, StepSaveNode}; !slices.Equal(stepNames(j), want) || j.Kind != jobs.KindFindTarget {
			t.Errorf("job %+v", j)
		}
		if d := j.Steps[0].Detail; d != "ravinodesign.ir (185.7.172.54), next to this server" {
			t.Errorf("the step says %q", d)
		}
		// the entry takes the new name, and keeps answering the one the links carry
		in := s.ops.pushes[0].in
		if in.RealityDest != "185.7.172.54:443" || !slices.Equal(in.ServerNames, []string{"ravinodesign.ir", "www.example.com"}) {
			t.Errorf("pushed %+v", in)
		}
		got := s.current()
		if got.RealityTarget != "185.7.172.54:443" || got.RealitySNI != "ravinodesign.ir" || got.RealitySource != model.TargetNearby ||
			!slices.Equal(got.RealityKeptNames, []string{"www.example.com"}) {
			t.Errorf("node %+v", got)
		}
		if ev := s.m.NodeEvents(s.node.ID); len(ev) != 1 || ev[0].Kind != EventTargetChanged || ev[0].Detail != "ravinodesign.ir" {
			t.Errorf("events %+v", ev)
		}
		if c := s.m.NodeLive(s.node.ID).TargetCheck; c == nil || !c.OK {
			t.Errorf("the check the page shows: %+v", c)
		}
		// any later push carries the kept name too
		id, err = s.m.ChangeSettings(context.Background(), s.node.ID, api.SettingsRequest{EntryPort: ptrTo(8443)})
		must(t, err)
		s.ok(id)
		if in := s.ops.pushes[len(s.ops.pushes)-1].in; !slices.Equal(in.ServerNames, []string{"ravinodesign.ir", "www.example.com"}) {
			t.Errorf("a port change pushed %v", in.ServerNames)
		}
	})
}

func TestAPersonsSearchChangesTheLinksWhenNothingKeepsThem(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		s := newSetUp(t, func(n *model.Node) { n.RealitySource, n.RealityKeptNames = model.TargetSite, []string{"older.example"} })
		s.start()
		defer s.stop()
		s.ops.find = func(in agentops.FindInput) (agentops.Found, error) {
			if in.Keep != "" {
				return agentops.Found{}, &agentops.UnkeptError{Name: in.Keep, Passed: 3}
			}
			return agentops.Found{Target: "www.digikala.com:443", Name: "www.digikala.com", Source: model.TargetSite}, nil
		}
		id, err := s.m.FindNodeTarget(context.Background(), s.node.ID)
		must(t, err)
		s.ok(id)
		got := s.current()
		if got.RealityTarget != "www.digikala.com:443" || got.RealitySNI != "www.digikala.com" || got.RealityKeptNames != nil {
			t.Errorf("node %+v", got)
		}
		if in := s.ops.pushes[0].in; !slices.Equal(in.ServerNames, []string{"www.digikala.com"}) {
			t.Errorf("pushed %v", in.ServerNames)
		}
	})
}

func TestTheHubReplacesAnOldForeignDefaultWithoutBreakingLinks(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		s := newSetUp(t, func(n *model.Node) {
			n.RealityTarget, n.RealitySNI, n.RealitySource = "www.google.com:443", "www.google.com", model.TargetLegacy
		})
		s.start()
		defer s.stop()
		s.ops.find = func(agentops.FindInput) (agentops.Found, error) { return nearby, nil }

		// an agent that can't look nearby yet: asked once, no job, nothing changes
		s.ops.cannotScan = true
		s.m.checkTargets(context.Background())
		s.m.checkTargets(context.Background())
		synctest.Wait()
		if n := s.ops.called("CanScan"); n != 1 || len(s.ops.finds) != 0 || len(findJobs(s.opsRig)) != 0 {
			t.Fatalf("%d asks, %d searches, %d jobs", n, len(s.ops.finds), len(findJobs(s.opsRig)))
		}
		// the node updated: its new agent is asked, and the switch keeps the old name
		s.ops.cannotScan = false
		must(t, s.cfg.Store.Update(func(st *model.State) error { st.FindNode(s.node.ID).AgentVersion = "1.4.0"; return nil }))
		s.m.checkTargets(context.Background())
		synctest.Wait()
		if len(s.ops.finds) != 1 || !s.ops.finds[0].RequireScan || s.ops.finds[0].Keep != "www.google.com" {
			t.Fatalf("searched %+v", s.ops.finds)
		}
		got := s.current()
		if got.RealitySource != model.TargetNearby || !slices.Equal(got.RealityKeptNames, []string{"www.google.com"}) {
			t.Fatalf("node %+v", got)
		}
	})
}

// One search a day: a node whose search found nothing is not searched again sooner.
func TestTheHubSearchesForANodeOnceADay(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		s := newSetUp(t, func(n *model.Node) {
			n.RealityTarget, n.RealitySNI, n.RealitySource = "www.google.com:443", "www.google.com", model.TargetLegacy
		})
		s.start()
		defer s.stop()
		s.ops.find = func(agentops.FindInput) (agentops.Found, error) { return agentops.Found{}, &agentops.NoTargetError{} }
		s.m.checkTargets(context.Background())
		synctest.Wait()
		s.m.checkTargets(context.Background())
		synctest.Wait()
		if len(s.ops.finds) != 1 || s.current().RealitySource != model.TargetLegacy || s.m.NodeLive(s.node.ID).TargetUnkept {
			t.Fatalf("%d searches, node %+v", len(s.ops.finds), s.current())
		}
		time.Sleep(targetRetry + targetTick)
		synctest.Wait()
		if len(s.ops.finds) != 2 {
			t.Fatalf("%d searches after a day", len(s.ops.finds))
		}
	})
}

// A search that found sites, none of which keeps the old links, waits a week
// before the next, and the page says why the node wasn't switched.
func TestAnUnkeptSearchWaitsAWeekAndSaysSo(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		s := newSetUp(t, func(n *model.Node) {
			n.RealityTarget, n.RealitySNI, n.RealitySource = "www.google.com:443", "www.google.com", model.TargetLegacy
		})
		s.start()
		defer s.stop()
		s.ops.find = func(in agentops.FindInput) (agentops.Found, error) {
			return agentops.Found{}, &agentops.UnkeptError{Name: in.Keep, Passed: 3}
		}
		s.m.checkTargets(context.Background())
		synctest.Wait()
		if len(s.ops.finds) != 1 || !s.m.NodeLive(s.node.ID).TargetUnkept {
			t.Fatalf("%d searches, unkept %v", len(s.ops.finds), s.m.NodeLive(s.node.ID).TargetUnkept)
		}
		// two days on: still waiting
		s.m.targets.update(s.node.ID, func(n *targetNote) {
			n.tried, n.unkeptAt = n.tried.Add(-2*24*time.Hour), n.unkeptAt.Add(-2*24*time.Hour)
		})
		s.m.checkTargets(context.Background())
		synctest.Wait()
		if len(s.ops.finds) != 1 {
			t.Fatalf("searched again after two days: %d", len(s.ops.finds))
		}
		// a week on: tried again, and this time one keeps them
		s.m.targets.update(s.node.ID, func(n *targetNote) {
			n.tried, n.unkeptAt = n.tried.Add(-6*24*time.Hour), n.unkeptAt.Add(-6*24*time.Hour)
		})
		s.ops.find = func(agentops.FindInput) (agentops.Found, error) { return nearby, nil }
		s.m.checkTargets(context.Background())
		synctest.Wait()
		if s.current().RealitySource != model.TargetNearby || s.m.NodeLive(s.node.ID).TargetUnkept {
			t.Fatalf("node %+v, unkept %v", s.current(), s.m.NodeLive(s.node.ID).TargetUnkept)
		}
	})
}

func TestADeadTargetIsReplacedAfterTwoFailedChecks(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		s := newSetUp(t, func(n *model.Node) {
			n.RealityTarget, n.RealitySNI, n.RealitySource = "185.7.172.9:443", "gone.example.ir", model.TargetNearby
		})
		s.ops.check = agentops.HandshakeCheck{Error: "It doesn't answer the handshake."}
		var asked []agentops.FindInput
		s.ops.find = func(in agentops.FindInput) (agentops.Found, error) {
			asked = append(asked, in)
			return nearby, nil
		}
		s.start()
		defer s.stop()

		// the first look: one failed check, no search yet
		time.Sleep(targetCheckFirst + time.Second)
		synctest.Wait()
		if n := s.ops.called("CheckTargetAs"); n != 1 || len(asked) != 0 {
			t.Fatalf("%d checks, %d searches", n, len(asked))
		}
		if c := s.m.NodeLive(s.node.ID).TargetCheck; c == nil || c.OK {
			t.Fatalf("the page is told %+v", c)
		}
		// half an hour on: the second fails too, and the node finds a new one
		time.Sleep(targetTick)
		synctest.Wait()
		if len(asked) != 1 || asked[0].Keep != "gone.example.ir" || asked[0].RequireScan {
			t.Fatalf("asked %+v", asked)
		}
		if got := s.current(); got.RealityTarget != nearby.Target || !slices.Equal(got.RealityKeptNames, []string{"gone.example.ir"}) {
			t.Fatalf("node %+v", got)
		}
		if c := s.m.NodeLive(s.node.ID).TargetCheck; c == nil || !c.OK {
			t.Fatalf("after the switch the page is told %+v", c)
		}
		if slices.Contains(eventKinds(s.m, s.node.ID), EventLinksChanged) {
			t.Error("a switch that kept the links says they changed")
		}
	})
}

func TestADeadTargetChangesTheLinksWhenNothingKeepsThem(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		s := newSetUp(t, func(n *model.Node) {
			n.RealityTarget, n.RealitySNI, n.RealitySource = "185.7.172.9:443", "gone.example.ir", model.TargetNearby
			n.RealityKeptNames = []string{"older.example"}
		})
		s.ops.check = agentops.HandshakeCheck{Error: "It doesn't answer the handshake."}
		var asked []agentops.FindInput
		s.ops.find = func(in agentops.FindInput) (agentops.Found, error) {
			asked = append(asked, in)
			if in.Keep != "" {
				return agentops.Found{}, &agentops.UnkeptError{Name: in.Keep, Passed: 3}
			}
			return nearby, nil
		}
		s.start()
		defer s.stop()

		// two failed checks half an hour apart, then a search that finds sites
		// but none that answers the old name: the old links died with the
		// target, so the node takes one that changes them, not a week's wait
		time.Sleep(targetCheckFirst + time.Second)
		synctest.Wait()
		time.Sleep(targetTick)
		synctest.Wait()
		if len(asked) != 2 || asked[0].Keep != "gone.example.ir" || asked[1].Keep != "" {
			t.Fatalf("asked %+v", asked)
		}
		got := s.current()
		if got.RealityTarget != nearby.Target || got.RealitySNI != nearby.SNI || got.RealityKeptNames != nil {
			t.Fatalf("node %+v", got)
		}
		if p := s.ops.pushes; len(p) == 0 || !slices.Equal(p[len(p)-1].in.ServerNames, []string{nearby.SNI}) {
			t.Errorf("pushed %+v", p)
		}
		if s.m.NodeLive(s.node.ID).TargetUnkept {
			t.Error("the page is told the target was left as it was")
		}
		if !slices.Contains(eventKinds(s.m, s.node.ID), EventLinksChanged) {
			t.Errorf("events %v", eventKinds(s.m, s.node.ID))
		}
	})
}

// eventKinds is the kinds on a node's event list, newest first.
func eventKinds(m *Manager, id uint) []string {
	var out []string
	for _, e := range m.NodeEvents(id) {
		out = append(out, e.Kind)
	}
	return out
}

func TestATargetAPersonTypedIsLeftAlone(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		s := newSetUp(t, func(n *model.Node) {
			n.RealitySource, n.RealityKeptNames = model.TargetNearby, []string{"www.google.com"}
		})
		s.ops.check = agentops.HandshakeCheck{OK: true}
		s.start()
		defer s.stop()
		id, err := s.m.ChangeSettings(context.Background(), s.node.ID, api.SettingsRequest{HandshakeTarget: ptrTo("www.example.org")})
		must(t, err)
		s.ok(id)
		got := s.current()
		if got.RealitySource != model.TargetTyped || got.RealitySNI != "www.example.org" || !slices.Equal(got.RealityKeptNames, []string{"www.google.com"}) {
			t.Fatalf("node %+v", got)
		}
		s.m.checkTargets(context.Background())
		synctest.Wait()
		if n := s.ops.called("CheckTargetAs"); n != 0 || len(findJobs(s.opsRig)) != 0 {
			t.Errorf("a typed target was looked after: %d checks", n)
		}
	})
}

func TestForgettingTheOldNames(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		s := newSetUp(t, func(n *model.Node) {
			n.RealitySource, n.RealityKeptNames = model.TargetNearby, []string{"www.google.com"}
		})
		s.start()
		defer s.stop()
		id, err := s.m.ForgetOldNames(context.Background(), s.node.ID)
		must(t, err)
		s.ok(id)
		if in := s.ops.pushes[0].in; !slices.Equal(in.ServerNames, []string{"www.example.com"}) {
			t.Errorf("pushed %v", in.ServerNames)
		}
		if got := s.current(); got.RealityKeptNames != nil {
			t.Errorf("node %+v", got)
		}
		var inv *model.InvalidError
		if _, err := s.m.ForgetOldNames(context.Background(), s.node.ID); !errors.As(err, &inv) {
			t.Errorf("with none to forget: %v", err)
		}
	})
}

func TestAnInstallSaysHowItsTargetWasFoundAndSpreadsTheNodes(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		r := newOpsRig(t)
		other := addNode(t, r.cfg.Store, func(n *model.Node) { n.Name, n.RealitySNI = "Tehran", "taken.example.ir" })
		r.ops.target, r.ops.source = "ravinodesign.ir:443", model.TargetNearby
		r.start()
		defer r.stop()
		r.ok(r.add(installReq("Mashhad", "203.0.113.9")))
		if p := r.ops.provisions[0]; !slices.Equal(p.Avoid, []string{"taken.example.ir"}) {
			t.Errorf("asked to avoid %v", p.Avoid)
		}
		for _, n := range r.nodes() {
			if n.ID != other.ID && n.RealitySource != model.TargetNearby {
				t.Errorf("node %+v", n)
			}
		}
	})
}

func TestKeptNames(t *testing.T) {
	for _, c := range []struct {
		prev     []string
		old, sni string
		kept     bool
		want     []string
	}{
		{nil, "www.google.com", "a.ir", true, []string{"www.google.com"}},
		{[]string{"x.ir"}, "www.google.com", "a.ir", true, []string{"x.ir", "www.google.com"}},
		{[]string{"a.ir"}, "www.google.com", "a.ir", true, []string{"www.google.com"}}, // back to an old name: no longer kept
		{[]string{"1.ir", "2.ir", "3.ir", "4.ir"}, "5.ir", "a.ir", true, []string{"2.ir", "3.ir", "4.ir", "5.ir"}},
		{[]string{"x.ir"}, "www.google.com", "a.ir", false, nil},
		{nil, "a.ir", "a.ir", true, nil},
	} {
		if got := keptNames(c.prev, c.old, c.sni, c.kept); !slices.Equal(got, c.want) {
			t.Errorf("keptNames(%v, %s, %s, %v) = %v, want %v", c.prev, c.old, c.sni, c.kept, got, c.want)
		}
	}
}

func TestTheEntryOnAnOldForeignDefaultMovesToAnIranianSite(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		r := newEntryRig(t)
		r.start()
		defer r.stop()
		r.on(t)
		ctx := context.Background()
		r.sites.set(func(s *sites) { s.h2 = true; s.strict = map[string]bool{} })
		// as an older release left it
		must(t, r.cfg.Store.Update(func(st *model.State) error {
			st.Local.RealityTarget, st.Local.RealitySNI, st.Local.RealitySource = "www.google.com:443", "", model.TargetLegacy
			return nil
		}))
		// every other site refuses a name it doesn't host; a random 16 always holds one that answers it
		for i, site := range agentops.DefaultTargets() {
			if i%2 == 0 {
				r.sites.strict[site] = true
			}
		}
		r.m.checkLocalTarget(ctx)
		synctest.Wait()
		l := r.local()
		if !slices.Contains(agentops.DefaultTargets(), l.RealityTarget) || r.sites.strict[l.RealityTarget] {
			t.Fatalf("took %q", l.RealityTarget)
		}
		if l.RealitySource != model.TargetSite || !slices.Equal(l.RealityKeptNames, []string{"www.google.com"}) {
			t.Fatalf("entry %+v", l)
		}
		host := hostOf(l.RealityTarget)
		r.advance(3 * time.Second)
		if spec := r.bridge.last(); spec == nil || spec.Local == nil || !slices.Equal(spec.Local.ServerNames, []string{host, "www.google.com"}) {
			t.Fatalf("the bridge's entry: %v", spec)
		}
		if got := kinds(r.m.LocalEvents()); !slices.Contains(got, EventTargetChanged) {
			t.Errorf("events %v", got)
		}
		// links that still carry the old name stop working when asked
		v, err := r.m.ForgetLocalOldNames(ctx)
		must(t, err)
		if v.KeptNames != nil || r.local().RealityKeptNames != nil {
			t.Fatalf("kept %v", v.KeptNames)
		}
		r.advance(3 * time.Second)
		if spec := r.bridge.last(); !slices.Equal(spec.Local.ServerNames, []string{host}) {
			t.Fatalf("the bridge's entry still has %v", spec.Local.ServerNames)
		}
	})
}

func TestTheEntrysOldDefaultIsReplacedKeepingTheOldName(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		r := newEntryRig(t)
		r.start()
		defer r.stop()
		r.on(t)
		ctx := context.Background()
		r.sites.set(func(s *sites) { s.h2 = true })
		must(t, r.cfg.Store.Update(func(st *model.State) error {
			st.Local.RealityTarget, st.Local.RealitySNI, st.Local.RealitySource = "www.google.com:443", "", model.TargetLegacy
			return nil
		}))
		r.m.checkLocalTarget(ctx)
		synctest.Wait()
		l := r.local()
		if !slices.Contains(agentops.DefaultTargets(), l.RealityTarget) || l.RealitySource != model.TargetSite ||
			!slices.Equal(l.RealityKeptNames, []string{"www.google.com"}) {
			t.Fatalf("entry %+v", l)
		}
		// a day's wait before the next try, and a target a person types is theirs
		asked := len(r.sites.checked())
		r.m.checkLocalTarget(ctx)
		if len(r.sites.checked()) != asked {
			t.Error("tried again at once")
		}
		v, err := r.m.ChangeLocalSettings(ctx, api.LocalSettings{HandshakeTarget: ptrTo("www.example.org")})
		must(t, err)
		if v.TargetSource != model.TargetTyped || r.local().RealitySource != model.TargetTyped {
			t.Fatalf("source %q", v.TargetSource)
		}
	})
}

func TestTheEntrysUnkeptSearchWaitsAWeekAndSaysSo(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		r := newEntryRig(t)
		r.start()
		defer r.stop()
		r.on(t)
		ctx := context.Background()
		strict := map[string]bool{}
		for _, site := range agentops.DefaultTargets() {
			strict[site] = true
		}
		r.sites.set(func(s *sites) { s.h2, s.strict = true, strict })
		must(t, r.cfg.Store.Update(func(st *model.State) error {
			st.Local.RealityTarget, st.Local.RealitySNI, st.Local.RealitySource = "www.google.com:443", "", model.TargetLegacy
			return nil
		}))
		r.m.checkLocalTarget(ctx)
		if l := r.local(); l.RealityTarget != "www.google.com:443" || !r.m.Local().TargetUnkept || !r.m.localView().TargetUnkept {
			t.Fatalf("entry %+v, unkept %v", l, r.m.Local().TargetUnkept)
		}
		// two days on: still waiting
		r.m.mu.Lock()
		r.m.local.legacyTried, r.m.local.unkeptAt = r.m.local.legacyTried.Add(-48*time.Hour), r.m.local.unkeptAt.Add(-48*time.Hour)
		r.m.mu.Unlock()
		asked := len(r.sites.checked())
		r.m.checkLocalTarget(ctx)
		if len(r.sites.checked()) != asked {
			t.Fatal("tried again after two days")
		}
		// a person changing the target ends it
		_, err := r.m.ChangeLocalSettings(ctx, api.LocalSettings{HandshakeTarget: ptrTo("www.example.org")})
		must(t, err)
		if r.m.Local().TargetUnkept {
			t.Fatal("still says it couldn't switch")
		}
	})
}
