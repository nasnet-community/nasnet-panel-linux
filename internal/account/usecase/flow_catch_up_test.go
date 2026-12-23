package usecase

import (
	"context"
	"errors"
	"fmt"
	"testing"
	"time"

	"github.com/nasnet-community/nasnet-panel-linux/internal/account/domain"
	nodeDomain "github.com/nasnet-community/nasnet-panel-linux/internal/node/domain"
	provDomain "github.com/nasnet-community/nasnet-panel-linux/internal/provisioning/domain"
	provRepo "github.com/nasnet-community/nasnet-panel-linux/internal/provisioning/repository"
	provWorker "github.com/nasnet-community/nasnet-panel-linux/internal/provisioning/worker"
	subDomain "github.com/nasnet-community/nasnet-panel-linux/internal/subscription/domain"
)

// person is somebody the way v1.4.0 left them: saved with this flow, and the
// queue told their server the same.
func (p *flowPanel) person(t *testing.T, in *nodeDomain.Inbound, name, flow string, change func(*domain.Account)) *domain.Account {
	t.Helper()
	sub := &subDomain.Subscription{ConfigID: name, LinkKey: name, Status: subDomain.SubscriptionStatusActive}
	p.add(t, sub)
	a := &domain.Account{InboundID: in.ID, Email: name, UUID: name, Flow: flow, SubscriptionID: &sub.ID, Status: domain.AccountStatusActive}
	if change != nil {
		change(a)
	}
	p.add(t, a)
	p.task(t, a, in, flow, provDomain.StatusCompleted)
	return a
}

func (p *flowPanel) task(t *testing.T, a *domain.Account, in *nodeDomain.Inbound, flow string, status provDomain.TaskStatus) {
	t.Helper()
	p.add(t, &provDomain.ProvisioningTask{AccountID: a.ID, NodeID: in.NodeID, Type: provDomain.TypeAddUser, Status: status, TargetAddress: "x",
		InboundTag: in.Tag, UserEmail: a.Email, UserFlow: flow, Protocol: "vless", NextRetryAt: time.Now().Add(time.Hour)})
}

// crowd are n people v1.4.0 got wrong, spread over these connections.
func (p *flowPanel) crowd(t *testing.T, ins []*nodeDomain.Inbound, n int) []uint {
	t.Helper()
	sub := &subDomain.Subscription{ConfigID: "old", LinkKey: "old", Status: subDomain.SubscriptionStatusActive}
	p.add(t, sub)
	people, tasks, ids := make([]domain.Account, n), make([]provDomain.ProvisioningTask, n), make([]uint, n)
	for i := range people {
		people[i] = domain.Account{InboundID: ins[i%len(ins)].ID, Email: fmt.Sprintf("old_%d", i), UUID: "u", SubscriptionID: &sub.ID, Status: domain.AccountStatusActive}
	}
	if err := p.db.CreateInBatches(people, 500).Error; err != nil {
		t.Fatal(err)
	}
	for i, a := range people {
		in := ins[i%len(ins)]
		ids[i] = a.ID
		tasks[i] = provDomain.ProvisioningTask{AccountID: a.ID, NodeID: in.NodeID, Type: provDomain.TypeAddUser, Status: provDomain.StatusCompleted,
			TargetAddress: "x", InboundTag: in.Tag, UserEmail: a.Email, Protocol: "vless"}
	}
	if err := p.db.CreateInBatches(tasks, 500).Error; err != nil {
		t.Fatal(err)
	}
	return ids
}

// tasks fills the queue with n that are due now.
func (p *flowPanel) tasks(t *testing.T, in *nodeDomain.Inbound, n int) {
	t.Helper()
	tasks := make([]provDomain.ProvisioningTask, n)
	for i := range tasks {
		tasks[i] = provDomain.ProvisioningTask{NodeID: in.NodeID, Type: provDomain.TypeAddUser, Status: provDomain.StatusPending,
			TargetAddress: "x", InboundTag: in.Tag, UserEmail: "busy", Protocol: "vless", NextRetryAt: time.Now().Add(-time.Minute)}
	}
	if err := p.db.CreateInBatches(tasks, 500).Error; err != nil {
		t.Fatal(err)
	}
}

