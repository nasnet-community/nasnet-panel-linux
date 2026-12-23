package worker

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"math"
	"path/filepath"
	"testing"
	"testing/synctest"
	"time"

	"github.com/glebarez/sqlite"
	accountDomain "github.com/nasnet-community/nasnet-panel-linux/internal/account/domain"
	nodeDomain "github.com/nasnet-community/nasnet-panel-linux/internal/node/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/provisioning/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/provisioning/repository"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/agent/pb"
	"gorm.io/gorm"
)

func newTestWorker(repo *mockProvisioningRepo, nodeUC *mockNodeUsecase) *Worker {
	w := NewWorker(repo, nodeUC)
	w.ctx, w.cancel = context.WithCancel(context.Background())
	return w
}

// TestProcessTask_AddUser_Success verifies that an ADD_USER task with a valid
// node is marked PROCESSING then COMPLETED, and AddUserViaAgent is called with
// the correct arguments.
func TestProcessTask_AddUser_Success(t *testing.T) {
	repo := newMockProvisioningRepo()
	nuc := newMockNodeUsecase()

	// Register a node
	nuc.nodes[1] = &nodeDomain.Node{ID: 1, Name: "test-node", IP: "1.2.3.4", IsActive: true}

	task := &domain.ProvisioningTask{
		ID:             1,
		AccountID:      100,
		NodeID:         1,
		Type:           domain.TypeAddUser,
		Status:         domain.StatusPending,
		InboundTag:     "vless-in",
		UserEmail:      "user@test.com",
		UserUUID:       "abc-123",
		UserFlow:       "xtls-rprx-vision",
		UserEncryption: "",
		Protocol:       "vless",
	}
	repo.tasks[task.ID] = task

	w := newTestWorker(repo, nuc)
	w.processTask(w.ctx, task)

	// Verify UpdateStatus was called with PROCESSING
	if len(repo.updateStatusCalls) == 0 {
		t.Fatal("expected UpdateStatus to be called")
	}
	if repo.updateStatusCalls[0].Status != domain.StatusProcessing {
		t.Errorf("expected status PROCESSING, got %s", repo.updateStatusCalls[0].Status)
	}

	// Verify MarkSuccess was called
	if len(repo.markSuccessCalls) != 1 {
		t.Fatalf("expected 1 MarkSuccess call, got %d", len(repo.markSuccessCalls))
	}
	if repo.markSuccessCalls[0] != task.ID {
		t.Errorf("MarkSuccess called with ID %d, want %d", repo.markSuccessCalls[0], task.ID)
	}

	// Verify AddUserViaAgent was called with correct args
	if len(nuc.addUserCalls) != 1 {
		t.Fatalf("expected 1 AddUserViaAgent call, got %d", len(nuc.addUserCalls))
	}
	call := nuc.addUserCalls[0]
	if call.NodeID != 1 {
		t.Errorf("AddUserViaAgent node ID = %d, want 1", call.NodeID)
	}
	if call.InboundTag != "vless-in" {
		t.Errorf("AddUserViaAgent inboundTag = %q, want %q", call.InboundTag, "vless-in")
	}
	if call.Email != "user@test.com" {
		t.Errorf("AddUserViaAgent email = %q, want %q", call.Email, "user@test.com")
	}
	if call.UUID != "abc-123" {
		t.Errorf("AddUserViaAgent uuid = %q, want %q", call.UUID, "abc-123")
	}

	// Verify no failure calls
	if len(repo.markFailedCalls) != 0 {
		t.Errorf("expected 0 MarkFailed calls, got %d", len(repo.markFailedCalls))
	}
}

