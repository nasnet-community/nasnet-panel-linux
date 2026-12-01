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
		var asked []agentops.FindInput
		s.ops.find = func(in agentops.FindInput) (agentops.Found, error) {
			asked = append(asked, in)
			if len(asked) == 1 {
				return agentops.Found{}, agentops.ErrAgentOutdated
			}
			return nearby, nil
		}
		// an agent that can't look nearby yet: nothing changes, and the hub waits a day
		s.m.checkTargets(context.Background())
		synctest.Wait()
		if len(asked) != 1 || !asked[0].RequireScan || asked[0].Keep != "www.google.com" || s.current().RealitySource != model.TargetLegacy {
			t.Fatalf("asked %+v, node %+v", asked, s.current())
		}
		s.m.checkTargets(context.Background())
		synctest.Wait()
		if len(asked) != 1 {
			t.Fatalf("searched again within the day: %d", len(asked))
		}
		time.Sleep(targetRetry + targetTick) // the next look after the day is over
		synctest.Wait()
		got := s.current()
		if len(asked) != 2 || got.RealitySource != model.TargetNearby || !slices.Equal(got.RealityKeptNames, []string{"www.google.com"}) {
			t.Fatalf("asked %d times, node %+v", len(asked), got)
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
	})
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