// unfinished are the flows of the tasks still to run, by person; due counts those that can run now.
func (p *flowPanel) unfinished(t *testing.T) (flows map[string][]string, due int) {
	t.Helper()
	var tasks []provDomain.ProvisioningTask
	if err := p.db.Find(&tasks, "status <> ?", provDomain.StatusCompleted).Error; err != nil {
		t.Fatal(err)
	}
	flows = map[string][]string{}
	for _, task := range tasks {
		flows[task.UserEmail] = append(flows[task.UserEmail], task.UserFlow)
		if !task.NextRetryAt.After(time.Now()) {
			due++
		}
	}
	return flows, due
}

func (p *flowPanel) catchUp(t *testing.T, c *FlowCatchUp, again time.Duration, away int) {
	t.Helper()
	got, a, err := p.uc.CatchUpFlows(context.Background(), c)
	if err != nil || got.Round(time.Second) != again || a != away {
		t.Fatalf("again in %v and %d away, want %v and %d, %v", got, a, again, away, err)
	}
}

// rested makes the pauses of all servers be over.
func (c *FlowCatchUp) rested() {
	for _, s := range c.servers {
		s.until = time.Time{}
	}
}

// round is what the queue does every 5 seconds. take says how each task goes.
func (p *flowPanel) round(t *testing.T, take func(*provDomain.ProvisioningTask) error) []*provDomain.ProvisioningTask {
	t.Helper()
	ctx, queue := context.Background(), provRepo.NewProvisioningRepository(p.db)
	tasks, err := queue.FetchPending(ctx, provWorker.DefaultBatchSize)
	if err != nil {
		t.Fatal(err)
	}
	for _, task := range tasks {
		if err := take(task); err != nil {
			err = queue.MarkFailed(ctx, task.ID, err.Error(), time.Now().Add(time.Hour), false)
		} else {
			err = queue.MarkSuccess(ctx, task.ID)
		}
		if err != nil {
			t.Fatal(err)
		}
	}
	return tasks
}

func taken(*provDomain.ProvisioningTask) error { return nil }
func lost(*provDomain.ProvisioningTask) error  { return errors.New("connection refused") }

func (p *flowPanel) finishTasks(t *testing.T) {
	t.Helper()
	if err := p.db.Model(&provDomain.ProvisioningTask{}).Where("1 = 1").Update("status", provDomain.StatusCompleted).Error; err != nil {
		t.Fatal(err)
	}
}

