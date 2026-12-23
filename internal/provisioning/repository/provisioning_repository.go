package repository

import (
	"context"
	"time"

	"github.com/nasnet-community/nasnet-panel-linux/internal/provisioning/domain"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/database"
	"gorm.io/gorm"
)

type ProvisioningRepository interface {
	// Enqueue adds a new task to the queue
	Enqueue(ctx context.Context, task *domain.ProvisioningTask) error

	// FetchPending gets tasks that are ready to be processed (Pending/Failed + Time)
	FetchPending(ctx context.Context, limit int) ([]*domain.ProvisioningTask, error)

	// UpdateStatus updates the status of a task (e.g. to PROCESSING)
	UpdateStatus(ctx context.Context, id uint, status domain.TaskStatus) error

	// MarkSuccess marks a task as completed
	MarkSuccess(ctx context.Context, id uint) error

	// AddAgain repeats the add of somebody who came back before this removal got
	// through, and so was taken off by it
	AddAgain(ctx context.Context, removal *domain.ProvisioningTask) error

	// MarkFailed increments retry count, updates error message, and sets next retry time
	MarkFailed(ctx context.Context, id uint, errStr string, nextRetry time.Time, isDead bool) error

	// CountPending returns the number of tasks waiting
	CountPending(ctx context.Context) (int64, error)

	// ToldAnotherFlow are the active accounts on a connection whose server the
	// queue last gave another VLESS flow than this. waiting counts those it still
	// has an add for. An account without a subscription has a flow of its own
	ToldAnotherFlow(ctx context.Context, inboundID uint, flow string) (ids []uint, waiting int, err error)

	// LastAdds is how the newest add of each of these accounts went
	LastAdds(ctx context.Context, accountIDs []uint) ([]domain.TaskStatus, error)

	// WaitingInbounds are the connections the queue still has to add somebody to
	WaitingInbounds(ctx context.Context) ([]uint, error)

	// CorrectWaiting puts a connection's VLESS flow in its adds that didn't run yet
	CorrectWaiting(ctx context.Context, inboundID uint, flow string) error

	// HasUnfinished says if the queue still has work for a subscription's accounts
	HasUnfinished(ctx context.Context, subscriptionID uint) (bool, error)

	// CancelTasksForNode marks all pending/processing/failed tasks for a node as DEAD/COMPLETED
	CancelTasksForNode(ctx context.Context, nodeID uint) error

	// CleanupCompletedTasks removes completed/dead tasks older than the specified days
	CleanupCompletedTasks(ctx context.Context, olderThanDays int) (int64, error)
}

type provisioningRepository struct {
	db *gorm.DB
}

func NewProvisioningRepository(db *gorm.DB) ProvisioningRepository {
	return &provisioningRepository{db: db}
}

func (r *provisioningRepository) Enqueue(ctx context.Context, task *domain.ProvisioningTask) error {
	// Default NextRetryAt to now if not set
	if task.NextRetryAt.IsZero() {
		task.NextRetryAt = time.Now()
	}
	db := database.GetExecutor(r.db, ctx)
	if task.Type == domain.TypeRemoveUser {
		// An add that keeps failing would put them back afterwards.
		err := db.Model(&domain.ProvisioningTask{}).
			Where("account_id = ? AND node_id = ? AND inbound_tag = ? AND user_email = ?", task.AccountID, task.NodeID, task.InboundTag, task.UserEmail).
			Where("type = ? AND status IN ?", domain.TypeAddUser, []domain.TaskStatus{domain.StatusPending, domain.StatusProcessing, domain.StatusFailed}).
			Updates(map[string]interface{}{"status": domain.StatusDead, "last_error": "Removed before this could run"}).Error
		if err != nil {
			return err
		}
	}
	return db.Create(task).Error
}