// A node out of service gets no users; the push that puts it back brings them.
func TestProcessTask_AddUser_NodeOutOfService(t *testing.T) {
	repo := newMockProvisioningRepo()
	nuc := newMockNodeUsecase()
	nuc.nodes[1] = &nodeDomain.Node{ID: 1, Name: "test-node", IP: "1.2.3.4", IsActive: false}

	task := &domain.ProvisioningTask{
		ID: 4, NodeID: 1, Type: domain.TypeAddUser, Status: domain.StatusPending,
		InboundTag: "vless-in", UserEmail: "user@test.com", UserUUID: "abc-123", Protocol: "vless",
	}
	repo.tasks[task.ID] = task

	w := newTestWorker(repo, nuc)
	w.processTask(w.ctx, task)

	if len(nuc.addUserCalls) != 0 {
		t.Fatalf("AddUserViaAgent called %d times on a node out of service", len(nuc.addUserCalls))
	}
	if len(repo.markSuccessCalls) != 1 {
		t.Fatalf("expected the task to finish, got %d MarkSuccess calls", len(repo.markSuccessCalls))
	}
}

// TestProcessTask_AddUser_AlreadyExists verifies idempotent handling:
// when AddUserViaAgent returns "already exists", the task is still completed.
func TestProcessTask_AddUser_AlreadyExists(t *testing.T) {
	repo := newMockProvisioningRepo()
	nuc := newMockNodeUsecase()

	nuc.nodes[1] = &nodeDomain.Node{ID: 1, Name: "test-node", IP: "1.2.3.4", IsActive: true}
	nuc.addUserErr = fmt.Errorf("user already exists on this inbound")

	task := &domain.ProvisioningTask{
		ID:         2,
		NodeID:     1,
		Type:       domain.TypeAddUser,
		Status:     domain.StatusPending,
		InboundTag: "vless-in",
		UserEmail:  "user@test.com",
		UserUUID:   "abc-123",
		Protocol:   "vless",
	}
	repo.tasks[task.ID] = task

	w := newTestWorker(repo, nuc)
	w.processTask(w.ctx, task)

	// "already exists" should be treated as success
	if len(repo.markSuccessCalls) != 1 {
		t.Fatalf("expected 1 MarkSuccess call (idempotent), got %d", len(repo.markSuccessCalls))
	}
	if len(repo.markFailedCalls) != 0 {
		t.Errorf("expected 0 MarkFailed calls, got %d", len(repo.markFailedCalls))
	}
}

// TestProcessTask_AddUser_Failure verifies that when AddUserViaAgent returns
// a non-idempotent error, the task is marked failed with the error message.
func TestProcessTask_AddUser_Failure(t *testing.T) {
	repo := newMockProvisioningRepo()
	nuc := newMockNodeUsecase()

	nuc.nodes[1] = &nodeDomain.Node{ID: 1, Name: "test-node", IP: "1.2.3.4", IsActive: true}
	nuc.addUserErr = fmt.Errorf("connection refused")

	task := &domain.ProvisioningTask{
		ID:         3,
		NodeID:     1,
		Type:       domain.TypeAddUser,
		Status:     domain.StatusPending,
		InboundTag: "vless-in",
		UserEmail:  "user@test.com",
		UserUUID:   "abc-123",
		Protocol:   "vless",
	}
	repo.tasks[task.ID] = task

	w := newTestWorker(repo, nuc)
	w.processTask(w.ctx, task)

	// Should NOT be marked as success
	if len(repo.markSuccessCalls) != 0 {
		t.Errorf("expected 0 MarkSuccess calls, got %d", len(repo.markSuccessCalls))
	}

	// Should be marked as failed
	if len(repo.markFailedCalls) != 1 {
		t.Fatalf("expected 1 MarkFailed call, got %d", len(repo.markFailedCalls))
	}
	fc := repo.markFailedCalls[0]
	if fc.ID != task.ID {
		t.Errorf("MarkFailed ID = %d, want %d", fc.ID, task.ID)
	}
	if fc.ErrStr != "connection refused" {
		t.Errorf("MarkFailed errStr = %q, want %q", fc.ErrStr, "connection refused")
	}
	if fc.IsDead {
		t.Error("task should not be marked DEAD on first failure (RetryCount=0)")
	}
}