// Only the people whose server was told something else than their link says are
// told again, once, and nothing about them is rewritten.
func TestPeopleOfAnOldPanelAreToldOnce(t *testing.T) {
	for _, c := range []struct {
		name, flow, format, saved string
		server                    func(*nodeDomain.Node)
		person                    func(*domain.Account)
		told                      []string
	}{
		{name: "saved without the flow of the link", flow: vision, told: []string{vision}},
		{name: "saved with it", flow: vision, saved: vision},
		{name: "a connection without a flow"},
		{name: "a template with it", format: template + "&flow=" + vision, told: []string{vision}},
		{name: "a template without it", flow: vision, format: template},
		{name: "this server itself", flow: vision, server: func(n *nodeDomain.Node) { n.ConnectMode = nodeDomain.ConnectModeLocal }},
		{name: "a server out of service", flow: vision, server: func(n *nodeDomain.Node) { n.IsActive = false }},
		{name: "paused", flow: vision, person: func(a *domain.Account) { a.Status = domain.AccountStatusDisabled }},
		{name: "no subscription, no flow in the link", flow: vision, person: func(a *domain.Account) { a.SubscriptionID = nil }},
	} {
		p := newFlowPanel(t)
		in := p.connection(t, p.server(t, c.server), c.flow, c.format)
		a := p.person(t, in, "manual_1", c.saved, c.person)
		var state FlowCatchUp
		again := time.Duration(len(c.told)) * catchUpStep
		p.catchUp(t, &state, again, 0)
		p.catchUp(t, &state, again, 0) // the queue hasn't run yet: no second task
		if flows, _ := p.unfinished(t); len(flows["manual_1"]) != len(c.told) || (len(c.told) == 1 && flows["manual_1"][0] != c.told[0]) {
			t.Errorf("%s: queued %q, want %q", c.name, flows, c.told)
		}
		p.finishTasks(t)
		p.catchUp(t, &state, 0, 0)
		p.catchUp(t, &FlowCatchUp{}, 0, 0) // the panel starts again
		if flows, _ := p.unfinished(t); len(flows) != 0 {
			t.Errorf("%s: queued again: %q", c.name, flows)
		}
		if now, err := p.repo.FindByID(context.Background(), a.ID); err != nil || now.Flow != c.saved {
			t.Errorf("%s: saved flow is now %q, %v", c.name, now.Flow, err)
		}
	}
}

func TestSomebodyWithoutAccessIsNotPutBack(t *testing.T) {
	p := newFlowPanel(t)
	a := p.person(t, p.connection(t, p.server(t, nil), vision, ""), "manual_1", "", nil)
	if err := p.db.Model(&subDomain.Subscription{}).Where("id = ?", *a.SubscriptionID).Update("status", subDomain.SubscriptionStatusExpired).Error; err != nil {
		t.Fatal(err)
	}
	var state FlowCatchUp
	p.catchUp(t, &state, catchUpStep, 0)
	p.catchUp(t, &state, 0, 0)
	if flows, _ := p.unfinished(t); len(flows) != 0 {
		t.Fatalf("queued %q", flows)
	}
}

// With thousands to tell, whatever somebody does now is still in the next round
// of the queue.
func TestCatchingUpHoldsNobodyUp(t *testing.T) {
	ctx := context.Background()
	p := newFlowPanel(t)
	var ins []*nodeDomain.Inbound
	for range 3 {
		ins = append(ins, p.connection(t, p.server(t, nil), vision, ""))
	}
	old := p.crowd(t, ins, 3000)
	fresh := &subDomain.Subscription{ConfigID: "new", LinkKey: "new", Status: subDomain.SubscriptionStatusActive}
	p.add(t, fresh)

	var state FlowCatchUp
	told := map[uint]int{}
	run := func() []*provDomain.ProvisioningTask {
		p.catchUp(t, &state, catchUpStep, 0)
		tasks := p.round(t, taken)
		for _, task := range tasks {
			told[task.AccountID]++
		}
		return tasks
	}
	for range 5 {
		run()
	}
	if n := len(told); n < 20 || n > 5*catchUpBatch {
		t.Fatalf("%d people told in 5 rounds", n)
	}
	p.catchUp(t, &state, catchUpStep, 0)
	if _, err := p.uc.CreateAccount(ctx, ins[0].ID, "new", "new", "", "", domain.AccountSourceSubscription, &fresh.ID); err != nil {
		t.Fatal(err)
	}
	paused, deleted := old[2000], old[2001]
	if err := p.uc.DisableAccount(ctx, paused); err != nil {
		t.Fatal(err)
	}
	if err := p.uc.DeleteAccount(ctx, deleted); err != nil {
		t.Fatal(err)
	}
	did := map[string]bool{}
	for _, task := range run() {
		did[fmt.Sprintf("%s %s", task.Type, task.UserEmail)] = true
	}
	for _, want := range []string{"ADD_USER new", "REMOVE_USER old_2000", "REMOVE_USER old_2001"} {
		if !did[want] {
			t.Errorf("%s isn't in the next round: %v", want, did)
		}
	}
	// Once somebody is busy with more than that, catching up stands back.
	p.tasks(t, ins[0], 200)
	before := len(told)
	for range 5 {
		run()
	}
	if len(told) != before+1 { // the tasks of the busy round belong to nobody
		t.Errorf("%d people told while others waited", len(told)-before)
	}
	for id, n := range told {
		if n != 1 && id != 0 {
			t.Fatalf("person %d was told %d times", id, n)
		}
	}
}