func (r *provisioningRepository) FetchPending(ctx context.Context, limit int) ([]*domain.ProvisioningTask, error) {
	var tasks []*domain.ProvisioningTask

	// Fetch tasks that are PENDING or FAILED (retries), where NextRetryAt is in the past
	err := r.db.WithContext(ctx).
		Where("status IN ? AND next_retry_at <= ?", []domain.TaskStatus{domain.StatusPending, domain.StatusFailed}, time.Now()).
		Order("next_retry_at ASC").
		Limit(limit).
		Find(&tasks).Error

	return tasks, err
}

func (r *provisioningRepository) UpdateStatus(ctx context.Context, id uint, status domain.TaskStatus) error {
	return r.db.WithContext(ctx).
		Model(&domain.ProvisioningTask{}).
		Where("id = ? AND status <> ?", id, domain.StatusDead).
		Update("status", status).Error
}

func (r *provisioningRepository) MarkSuccess(ctx context.Context, id uint) error {
	return r.db.WithContext(ctx).
		Model(&domain.ProvisioningTask{}).
		Where("id = ?", id).
		Updates(map[string]interface{}{
			"status":     domain.StatusCompleted,
			"last_error": "", // Clear error on success
		}).Error
}

func (r *provisioningRepository) AddAgain(ctx context.Context, removal *domain.ProvisioningTask) error {
	// By email, as the server knows them: the account may be a new one.
	newest := r.db.Model(&domain.ProvisioningTask{}).Select("MAX(id)").
		Where("node_id = ? AND inbound_tag = ? AND user_email = ?", removal.NodeID, removal.InboundTag, removal.UserEmail)
	active := r.db.Table("accounts").Select("id").Where("status = 'active' AND deleted_at IS NULL")
	return r.db.WithContext(ctx).
		Model(&domain.ProvisioningTask{}).
		Where("id = (?) AND type = ? AND status = ? AND account_id IN (?)", newest, domain.TypeAddUser, domain.StatusCompleted, active).
		Updates(map[string]interface{}{"status": domain.StatusPending, "next_retry_at": time.Now(), "retry_count": 0}).Error
}

func (r *provisioningRepository) MarkFailed(ctx context.Context, id uint, errStr string, nextRetry time.Time, isDead bool) error {
	updates := map[string]interface{}{
		"last_error":    errStr,
		"next_retry_at": nextRetry,
		"retry_count":   gorm.Expr("retry_count + ?", 1),
	}

	if isDead {
		updates["status"] = domain.StatusDead
	} else {
		updates["status"] = domain.StatusFailed
	}

	// One cancelled while it ran stays cancelled.
	return r.db.WithContext(ctx).
		Model(&domain.ProvisioningTask{}).
		Where("id = ? AND status <> ?", id, domain.StatusDead).
		Updates(updates).Error
}

func (r *provisioningRepository) CountPending(ctx context.Context) (int64, error) {
	var count int64
	err := r.db.WithContext(ctx).
		Model(&domain.ProvisioningTask{}).
		Where("status IN ?", []domain.TaskStatus{domain.StatusPending, domain.StatusFailed}).
		Count(&count).Error
	return count, err
}

// waitingAdds are the adds that didn't run yet, or failed and will run again.
var waitingAdds = []domain.TaskStatus{domain.StatusPending, domain.StatusFailed}

func (r *provisioningRepository) ToldAnotherFlow(ctx context.Context, inboundID uint, flow string) ([]uint, int, error) {
	var rows []struct {
		ID      uint
		Waiting bool
	}
	// Cleaned-up tasks count too: the server still has what they gave it.
	err := r.db.WithContext(ctx).Raw(`
		SELECT a.id, EXISTS (
			SELECT 1 FROM provisioning_tasks w WHERE w.account_id = a.id AND w.type = ? AND w.status IN ? AND w.deleted_at IS NULL
		) AS waiting
		FROM accounts a
		JOIN provisioning_tasks t ON t.id = (
			SELECT MAX(d.id) FROM provisioning_tasks d WHERE d.account_id = a.id AND d.type = ? AND d.status = ?
		)
		WHERE a.inbound_id = ? AND a.status = 'active' AND a.deleted_at IS NULL
			AND COALESCE(t.user_flow, '') <> CASE WHEN a.subscription_id IS NULL THEN COALESCE(a.flow, '') ELSE ? END
		ORDER BY a.id`,
		domain.TypeAddUser, waitingAdds, domain.TypeAddUser, domain.StatusCompleted, inboundID, flow).Scan(&rows).Error
	var ids []uint
	waiting := 0
	for _, row := range rows {
		if row.Waiting {
			waiting++
			continue
		}
		ids = append(ids, row.ID)
	}
	return ids, waiting, err
}