// TestHandleFailure_ExponentialBackoff verifies that the exponential backoff
// calculation is correct: 10s * 2^RetryCount.
func TestHandleFailure_ExponentialBackoff(t *testing.T) {
	repo := newMockProvisioningRepo()
	task := &domain.ProvisioningTask{
		ID:         1,
		RetryCount: 3,
		Status:     domain.StatusProcessing,
	}
	repo.tasks[1] = task

	w := newTestWorker(repo, nil)
	before := time.Now()
	w.handleFailure(w.ctx, task, fmt.Errorf("timeout"))

	// Expected backoff: 10s * 2^3 = 80s
	expectedBackoff := math.Pow(2, 3) * DefaultBaseBackoff.Seconds()
	expectedRetry := before.Add(time.Duration(expectedBackoff) * time.Second)

	// Allow 2 second tolerance
	if task.NextRetryAt.Before(expectedRetry.Add(-2*time.Second)) || task.NextRetryAt.After(expectedRetry.Add(2*time.Second)) {
		t.Errorf("backoff wrong: expected ~%v, got %v", expectedRetry, task.NextRetryAt)
	}

	// Verify MarkFailed was called with correct parameters
	if len(repo.markFailedCalls) != 1 {
		t.Fatalf("expected 1 MarkFailed call, got %d", len(repo.markFailedCalls))
	}
	fc := repo.markFailedCalls[0]
	if fc.IsDead {
		t.Error("task with RetryCount=3 should not be DEAD")
	}
	if fc.ErrStr != "timeout" {
		t.Errorf("MarkFailed errStr = %q, want %q", fc.ErrStr, "timeout")
	}
}

// TestHandleFailure_MarksDeadAfterMaxRetries verifies that a task with
// RetryCount >= MaxRetries (10) is marked as DEAD.
func TestHandleFailure_MarksDeadAfterMaxRetries(t *testing.T) {
	repo := newMockProvisioningRepo()
	task := &domain.ProvisioningTask{
		ID:         1,
		RetryCount: DefaultMaxRetries, // 10 — at the limit
		Status:     domain.StatusProcessing,
	}
	repo.tasks[1] = task

	w := newTestWorker(repo, nil)
	w.handleFailure(w.ctx, task, fmt.Errorf("persistent failure"))

	if len(repo.markFailedCalls) != 1 {
		t.Fatalf("expected 1 MarkFailed call, got %d", len(repo.markFailedCalls))
	}
	fc := repo.markFailedCalls[0]
	if !fc.IsDead {
		t.Error("task with RetryCount >= MaxRetries should be marked DEAD")
	}

	// Also verify the task object was updated by the mock
	if task.Status != domain.StatusDead {
		t.Errorf("task status = %s, want %s", task.Status, domain.StatusDead)
	}
}

// TestProcessTask_NodeNotFound_MarkedAsSuccess documents current behavior:
// when the target node is not found, the task is marked as success to clear the queue.
func TestProcessTask_NodeNotFound_MarkedAsSuccess(t *testing.T) {
	repo := newMockProvisioningRepo()
	nuc := newMockNodeUsecase()
	// Node 999 does NOT exist in nuc.nodes — GetNode will return ErrNodeNotFound

	task := &domain.ProvisioningTask{
		ID:         4,
		NodeID:     999,
		Type:       domain.TypeAddUser,
		Status:     domain.StatusPending,
		InboundTag: "vless-in",
		UserEmail:  "user@test.com",
		UserUUID:   "abc-123",
		Protocol:   "vless",
	}
	repo.tasks[task.ID] = task

	w := newTestWorker(repo, nuc)
	w.processTask(w.ctx, task)

	// Node not found -> addUserToXray returns nil -> MarkSuccess
	if len(repo.markSuccessCalls) != 1 {
		t.Fatalf("expected 1 MarkSuccess call (node not found -> success), got %d", len(repo.markSuccessCalls))
	}
	if len(repo.markFailedCalls) != 0 {
		t.Errorf("expected 0 MarkFailed calls, got %d", len(repo.markFailedCalls))
	}

	// AddUserViaAgent should NOT have been called
	if len(nuc.addUserCalls) != 0 {
		t.Errorf("expected 0 AddUserViaAgent calls when node not found, got %d", len(nuc.addUserCalls))
	}
}

