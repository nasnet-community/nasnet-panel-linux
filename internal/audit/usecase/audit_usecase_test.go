package usecase

import (
	"context"
	"path/filepath"
	"testing"
	"time"

	"github.com/glebarez/sqlite"
	"github.com/nasnet-community/nasnet-panel-linux/internal/audit/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/audit/repository"
	"gorm.io/gorm"
)

func newRepo(t *testing.T) (domain.AuditLogRepository, *gorm.DB) {
	t.Helper()
	db, err := gorm.Open(sqlite.Open(filepath.Join(t.TempDir(), "panel.db")), &gorm.Config{})
	if err != nil {
		t.Fatal(err)
	}
	if err := db.AutoMigrate(&domain.AuditLog{}); err != nil {
		t.Fatal(err)
	}
	return repository.NewAuditRepository(db), db
}

// written logs the entries and gives back what is in the table, oldest first.
func written(t *testing.T, db *gorm.DB, repo domain.AuditLogRepository, ctx context.Context, entries ...domain.AuditLog) []domain.AuditLog {
	t.Helper()
	u := NewAuditUsecase(repo)
	for _, e := range entries {
		u.Log(ctx, &e)
	}
	u.Stop()
	var rows []domain.AuditLog
	if err := db.Order("id").Find(&rows).Error; err != nil {
		t.Fatal(err)
	}
	return rows
}

func TestLogNamesWhoAsked(t *testing.T) {
	repo, db := newRepo(t)
	asked := domain.WithActor(context.Background(), domain.Actor{ID: 3, Name: "admin", IP: "192.0.2.7", RequestID: "r1"})
	written(t, db, repo, asked, domain.AuditLog{Action: "settings.update"}, domain.AuditLog{Action: "auth.admin_login", ActorName: "bob", IPAddress: "192.0.2.8"})
	rows := written(t, db, repo, context.Background(), domain.AuditLog{Action: "settings.update"}, domain.AuditLog{Action: "x", IPAddress: "192.0.2.9"})
	if len(rows) != 4 {
		t.Fatalf("%+v", rows)
	}
	if r := rows[0]; r.ActorID != 3 || r.ActorName != "admin" || r.IPAddress != "192.0.2.7" || r.RequestID != "r1" {
		t.Errorf("asked for: %+v", r)
	}
	if r := rows[1]; r.ActorID != 0 || r.ActorName != "bob" || r.IPAddress != "192.0.2.8" {
		t.Errorf("already has a name: %+v", r)
	}
	if r := rows[2]; r.ActorID != 0 || r.ActorName != "" || r.IPAddress != "" {
		t.Errorf("by the panel itself: %+v", r)
	}
	if r := rows[3]; r.ActorName != "" || r.IPAddress != "192.0.2.9" {
		t.Errorf("only an address: %+v", r)
	}
}

// The Wi-Fi page reads the password for its code each time it opens.
func TestWifiPasswordIsLoggedOnceADay(t *testing.T) {
	repo, db := newRepo(t)
	ctx := context.Background()
	view := func(who string) domain.AuditLog {
		return domain.AuditLog{Action: string(domain.AuditNetworkViewWifiPassword), ActorName: who, NewValues: "{}"}
	}
	yesterday := view("admin")
	yesterday.CreatedAt = time.Now().AddDate(0, 0, -1)
	// A clock that was years ahead must not silence today.
	ahead := view("admin")
	ahead.CreatedAt = time.Now().AddDate(3, 0, 0)
	for _, e := range []domain.AuditLog{yesterday, ahead} {
		if err := repo.Create(ctx, &e); err != nil {
			t.Fatal(err)
		}
	}
	other := domain.AuditLog{Action: "setup.mode", ActorName: "admin"}
	written(t, db, repo, ctx, view("admin"), view("admin"), view("bob"), other, other)
	rows := written(t, db, repo, ctx, view("admin"), view("bob")) // the panel started again
	count := map[string]int{}
	for _, r := range rows[2:] {
		count[r.Action+" "+r.ActorName]++
	}
	want := map[string]int{"network.view_wifi_password admin": 1, "network.view_wifi_password bob": 1, "setup.mode admin": 2}
	if len(rows) != 6 || count["network.view_wifi_password admin"] != 1 || count["network.view_wifi_password bob"] != 1 || count["setup.mode admin"] != 2 {
		t.Errorf("%v, want %v", count, want)
	}
}