func (r *provisioningRepository) LastAdds(ctx context.Context, accountIDs []uint) ([]domain.TaskStatus, error) {
	last := r.db.Model(&domain.ProvisioningTask{}).Select("MAX(id)").
		Where("type = ? AND account_id IN ?", domain.TypeAddUser, accountIDs).Group("account_id")
	var out []domain.TaskStatus
	err := r.db.WithContext(ctx).Model(&domain.ProvisioningTask{}).Where("id IN (?)", last).Pluck("status", &out).Error
	return out, err
}

func (r *provisioningRepository) WaitingInbounds(ctx context.Context) ([]uint, error) {
	accounts := r.db.Model(&domain.ProvisioningTask{}).Select("account_id").
		Where("type = ? AND status IN ?", domain.TypeAddUser, waitingAdds)
	var out []uint
	err := r.db.WithContext(ctx).Table("accounts").Where("id IN (?)", accounts).Distinct().Pluck("inbound_id", &out).Error
	return out, err
}

func (r *provisioningRepository) CorrectWaiting(ctx context.Context, inboundID uint, flow string) error {
	return r.db.WithContext(ctx).
		Model(&domain.ProvisioningTask{}).
		Where("type = ? AND status IN ?", domain.TypeAddUser, waitingAdds).
		Where("account_id IN (?)", r.db.Table("accounts").Select("id").Where("inbound_id = ?", inboundID)).
		Update("user_flow", gorm.Expr("(SELECT CASE WHEN a.subscription_id IS NULL THEN COALESCE(a.flow, '') ELSE ? END FROM accounts a WHERE a.id = provisioning_tasks.account_id)", flow)).Error
}

func (r *provisioningRepository) HasUnfinished(ctx context.Context, subscriptionID uint) (bool, error) {
	var n int64
	err := r.db.WithContext(ctx).
		Model(&domain.ProvisioningTask{}).
		Where("account_id IN (?)", r.db.Table("accounts").Select("id").Where("subscription_id = ?", subscriptionID)).
		Where("status IN ?", []domain.TaskStatus{domain.StatusPending, domain.StatusProcessing, domain.StatusFailed}).
		Count(&n).Error
	return n > 0, err
}

func (r *provisioningRepository) CancelTasksForNode(ctx context.Context, nodeID uint) error {
	// Mark all incomplete tasks for this node as DEAD to stop processing
	return r.db.WithContext(ctx).
		Model(&domain.ProvisioningTask{}).
		Where("node_id = ? AND status IN ?", nodeID, []domain.TaskStatus{domain.StatusPending, domain.StatusProcessing, domain.StatusFailed}).
		Updates(map[string]interface{}{
			"status":     domain.StatusDead,
			"last_error": "Task cancelled due to node deletion",
		}).Error
}

func (r *provisioningRepository) CleanupCompletedTasks(ctx context.Context, olderThanDays int) (int64, error) {
	cutoff := time.Now().AddDate(0, 0, -olderThanDays)
	result := r.db.WithContext(ctx).
		Where("status IN ? AND created_at < ?", []domain.TaskStatus{domain.StatusCompleted, domain.StatusDead}, cutoff).
		Delete(&domain.ProvisioningTask{})
	return result.RowsAffected, result.Error
}