// Everybody is told in the end, but for those paused or deleted meanwhile.
func TestCatchingUpGetsToEverybody(t *testing.T) {
	p := newFlowPanel(t)
	in := p.connection(t, p.server(t, nil), vision, "")
	old := p.crowd(t, []*nodeDomain.Inbound{in}, 45)
	if err := p.uc.DisableAccount(context.Background(), old[44]); err != nil {
		t.Fatal(err)
	}
	var state FlowCatchUp
	told := map[uint]bool{}
	for range 10 {
		again, _, err := p.uc.CatchUpFlows(context.Background(), &state)
		if err != nil {
			t.Fatal(err)
		}
		if again == 0 {
			break
		}
		for _, task := range p.round(t, taken) {
			if task.Type == provDomain.TypeAddUser {
				told[task.AccountID] = true
			}
		}
	}
	p.catchUp(t, &state, 0, 0)
	if len(told) != 44 || told[old[44]] {
		t.Fatalf("%d told, want 44", len(told))
	}
}

// Each try at a server that hangs holds up the queue, so it gets one at a time
// and long pauses, but it is never given up. The others go on.
func TestAServerThatTakesNobodyIsLeftAlone(t *testing.T) {
	p := newFlowPanel(t)
	bad, good := p.server(t, nil), p.server(t, nil)
	in := p.connection(t, bad, vision, "")
	p.crowd(t, []*nodeDomain.Inbound{in, p.connection(t, good, vision, "")}, 60)
	var state FlowCatchUp
	tries, hangs := map[uint]int{}, true
	run := func() {
		p.round(t, func(task *provDomain.ProvisioningTask) error {
			if tries[task.NodeID]++; hangs && task.NodeID == bad.ID {
				return lost(task)
			}
			return nil
		})
	}
	for range 10 {
		if _, _, err := p.uc.CatchUpFlows(context.Background(), &state); err != nil {
			t.Fatal(err)
		}
		run()
	}
	if tries[bad.ID] != 1 || tries[good.ID] != 30 {
		t.Fatalf("tries by server: %v, want 1 and 30", tries)
	}
	for i := range 5 {
		if state.rested(); i > 0 {
			p.catchUp(t, &state, catchUpRetry, 0)
			run()
			state.rested()
		}
		p.catchUp(t, &state, catchUpStep, 0)
		run()
		if tries[bad.ID] != 2+i {
			t.Fatalf("%d tries, want %d", tries[bad.ID], 2+i)
		}
	}
	// It works again without having been away.
	hangs = false
	for range 10 {
		state.rested()
		if _, _, err := p.uc.CatchUpFlows(context.Background(), &state); err != nil {
			t.Fatal(err)
		}
		run()
	}
	if tries[bad.ID] != 30 {
		t.Fatalf("%d tries in the end, want 30", tries[bad.ID])
	}
}

