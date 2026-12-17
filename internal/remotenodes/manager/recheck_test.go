// SPDX-License-Identifier: AGPL-3.0-or-later

package manager

import (
	"context"
	"testing"
	"testing/synctest"
	"time"

	"github.com/nasnet-community/nasnet-panel-linux/internal/remotenodes/nodecfg"
)

// A replaced link lives in the node's Xray, not in its config file, which still
// holds the id of the last push. When that Xray starts again on its own (the
// server rebooted, Xray crashed) it takes the old id back, and an agent that
// doesn't say what id a client has can't show it. The reconcile after the
// restart puts every client back with the state's id, so the old link stays
// dead and the new one works.
func TestAReplacedLinkStaysReplacedWhenXrayStartsAgainFromItsFile(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		r := newRig(t)
		st := r.cfg.Store
		n := addNode(t, st)
		alice := addSubscription(t, st, "alice")
		enable(t, st, alice.ID, n.ID, true)
		email := nodecfg.SubscriptionEmail(int(alice.ID))
		ag := r.net.agent(n.ID)
		held := func() (id string) {
			ag.set(func(a *fakeAgent) { id = a.users[email] })
			return id
		}
		r.start()
		defer r.stop()
		r.advance(time.Minute)
		old := held()
		if old == "" {
			t.Fatal("alice never reached the node")
		}

		if _, err := r.m.ReplaceLink(context.Background(), alice.ID, n.ID); err != nil {
			t.Fatal(err)
		}
		now := st.Read()
		fresh := now.FindEnablement(alice.ID, n.ID).ClientUUID
		if fresh == old || held() != fresh {
			t.Fatalf("after the replacement the state has %s and the node %s, the old id was %s", fresh, held(), old)
		}

		// Xray starts again from the file written before the link was replaced
		ag.set(func(a *fakeAgent) { a.pid++; a.started += 60; a.uptime = 1; a.users[email] = old })
		r.advance(time.Minute)
		if got := held(); got != fresh {
			t.Errorf("the node holds %s after its Xray started again, want the new id %s (the old one was %s)", got, fresh, old)
		}
		if r.log.count("reconciled a node's clients", "refreshed=["+email+"]") != 1 {
			t.Errorf("the log doesn't say alice was put back:\n%s", r.log)
		}

		// and the passes the clock asks for leave a right client alone
		adds := ag.count("AddUser " + email)
		r.advance(2*r.m.cfg.ReconcileEvery + time.Minute)
		if got := ag.count("AddUser " + email); got != adds {
			t.Errorf("alice was added %d more times by quiet passes", got-adds)
		}
	})
}