// TestProcessBatch_ProcessesMultipleTasks verifies that processBatch fetches
// pending tasks and processes all of them to completion.
func TestProcessBatch_ProcessesMultipleTasks(t *testing.T) {
	repo := newMockProvisioningRepo()
	nuc := newMockNodeUsecase()

	nuc.nodes[1] = &nodeDomain.Node{ID: 1, Name: "node-1", IP: "1.2.3.4", IsActive: true}

	tasks := []*domain.ProvisioningTask{
		{
			ID:         10,
			NodeID:     1,
			Type:       domain.TypeAddUser,
			Status:     domain.StatusPending,
			InboundTag: "vless-in",
			UserEmail:  "user1@test.com",
			UserUUID:   "uuid-1",
			Protocol:   "vless",
		},
		{
			ID:         11,
			NodeID:     1,
			Type:       domain.TypeAddUser,
			Status:     domain.StatusPending,
			InboundTag: "vless-in",
			UserEmail:  "user2@test.com",
			UserUUID:   "uuid-2",
			Protocol:   "vless",
		},
		{
			ID:         12,
			NodeID:     1,
			Type:       domain.TypeAddUser,
			Status:     domain.StatusPending,
			InboundTag: "vmess-in",
			UserEmail:  "user3@test.com",
			UserUUID:   "uuid-3",
			Protocol:   "vmess",
		},
	}

	// Store tasks in the repo and set them as the FetchPending result
	for _, task := range tasks {
		repo.tasks[task.ID] = task
	}
	repo.fetchPendingResult = tasks

	w := newTestWorker(repo, nuc)
	w.processBatch()

	// All 3 tasks should be marked as success
	if len(repo.markSuccessCalls) != 3 {
		t.Fatalf("expected 3 MarkSuccess calls, got %d", len(repo.markSuccessCalls))
	}

	// All 3 should have been marked PROCESSING first
	if len(repo.updateStatusCalls) != 3 {
		t.Fatalf("expected 3 UpdateStatus calls, got %d", len(repo.updateStatusCalls))
	}
	for i, call := range repo.updateStatusCalls {
		if call.Status != domain.StatusProcessing {
			t.Errorf("UpdateStatus[%d] status = %s, want PROCESSING", i, call.Status)
		}
	}

	// AddUserViaAgent should have been called 3 times
	if len(nuc.addUserCalls) != 3 {
		t.Fatalf("expected 3 AddUserViaAgent calls, got %d", len(nuc.addUserCalls))
	}

	// Verify all task IDs were processed
	successIDs := make(map[uint]bool)
	for _, id := range repo.markSuccessCalls {
		successIDs[id] = true
	}
	for _, task := range tasks {
		if !successIDs[task.ID] {
			t.Errorf("task %d was not marked as success", task.ID)
		}
	}
}

// No flow is an answer too: somebody without a subscription has none in their
// link, whatever the connection says.
func TestProcessTask_AddUser_WithoutAFlow(t *testing.T) {
	repo := newMockProvisioningRepo()
	nuc := newMockNodeUsecase()
	nuc.nodes[1] = &nodeDomain.Node{ID: 1, IsActive: true, Inbounds: []nodeDomain.Inbound{
		{Tag: "vless-in", Protocol: "vless", VLESSSettings: &nodeDomain.VLESSSettings{Flow: "xtls-rprx-vision"}},
	}}
	task := &domain.ProvisioningTask{ID: 9, NodeID: 1, Type: domain.TypeAddUser, InboundTag: "vless-in", UserEmail: "friend", UserUUID: "u", Protocol: "vless"}
	repo.tasks[task.ID] = task
	w := newTestWorker(repo, nuc)
	w.processTask(w.ctx, task)
	if len(nuc.addUserCalls) != 1 || nuc.addUserCalls[0].Flow != "" {
		t.Fatalf("%+v, want no flow", nuc.addUserCalls)
	}
}