// Nobody is forgotten because the database was busy, or because the queue gave
// up on them.
func TestCatchingUpGoesOnAfterAnError(t *testing.T) {
	p := newFlowPanel(t)
	node := p.server(t, nil)
	p.person(t, p.connection(t, node, vision, ""), "manual_1", "", nil)
	var state FlowCatchUp
	if err := p.db.Exec("CREATE TRIGGER busy BEFORE INSERT ON provisioning_tasks BEGIN SELECT RAISE(FAIL, 'database is locked'); END").Error; err != nil {
		t.Fatal(err)
	}
	if again, _, err := p.uc.CatchUpFlows(context.Background(), &state); err == nil || again != catchUpRetry {
		t.Fatalf("again in %v, %v", again, err)
	}
	if err := p.db.Exec("DROP TRIGGER busy").Error; err != nil {
		t.Fatal(err)
	}
	state.rested()
	p.catchUp(t, &state, catchUpStep, 0)
	p.round(t, lost)
	p.catchUp(t, &state, time.Minute, 0)
	state.rested()
	p.catchUp(t, &state, catchUpRetry, 0) // the queue still tries
	if err := p.db.Model(&provDomain.ProvisioningTask{}).Where("status = ?", provDomain.StatusFailed).Update("status", provDomain.StatusDead).Error; err != nil {
		t.Fatal(err)
	}
	p.catchUp(t, &state, catchUpRetry, 0)
	state.rested()
	p.catchUp(t, &state, catchUpStep, 0)
	if flows, due := p.unfinished(t); len(flows["manual_1"]) != 2 || due != 1 {
		t.Fatalf("queued %q, %d due", flows, due)
	}
	p.round(t, taken)
	p.catchUp(t, &state, 0, 0)
}

// An add that failed is tried again later. Somebody paused meanwhile stays off.
func TestAPausedPersonIsNotPutBackByAnOldTask(t *testing.T) {
	p := newFlowPanel(t)
	a := p.person(t, p.connection(t, p.server(t, nil), vision, ""), "manual_1", "", nil)
	p.catchUp(t, &FlowCatchUp{}, catchUpStep, 0)
	paused := false
	p.round(t, func(task *provDomain.ProvisioningTask) error {
		// While the server is being asked, too.
		if err := p.uc.DisableAccount(context.Background(), a.ID); err != nil {
			t.Fatal(err)
		}
		paused = true
		return lost(task)
	})
	if !paused {
		t.Fatal("nothing was queued")
	}
	var adds int64
	if err := p.db.Model(&provDomain.ProvisioningTask{}).Where("type = ? AND status IN ?", provDomain.TypeAddUser,
		[]provDomain.TaskStatus{provDomain.StatusPending, provDomain.StatusFailed}).Count(&adds).Error; err != nil || adds != 0 {
		t.Fatalf("%d adds still to come, %v", adds, err)
	}
	if tasks := p.round(t, taken); len(tasks) != 1 || tasks[0].Type != provDomain.TypeRemoveUser {
		t.Fatalf("next round: %+v", tasks)
	}
}

// Nothing piles up for a server that is away; its people are told when it's back.
// Somebody the queue still has a task for doesn't get a second one.
func TestAServerThatWasAwayIsToldWhenItsBack(t *testing.T) {
	p := newFlowPanel(t)
	node := p.server(t, func(n *nodeDomain.Node) { n.IsOnline = false })
	in := p.connection(t, node, vision, "")
	p.person(t, in, "manual_1", "", nil)
	p.task(t, p.person(t, in, "manual_2", "", nil), in, vision, provDomain.StatusFailed)

	var state FlowCatchUp
	p.catchUp(t, &state, 0, 1)
	if flows, _ := p.unfinished(t); len(flows["manual_1"]) != 0 || len(flows["manual_2"]) != 1 {
		t.Fatalf("away: %q", flows)
	}
	if err := p.db.Model(node).Update("is_online", true).Error; err != nil {
		t.Fatal(err)
	}
	p.catchUp(t, &state, catchUpStep, 0)
	if flows, due := p.unfinished(t); len(flows["manual_1"]) != 1 || len(flows["manual_2"]) != 1 || due != 1 {
		t.Fatalf("back: %q, %d due", flows, due)
	}
	p.round(t, taken)
	p.catchUp(t, &state, catchUpRetry, 0) // manual_2 may still fail for good
	p.finishTasks(t)
	state.Back(node.ID)
	p.catchUp(t, &state, 0, 0)
}

