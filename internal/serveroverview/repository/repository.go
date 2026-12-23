package repository

import (
	"context"
	"strings"
	"time"

	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"github.com/nasnet-community/nasnet-panel-linux/internal/serveroverview/domain"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/database"
)

// Person is as much of a subscription as a dashboard shows.
type Person struct {
	ID          uint
	ConfigID    string
	ConfigEmail string
	Label       string
	Username    string
	FirstName   string
	LastName    string
	Status      string
	EndUnix     *int64
	DataLimit   int64
	DataUsed    int64
}

type Server struct {
	ID              uint
	Name            string
	IP              string
	ConnectMode     string
	IsActive        bool
	IsOnline        bool
	MaintenanceMode bool
}

// Load is a server's last minute on average. Rates are bytes per second.
type Load struct {
	NodeID uint
	CPU    float64
	Memory float64
	Disk   float64
	Down   float64
	Up     float64
}

type DayTraffic struct {
	NodeID uint
	Date   time.Time
	Rx     int64
	Tx     int64
}

type Usage struct {
	Person
	Bytes int64
}

// Quarter is a quarter of an hour of the people-connected history.
type Quarter struct {
	Bucket  int64
	Average float64
	Samples int64
}

type AuditRow struct {
	Action    string
	ActorName string
	EntityID  uint
	NewValues string
	CreatedAt time.Time
}

// PersonAt is somebody and when it happened to them.
type PersonAt struct {
	Person
	AtUnix int64
}

type Update struct {
	ToVersion  string
	FinishedAt time.Time
}

type ServerEvent struct {
	NodeID    uint
	Name      string
	Status    string
	Reason    string
	Timestamp time.Time
}

type Repository struct{ db *gorm.DB }

func New(db *gorm.DB) *Repository { return &Repository{db: db} }

const (
	limitSQL = "COALESCE(s.custom_data_limit, s.data_limit, 0)"
	endSQL   = "(CASE WHEN s.is_end_date_custom THEN s.custom_end_date ELSE s.end_date END)"
)

// Compared as numbers: SQLite keeps times as text, with whatever zone they came in.
func endUnixSQL() string { return database.EpochBucket(endSQL, 1) }

func (r *Repository) people(ctx context.Context) *gorm.DB {
	return r.db.WithContext(ctx).Table("subscriptions AS s").
		Joins("LEFT JOIN users u ON u.id = s.user_id").
		Where("s.deleted_at IS NULL")
}

func personSQL() string {
	return strings.Join([]string{
		"s.id", "s.config_id", "s.config_email", "s.label", "s.status",
		"u.username", "u.first_name", "u.last_name",
		endUnixSQL() + " AS end_unix", limitSQL + " AS data_limit", "s.data_used",
	}, ", ")
}

// CountWithAccess is how many can use the server now.
func (r *Repository) CountWithAccess(ctx context.Context, now time.Time) (int64, error) {
	var n int64
	err := r.db.WithContext(ctx).Table("subscriptions AS s").
		Where("s.deleted_at IS NULL AND s.status IN ('active', 'pending')").
		Where(endSQL+" IS NULL OR "+endUnixSQL()+" > ?", now.Unix()).
		Where(limitSQL + " <= 0 OR s.data_used < " + limitSQL).
		Count(&n).Error
	return n, err
}

// NeedAttention finds who ends before the given time, ended after since, or has
// less than a tenth of their data left.
func (r *Repository) NeedAttention(ctx context.Context, since, before time.Time) ([]Person, error) {
	end, active := endUnixSQL(), database.EpochBucket("s.last_active_at", 1)
	var out []Person
	err := r.people(ctx).Select(personSQL()).
		Where("s.status IN ('active', 'pending', 'expired', 'traffic_exhausted')").
		Where(endSQL+" IS NULL OR "+end+" >= ?", since.Unix()).
		Where("("+endSQL+" IS NOT NULL AND "+end+" <= ?) OR ("+
			"("+limitSQL+" > 0 AND s.data_used * 10 > "+limitSQL+" * 9 OR s.status = 'traffic_exhausted') AND "+
			"(s.status IN ('active', 'pending') OR s.last_active_at IS NULL OR "+active+" >= ?))",
			before.Unix(), since.Unix()).
		Scan(&out).Error
	return out, err
}