// Adds and removes have a short limit of their own, which a longer one here
// would replace. Only a push, many calls in one, needs ours.
func TestAPushHasATimeLimit(t *testing.T) {
	for _, kind := range []domain.TaskType{domain.TypeAddUser, domain.TypeRemoveUser} {
		synctest.Test(t, func(t *testing.T) {
			repo, nuc := newMockProvisioningRepo(), newMockNodeUsecase()
			nuc.pushHangs = true
			nuc.addUserErr, nuc.removeUserErr = errors.New("unsupported protocol"), errors.New("unsupported protocol")
			nuc.nodes[1] = &nodeDomain.Node{ID: 1, IsActive: true}
			w := newTestWorker(repo, nuc)
			defer w.cancel()
			start := time.Now()
			w.processTask(w.ctx, &domain.ProvisioningTask{ID: 9, NodeID: 1, Type: kind, Protocol: "hysteria2"})
			if took := time.Since(start); took != time.Minute || len(repo.markFailedCalls) != 1 {
				t.Errorf("%s: gave up after %v, failed %+v", kind, took, repo.markFailedCalls)
			}
			if nuc.limited != 0 || len(nuc.addUserCalls)+len(nuc.removeUserCalls) != 1 {
				t.Errorf("%s: %d calls lost their own limit", kind, nuc.limited)
			}
		})
	}
}

// Pausing takes a person out of the running Xray, not out of its config file. For
// Shadowsocks the push that brings them back then changes nothing and is skipped.
func TestAPausedShadowsocksPersonComesBack(t *testing.T) {
	for _, c := range []struct {
		name     string
		running  []*pb.UserInfo
		listErr  error
		restarts int
	}{
		{"still out after the push", []*pb.UserInfo{{Email: "ali"}}, nil, 1},
		{"in after the push", []*pb.UserInfo{{Email: "ali"}, {Email: "Sara"}}, nil, 0},
		{"Xray is stopped", nil, errors.New("connection refused"), 0},
	} {
		repo, nuc := newMockProvisioningRepo(), newMockNodeUsecase()
		nuc.nodes[1] = &nodeDomain.Node{ID: 1, IsActive: true}
		nuc.addUserErr, nuc.running, nuc.listErr = errors.New("unsupported protocol: shadowsocks"), c.running, c.listErr
		w := newTestWorker(repo, nuc)
		w.processTask(w.ctx, &domain.ProvisioningTask{ID: 9, NodeID: 1, Type: domain.TypeAddUser, InboundTag: "ss-in", UserEmail: "sara", Protocol: "shadowsocks"})
		w.cancel()
		if nuc.pushes != 1 || nuc.restarts != c.restarts || len(repo.markFailedCalls) != 0 {
			t.Errorf("%s: %d pushes, %d restarts, want 1 and %d; failed %+v", c.name, nuc.pushes, nuc.restarts, c.restarts, repo.markFailedCalls)
		}
	}
}

// Some Shadowsocks methods have one person only, whom Xray can't remove while it runs.
func TestAPersonXrayCannotRemoveIsPushedOut(t *testing.T) {
	repo, nuc := newMockProvisioningRepo(), newMockNodeUsecase()
	nuc.nodes[1] = &nodeDomain.Node{ID: 1, IsActive: true}
	nuc.removeUserErr = errors.New("remove user: proxy is not a UserManager")
	w := newTestWorker(repo, nuc)
	defer w.cancel()
	w.processTask(w.ctx, &domain.ProvisioningTask{ID: 9, NodeID: 1, Type: domain.TypeRemoveUser, InboundTag: "ss-in", UserEmail: "sara", Protocol: "shadowsocks"})
	if nuc.pushes != 1 || len(repo.markFailedCalls) != 0 {
		t.Errorf("%d pushes, failed %+v", nuc.pushes, repo.markFailedCalls)
	}
}

