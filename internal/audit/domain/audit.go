package domain

import (
	"context"
	"time"
)

// AuditAction constants for all admin operations
type AuditAction string

const (
	// User actions
	AuditUserBan         AuditAction = "user.ban"
	AuditUserUnban       AuditAction = "user.unban"
	AuditUserToggleAdmin AuditAction = "user.toggle_admin"
	AuditUserUpdateNotes AuditAction = "user.update_notes"

	// Subscription actions
	AuditSubExtend     AuditAction = "subscription.extend"
	AuditSubRevoke     AuditAction = "subscription.revoke"
	AuditSubPause      AuditAction = "subscription.pause"
	AuditSubResume     AuditAction = "subscription.resume"
	AuditSubSetData    AuditAction = "subscription.set_data"
	AuditSubAddData    AuditAction = "subscription.add_data"
	AuditSubResetData  AuditAction = "subscription.reset_data"
	AuditSubSetExpiry  AuditAction = "subscription.set_expiry"
	AuditSubRegenKey   AuditAction = "subscription.regen_key"
	AuditSubRename     AuditAction = "subscription.rename"
	AuditSubDelete     AuditAction = "subscription.delete"
	AuditSubBulk       AuditAction = "subscription.bulk"
	AuditSubSetDataLim AuditAction = "subscription.set_data_limit"

	// Device limit changes on one subscription.
	AuditSubSetMaxDevices AuditAction = "subscription.set_max_devices"

	// AuditSubViewAccessHistory: admin requested per-subscription request log.
	// Logged because access-history reveals destinations the user contacted —
	// admins should be accountable for these queries.
	AuditSubViewAccessHistory      AuditAction = "subscription.view_access_history"
	AuditSubSearchAccessHistory    AuditAction = "subscription.search_access_history"
	AuditAccessHistoryGlobalSearch AuditAction = "access_history.global_search"

	// Node actions
	AuditNodeCreate AuditAction = "node.create"
	AuditNodeUpdate AuditAction = "node.update"
	AuditNodeDelete AuditAction = "node.delete"
	AuditNodeWipe   AuditAction = "node.wipe"
	AuditNodeNuke   AuditAction = "node.nuke"

	// Xray binary actions
	AuditXrayBinaryUpload AuditAction = "xray.binary_upload"
	AuditXrayBinaryDelete AuditAction = "xray.binary_delete"

	// Settings actions
	AuditSettingsUpdate AuditAction = "settings.update"
	// The panel's self-signed HTTPS certificate was created, renewed or regenerated.
	AuditPanelCertificate AuditAction = "settings.https_certificate"
	AuditPasswordChange   AuditAction = "auth.password_change"
	AuditAdminLogin       AuditAction = "auth.admin_login"

	// Data management
	AuditDataExport AuditAction = "data.export"
	AuditDataBackup AuditAction = "data.backup"

	// Backup & Restore actions
	AuditBackupDelete    AuditAction = "backup.delete"
	AuditBackupDownload  AuditAction = "backup.download"
	AuditRestoreStart    AuditAction = "restore.start"
	AuditRestoreComplete AuditAction = "restore.complete"
	AuditRestoreFailed   AuditAction = "restore.failed"

	// Database management
	AuditDatabaseCleanup  AuditAction = "database.cleanup"
	AuditRetentionCleanup AuditAction = "retention.cleanup"

	// Server management
	AuditServerRestart AuditAction = "server.restart"

	// Panel updates
	AuditPanelUpdate         AuditAction = "panel.update"
	AuditPanelRollback       AuditAction = "panel.rollback"
	AuditPanelUpdateSchedule AuditAction = "panel.update_schedule"
	AuditPanelUpdateCancel   AuditAction = "panel.update_cancel"
	AuditPanelUpdateUpload   AuditAction = "panel.update_upload"

	// Setup wizard and panel mode
	AuditSetupMode    AuditAction = "setup.mode"
	AuditSetupApplied AuditAction = "setup.applied"
	AuditSetupSkipped AuditAction = "setup.skipped"
	// A port in this server's firewall, for one connection or tunnel
	AuditSetupOpenPort AuditAction = "setup.open_port"
	// The home Wi-Fi password was shown
	AuditNetworkViewWifiPassword AuditAction = "network.view_wifi_password"
)

// Actor is who asked for something. The panel does the rest by itself.
type Actor struct {
	ID        uint
	Name      string
	IP        string
	RequestID string
}

type actorKey struct{}

// WithActor lets whatever happens on ctx be logged under their name.
func WithActor(ctx context.Context, a Actor) context.Context {
	return context.WithValue(ctx, actorKey{}, a)
}

func ActorFrom(ctx context.Context) Actor {
	a, _ := ctx.Value(actorKey{}).(Actor)
	return a
}

// AuditLog represents an audit log entry
type AuditLog struct {
	ID         uint      `gorm:"primaryKey" json:"id"`
	Action     string    `gorm:"size:100;index" json:"action"`
	ActorID    uint      `gorm:"index" json:"actor_id"`
	ActorName  string    `gorm:"size:255" json:"actor_name"`
	EntityType string    `gorm:"size:50;index" json:"entity_type"`
	EntityID   uint      `gorm:"index" json:"entity_id"`
	OldValues  string    `gorm:"type:text" json:"old_values,omitempty"`
	NewValues  string    `gorm:"type:text" json:"new_values,omitempty"`
	IPAddress  string    `gorm:"size:45" json:"ip_address"`
	RequestID  string    `gorm:"size:36;index" json:"request_id"`
	Source     string    `gorm:"size:20" json:"source"`
	CreatedAt  time.Time `gorm:"index" json:"created_at"`
}

func (AuditLog) TableName() string {
	return "audit_logs"
}

// AuditListFilters holds filtering parameters for listing audit logs
type AuditListFilters struct {
	Action     string
	ActorID    uint
	ActorName  string
	EntityType string
	EntityID   uint
	EntityIDs  []uint // matches any of these; combined with EntityType
	DateFrom   *time.Time
	DateTo     *time.Time
	Offset     int
	Limit      int

	// Actions keeps only these actions; ExcludeActions drops them.
	Actions        []string
	ExcludeActions []string
}

// AuditLogRepository defines the repository interface
type AuditLogRepository interface {
	Create(ctx context.Context, entry *AuditLog) error
	List(ctx context.Context, filters AuditListFilters) ([]*AuditLog, int64, error)
	CleanupOlderThan(ctx context.Context, days int) (int64, error)
}

// AuditLogUsecase defines the usecase interface
type AuditLogUsecase interface {
	Log(ctx context.Context, entry *AuditLog)
	List(ctx context.Context, filters AuditListFilters) ([]*AuditLog, int64, error)
	Cleanup(ctx context.Context, days int) (int64, error)
	Stop()
}