// ByEmail names the people behind the connected accounts.
func (r *Repository) ByEmail(ctx context.Context, emails []string) ([]Person, error) {
	var out []Person
	for len(emails) > 0 {
		n := min(len(emails), 500)
		var part []Person
		if err := r.people(ctx).Select(personSQL()).Where("s.config_email IN ?", emails[:n]).Scan(&part).Error; err != nil {
			return nil, err
		}
		out, emails = append(out, part...), emails[n:]
	}
	return out, nil
}

func (r *Repository) ByID(ctx context.Context, ids []uint) ([]Person, error) {
	var out []Person
	if len(ids) == 0 {
		return out, nil
	}
	err := r.db.WithContext(ctx).Table("subscriptions AS s").
		Joins("LEFT JOIN users u ON u.id = s.user_id").
		Select(personSQL()).Where("s.id IN ?", ids).Scan(&out).Error
	return out, err
}

func (r *Repository) Servers(ctx context.Context) ([]Server, error) {
	var out []Server
	err := r.db.WithContext(ctx).Table("nodes").
		Select("id, name, ip, connect_mode, is_active, is_online, maintenance_mode").
		Where("deleted_at IS NULL AND nuked_at IS NULL").Order("id").Scan(&out).Error
	return out, err
}

func (r *Repository) Loads(ctx context.Context, since time.Time) ([]Load, error) {
	f := database.CastFloat
	var out []Load
	err := r.db.WithContext(ctx).Table("node_stats").
		Select("node_id, "+f("AVG(cpu)")+" AS cpu, "+f("AVG(memory)")+" AS memory, "+f("AVG(disk)")+" AS disk, "+
			f("AVG(down_speed)")+" AS down, "+f("AVG(up_speed)")+" AS up").
		Where("created_at >= ?", since.UTC()).Group("node_id").Scan(&out).Error
	return out, err
}

// Daily is each server's traffic by UTC day.
func (r *Repository) Daily(ctx context.Context, since time.Time) ([]DayTraffic, error) {
	var out []DayTraffic
	err := r.db.WithContext(ctx).Table("node_daily_traffics").
		Select("node_id, date, downlink AS rx, uplink AS tx").
		Where("date >= ?", since.UTC()).Order("date").Scan(&out).Error
	return out, err
}

func (r *Repository) TopUsers(ctx context.Context, since time.Time, n int) ([]Usage, error) {
	var sums []struct {
		SubscriptionID uint
		Bytes          int64
	}
	err := r.db.WithContext(ctx).Table("subscription_daily_usage AS d").
		Joins("JOIN subscriptions s ON s.id = d.subscription_id AND s.deleted_at IS NULL").
		Select("d.subscription_id, SUM(d.data_used) AS bytes").
		Where("d.date >= ?", since.UTC()).
		Group("d.subscription_id").Having("SUM(d.data_used) > 0").
		Order("bytes DESC, d.subscription_id").Limit(n).Scan(&sums).Error
	if err != nil {
		return nil, err
	}
	ids := make([]uint, len(sums))
	for i, s := range sums {
		ids[i] = s.SubscriptionID
	}
	people, err := r.ByID(ctx, ids)
	if err != nil {
		return nil, err
	}
	byID := map[uint]Person{}
	for _, p := range people {
		byID[p.ID] = p
	}
	out := make([]Usage, len(sums))
	for i, s := range sums {
		out[i] = Usage{Person: byID[s.SubscriptionID], Bytes: s.Bytes}
	}
	return out, nil
}