// A task v1.4.0 left in the queue gets the flow of the link before it runs, on this server too.
func TestATaskOfAnOldPanelIsCorrected(t *testing.T) {
	p := newFlowPanel(t)
	in := p.connection(t, p.server(t, func(n *nodeDomain.Node) { n.ConnectMode = nodeDomain.ConnectModeLocal }), vision, "")
	a := p.person(t, in, "manual_1", "", nil)
	p.task(t, a, in, "", provDomain.StatusPending)
	own := p.person(t, in, "friend", "", func(a *domain.Account) { a.SubscriptionID = nil })
	p.task(t, own, in, "", provDomain.StatusPending)
	if err := p.uc.CorrectWaitingFlows(context.Background()); err != nil {
		t.Fatal(err)
	}
	if flows, _ := p.unfinished(t); len(flows["manual_1"]) != 1 || flows["manual_1"][0] != vision || flows["friend"][0] != "" {
		t.Fatalf("queued %q", flows)
	}
}

// The setup waits for the queue to be done with its person before it tries their link.
func TestTheQueueKnowsWhoItHasWorkFor(t *testing.T) {
	p := newFlowPanel(t)
	in := p.connection(t, p.server(t, nil), vision, "")
	a, b := p.person(t, in, "manual_1", vision, nil), p.person(t, in, "manual_2", vision, nil)
	p.task(t, a, in, vision, provDomain.StatusFailed)
	p.task(t, b, in, vision, provDomain.StatusDead)
	for sub, want := range map[uint]bool{*a.SubscriptionID: true, *b.SubscriptionID: false, 99: false} {
		if busy, err := provRepo.NewProvisioningRepository(p.db).HasUnfinished(context.Background(), sub); err != nil || busy != want {
			t.Errorf("person %d: %v, want %v, %v", sub, busy, want, err)
		}
	}
}

// Whoever puts a person back on their server, it is with the flow of the link.
func TestEveryWayBackHasTheFlowOfTheLink(t *testing.T) {
	ctx := context.Background()
	for _, c := range []struct {
		name string
		back func(*flowPanel, *domain.Account) error
	}{
		{"resumed", func(p *flowPanel, a *domain.Account) error {
			return p.uc.EnableAccountsBySubscription(ctx, *a.SubscriptionID)
		}},
		{"enabled", func(p *flowPanel, a *domain.Account) error { return p.uc.EnableAccount(ctx, a.ID) }},
		{"edited", func(p *flowPanel, a *domain.Account) error {
			return p.uc.UpdateAccount(ctx, a.ID, a.Email, "another", a.Flow, 0, nil, true)
		}},
		{"new key", func(p *flowPanel, a *domain.Account) error {
			_, err := p.uc.SetAccountsUUIDBySubscription(ctx, *a.SubscriptionID, "another")
			if err == nil {
				err = p.uc.EnableAccount(ctx, a.ID)
			}
			return err
		}},
	} {
		p := newFlowPanel(t)
		a := p.person(t, p.connection(t, p.server(t, nil), vision, ""), "manual_1", "", func(a *domain.Account) { a.Status = domain.AccountStatusDisabled })
		if err := c.back(p, a); err != nil {
			t.Fatalf("%s: %v", c.name, err)
		}
		flows, _ := p.unfinished(t)
		if len(flows["manual_1"]) == 0 || flows["manual_1"][len(flows["manual_1"])-1] != vision {
			t.Errorf("%s: the server gets %q", c.name, flows)
		}
		// What the check of missing people reads.
		infos, err := p.uc.ListActiveAccountInfos(ctx)
		if err != nil || len(infos) != 1 || infos[0].Flow != vision {
			t.Errorf("%s: the check would add %+v, %v", c.name, infos, err)
		}
	}
}