// A removal that failed for a while can come after the person is back. It still
// has to run, the server may have an old key of theirs, but then they are added again.
func TestALateRemovalTakesNobodyOff(t *testing.T) {
	const active, expired = accountDomain.AccountStatusActive, accountDomain.AccountStatusExpired
	add := func(account uint, tag string, status domain.TaskStatus) *domain.ProvisioningTask {
		return &domain.ProvisioningTask{AccountID: account, NodeID: 1, Type: domain.TypeAddUser, Status: status, InboundTag: tag, UserEmail: "sara", UserUUID: "new", Protocol: "vless"}
	}
	for _, c := range []struct {
		name     string
		status   accountDomain.AccountStatus
		later    []*domain.ProvisioningTask // than the removal
		again    bool
		protocol string
	}{
		{"nothing since", active, nil, false, ""},
		{"back since", active, []*domain.ProvisioningTask{add(1, "in", domain.StatusCompleted)}, true, ""},
		{"back as a new account", active, []*domain.ProvisioningTask{add(2, "in", domain.StatusCompleted)}, true, ""},
		{"back on another connection", active, []*domain.ProvisioningTask{add(1, "other", domain.StatusCompleted)}, false, ""},
		{"back, and out of time since", expired, []*domain.ProvisioningTask{add(1, "in", domain.StatusCompleted)}, false, ""},
		{"an add that is still to come", active, []*domain.ProvisioningTask{add(1, "in", domain.StatusFailed)}, false, ""},
		{"back since, on Shadowsocks", active, []*domain.ProvisioningTask{add(1, "in", domain.StatusCompleted)}, true, "shadowsocks"},
	} {
		db, err := gorm.Open(sqlite.Open(filepath.Join(t.TempDir(), "panel.db")), &gorm.Config{DisableForeignKeyConstraintWhenMigrating: true})
		if err != nil {
			t.Fatal(err)
		}
		if err := db.AutoMigrate(&accountDomain.Account{}, &domain.ProvisioningTask{}); err != nil {
			t.Fatal(err)
		}
		rows := []any{
			&accountDomain.Account{InboundID: 1, Email: "sara", UUID: "new", Status: c.status}, &accountDomain.Account{InboundID: 2, Email: "sara", UUID: "new", Status: c.status},
			&domain.ProvisioningTask{AccountID: 1, NodeID: 1, Type: domain.TypeRemoveUser, Status: domain.StatusFailed, InboundTag: "in", UserEmail: "sara", Protocol: cmp.Or(c.protocol, "vless"), RetryCount: 3},
		}
		for _, task := range c.later {
			task.NextRetryAt = time.Now().Add(time.Hour)
			rows = append(rows, task)
		}
		for _, row := range rows {
			if err := db.Create(row).Error; err != nil {
				t.Fatal(err)
			}
		}
		nuc := newMockNodeUsecase()
		nuc.nodes[1] = &nodeDomain.Node{ID: 1, IsActive: true}
		w := NewWorker(repository.NewProvisioningRepository(db), nuc)
		w.ctx, w.cancel = context.WithCancel(t.Context())
		for range 3 {
			w.processBatch()
		}
		w.cancel()
		if len(nuc.removeUserCalls) != 1 {
			t.Errorf("%s: %d removals", c.name, len(nuc.removeUserCalls))
		}
		if (len(nuc.addUserCalls) == 1) != c.again || len(nuc.addUserCalls) > 1 {
			t.Errorf("%s: added %+v, want %v", c.name, nuc.addUserCalls, c.again)
		}
	}
}

// What an older panel left in the queue is put right before any of it runs.
func TestTheQueueWaitsForWhatComesFirst(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		repo, nuc := newMockProvisioningRepo(), newMockNodeUsecase()
		nuc.nodes[1] = &nodeDomain.Node{ID: 1, IsActive: true}
		repo.fetchPendingResult = []*domain.ProvisioningTask{{ID: 9, NodeID: 1, Type: domain.TypeAddUser, Protocol: "vless"}}
		w := NewWorker(repo, nuc)
		w.Start(func(ctx context.Context) {
			select {
			case <-time.After(time.Minute):
			case <-ctx.Done():
			}
		})
		time.Sleep(time.Minute)
		synctest.Wait()
		if nuc.adds() != 0 {
			t.Fatal("a task ran too early")
		}
		time.Sleep(DefaultTickerInterval)
		synctest.Wait()
		if n := nuc.adds(); n != 1 {
			t.Fatalf("%d tasks ran", n)
		}
		w.Stop()
	})
}