// Connected is the people-connected history in quarters, which every timezone
// can be cut into hours from. There is a row every five seconds, and one a minute
// says the same for a tenth of the work.
func (r *Repository) Connected(ctx context.Context, since time.Time) ([]Quarter, error) {
	bucket := database.EpochBucket("created_at", 900)
	var out []Quarter
	err := r.db.WithContext(ctx).Table("online_users_snapshots").
		Select(bucket+" AS bucket, "+database.CastFloat("AVG(count)")+" AS average, COUNT(*) AS samples").
		Where("created_at >= ? AND id % 12 = 0", since).Group("bucket").Scan(&out).Error
	return out, err
}

func (r *Repository) Mark(ctx context.Context, day string) (*domain.DayMark, error) {
	var m []domain.DayMark
	if err := r.db.WithContext(ctx).Where("day = ?", day).Find(&m).Error; err != nil || len(m) == 0 {
		return nil, err
	}
	return &m[0], nil
}

func (r *Repository) HasMarks(ctx context.Context) (bool, error) {
	var n int64
	err := r.db.WithContext(ctx).Model(&domain.DayMark{}).Count(&n).Error
	return n > 0, err
}

// SaveMark keeps the first mark of a day and drops those of last week.
func (r *Repository) SaveMark(ctx context.Context, m domain.DayMark, keepFrom string) error {
	return r.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := tx.Clauses(clause.OnConflict{DoNothing: true}).Create(&m).Error; err != nil {
			return err
		}
		return tx.Where("day < ?", keepFrom).Delete(&domain.DayMark{}).Error
	})
}

// Audited is the latest of the given actions. Failed sign-ins are left out.
func (r *Repository) Audited(ctx context.Context, actions []string, limit int) ([]AuditRow, error) {
	var out []AuditRow
	err := r.db.WithContext(ctx).Table("audit_logs").
		Select("action, actor_name, entity_id, new_values, created_at").
		Where("action IN ?", actions).
		Where("action <> 'auth.admin_login' OR new_values LIKE ?", `%"success"%`).
		Order("id DESC").Limit(limit).Scan(&out).Error
	return out, err
}

// Newest are the people added last.
func (r *Repository) Newest(ctx context.Context, limit int) ([]PersonAt, error) {
	var out []PersonAt
	err := r.people(ctx).Select(personSQL() + ", " + database.EpochBucket("s.created_at", 1) + " AS at_unix").
		Order("s.id DESC").Limit(limit).Scan(&out).Error
	return out, err
}

// RanOut are those whose time or data is over, the latest first. When the data
// ran out isn't stored, but they were connected at that moment.
func (r *Repository) RanOut(ctx context.Context, now time.Time, limit int) ([]PersonAt, error) {
	at := "(CASE WHEN s.status = 'expired' THEN " + endUnixSQL() + " ELSE " + database.EpochBucket("s.last_active_at", 1) + " END)"
	var out []PersonAt
	err := r.people(ctx).Select(personSQL()+", "+at+" AS at_unix").
		Where("s.status IN ('expired', 'traffic_exhausted')").
		Where(at+" <= ?", now.Unix()).
		Order(at + " DESC, s.id DESC").Limit(limit).Scan(&out).Error
	return out, err
}

// Updates are the panel updates that worked.
func (r *Repository) Updates(ctx context.Context, limit int) ([]Update, error) {
	var out []Update
	err := r.db.WithContext(ctx).Table("panel_updates").Select("to_version, finished_at").
		Where("kind = 'update' AND result = 'ok'").Order("id DESC").Limit(limit).Scan(&out).Error
	return out, err
}

func (r *Repository) ServerEvents(ctx context.Context, limit int) ([]ServerEvent, error) {
	var out []ServerEvent
	err := r.db.WithContext(ctx).Table("node_uptime_events AS e").
		Joins("JOIN nodes n ON n.id = e.node_id AND n.deleted_at IS NULL AND n.nuked_at IS NULL").
		Select("e.node_id, n.name, e.status, e.reason, e.timestamp").
		Order("e.id DESC").Limit(limit).Scan(&out).Error
	return out, err
}
