package usecase

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"testing"
	"time"

	"github.com/glebarez/sqlite"
	"gorm.io/gorm"
	gormlogger "gorm.io/gorm/logger"

	adminDomain "github.com/nasnet-community/nasnet-panel-linux/internal/admin/domain"
	auditDomain "github.com/nasnet-community/nasnet-panel-linux/internal/audit/domain"
	nodeDomain "github.com/nasnet-community/nasnet-panel-linux/internal/node/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/serveroverview/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/serveroverview/repository"
	subDomain "github.com/nasnet-community/nasnet-panel-linux/internal/subscription/domain"
	updateDomain "github.com/nasnet-community/nasnet-panel-linux/internal/update/domain"
	userDomain "github.com/nasnet-community/nasnet-panel-linux/internal/user/domain"
)

const gb = int64(1) << 30

var tehran = time.FixedZone("+0330", 3*3600+1800)

type fixture struct {
	*overviewUsecase
	t      testing.TB
	db     *gorm.DB
	at     time.Time
	online map[string]map[string]int64
	on     map[uint][]string
	emails int
}

func newFixture(t testing.TB) *fixture {
	t.Helper()
	db, err := gorm.Open(sqlite.Open(filepath.Join(t.TempDir(), "panel.db")), &gorm.Config{Logger: gormlogger.Default.LogMode(gormlogger.Silent)})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if s, err := db.DB(); err == nil {
			_ = s.Close()
		}
	})
	if err := db.AutoMigrate(&userDomain.User{}, &subDomain.Subscription{}, &subDomain.SubscriptionDailyUsage{},
		&nodeDomain.Node{}, &nodeDomain.NodeStat{}, &nodeDomain.NodeDailyTraffic{}, &nodeDomain.NodeUptimeEvent{},
		&adminDomain.OnlineUsersSnapshot{}, &auditDomain.AuditLog{}, &updateDomain.PanelUpdate{}, &domain.DayMark{}); err != nil {
		t.Fatal(err)
	}
	f := &fixture{t: t, db: db, at: time.Date(2026, 12, 22, 20, 15, 0, 0, tehran),
		online: map[string]map[string]int64{}, on: map[uint][]string{}}
	f.overviewUsecase = newUsecase(Deps{
		Repo: repository.New(db), Now: func() time.Time { return f.at },
		Online:   func() map[string]map[string]int64 { return f.online },
		OnServer: func(email string, id uint) bool { return slices.Contains(f.on[id], email) },
	})
	return f
}

func (f *fixture) add(v any) {
	f.t.Helper()
	if err := f.db.Create(v).Error; err != nil {
		f.t.Fatal(err)
	}
}

func (f *fixture) person(name string, change func(*subDomain.Subscription)) *subDomain.Subscription {
	f.t.Helper()
	f.emails++
	s := &subDomain.Subscription{Label: name, Status: subDomain.SubscriptionStatusActive,
		ConfigID: fmt.Sprintf("uuid-%d", f.emails), ConfigEmail: fmt.Sprintf("u%d@panel", f.emails)}
	if change != nil {
		change(s)
	}
	f.add(s)
	return s
}

func (f *fixture) connect(s *subDomain.Subscription, devices int, servers ...uint) {
	ips := map[string]int64{}
	for i := range devices {
		ips[fmt.Sprintf("192.0.2.%d", i+1)] = 1
	}
	f.online[s.ConfigEmail] = ips
	for _, id := range servers {
		f.on[id] = append(f.on[id], s.ConfigEmail)
	}
}

func (f *fixture) see() *Overview {
	f.t.Helper()
	v, err := f.Overview(context.Background())
	if err != nil {
		f.t.Fatal(err)
	}
	return v
}

func utcDay(y int, m time.Month, d int) time.Time { return time.Date(y, m, d, 0, 0, 0, 0, time.UTC) }

func TestAttention(t *testing.T) {
	f := newFixture(t)
	in := func(d time.Duration) *time.Time { at := f.at.Add(d); return &at }
	day := 24 * time.Hour
	f.person("fine", func(s *subDomain.Subscription) { s.EndDate, s.DataLimit, s.DataUsed = in(20*day), 50*gb, 45*gb })
	f.person("Omid", func(s *subDomain.Subscription) { s.EndDate = in(2 * day) })
	// Saved in another zone, which SQLite keeps as text.
	f.person("Sara", func(s *subDomain.Subscription) {
		at := f.at.Add(3*day - time.Hour).UTC()
		s.EndDate = &at
	})
	f.person("just past three days", func(s *subDomain.Subscription) {
		at := f.at.Add(3*day + time.Hour).UTC()
		s.EndDate = &at
	})
	f.person("Leila", func(s *subDomain.Subscription) { s.DataLimit, s.DataUsed = 50*gb, 471*gb/10 })
	f.person("Parisa", func(s *subDomain.Subscription) {
		own := 30 * gb
		s.DataLimit, s.CustomDataLimit, s.DataUsed = 500*gb, &own, 286*gb/10
	})
	f.person("Dariush", func(s *subDomain.Subscription) {
		s.Status, s.EndDate = subDomain.SubscriptionStatusExpired, in(-2*day)
	})
	f.person("not swept yet", func(s *subDomain.Subscription) { s.EndDate = in(-time.Minute) })
	f.person("long gone", func(s *subDomain.Subscription) {
		s.Status, s.EndDate = subDomain.SubscriptionStatusExpired, in(-30*day)
	})
	f.person("Nima", func(s *subDomain.Subscription) {
		s.Status, s.DataLimit, s.DataUsed, s.LastActiveAt = subDomain.SubscriptionStatusTrafficExhausted, 10*gb, 10*gb, in(-day)
	})
	f.person("used up last month", func(s *subDomain.Subscription) {
		s.Status, s.DataLimit, s.DataUsed, s.LastActiveAt = subDomain.SubscriptionStatusTrafficExhausted, 10*gb, 10*gb, in(-30*day)
	})
	f.person("paused", func(s *subDomain.Subscription) {
		s.Status, s.EndDate = subDomain.SubscriptionStatusPaused, in(day)
	})
	f.person("no end after all", func(s *subDomain.Subscription) { s.EndDate, s.IsEndDateCustom = in(day), true })
	gone := f.person("deleted", func(s *subDomain.Subscription) { s.EndDate = in(day) })
	f.db.Delete(gone)

	v := f.see().People
	var got []string
	for _, a := range v.Attention {
		got = append(got, a.Name+" "+a.Kind)
	}
	want := []string{"not swept yet ended", "Dariush ended", "Nima used_up", "Omid ending", "Sara ending", "Parisa data", "Leila data"}
	if !slices.Equal(got, want) {
		t.Errorf("attention = %q\nwant %q", got, want)
	}
	leila := v.Attention[6]
	if *leila.LeftBytes != 50*gb-471*gb/10 || *leila.LimitBytes != 50*gb || leila.EndsAt != nil || leila.UUID == "" {
		t.Errorf("leila = %+v", leila)
	}
	if omid := v.Attention[3]; !omid.EndsAt.Equal(*in(2 * day)) || omid.LeftBytes != nil || omid.LimitBytes != nil {
		t.Errorf("omid = %+v", omid)
	}
	if v.Total != 7 {
		t.Errorf("%d have access, want 7", v.Total)
	}
}

func TestConnected(t *testing.T) {
	f := newFixture(t)
	f.add(&nodeDomain.Node{ID: 1, Name: "This server", IP: "203.0.113.24", ConnectMode: "local", IsActive: true, IsOnline: true})
	f.add(&nodeDomain.Node{ID: 2, Name: "Frankfurt", IP: "198.51.100.61", IsActive: true})
	user := &userDomain.User{TelegramID: 7, Username: "reza"}
	f.add(user)
	sara := f.person("Sara", nil)
	reza := f.person("", func(s *subDomain.Subscription) { s.UserID = &user.ID })
	nobody := f.person("", nil)
	f.person("asleep", nil)
	f.connect(sara, 1, 1)
	f.connect(reza, 3, 1, 2)
	f.connect(nobody, 1, 2)
	f.online["removed@panel"] = map[string]int64{"192.0.2.9": 1}

	v := f.see()
	want := []Online{{reza.ID, "@reza", 3}, {nobody.ID, fmt.Sprintf("#%d", nobody.ID), 1}, {sara.ID, "Sara", 1}}
	if !slices.Equal(v.Now, want) {
		t.Errorf("now = %+v", v.Now)
	}
	if v.People.Connected != 3 || v.People.Devices != 5 || v.People.Total != 4 {
		t.Errorf("people = %+v", v.People)
	}
	if a, b := v.Servers[0], v.Servers[1]; a.People != 2 || a.Devices != 4 || a.State != "working" || b.People != 2 || b.State != "down" {
		t.Errorf("servers = %+v", v.Servers)
	}
}

func TestServersAndHealth(t *testing.T) {
	f := newFixture(t)
	f.Address = func(context.Context, uint) string { return "panel.example.com" }
	f.Booted = func() time.Time { return f.at.Add(-19 * 24 * time.Hour) }
	f.add(&nodeDomain.Node{ID: 1, Name: "Local", IP: "127.0.0.1", ConnectMode: "local", IsActive: true, IsOnline: true})
	f.add(&nodeDomain.Node{ID: 2, Name: "Frankfurt", IP: "198.51.100.61", ConnectMode: "direct", IsActive: true, IsOnline: true, MaintenanceMode: true})
	f.add(&nodeDomain.Node{ID: 3, Name: "Off", IP: "192.0.2.3", IsOnline: true})
	f.db.Model(&nodeDomain.Node{}).Where("id = 3").Update("is_active", false)
	gone := f.at
	f.add(&nodeDomain.Node{ID: 4, Name: "Gone", IP: "192.0.2.4", IsActive: true, NukedAt: &gone})
	stat := func(node uint, ago time.Duration, cpu, disk float64) {
		f.add(&nodeDomain.NodeStat{NodeID: node, CPU: cpu, Memory: 38.04, Disk: disk, DownSpeed: 5_000_000, UpSpeed: 250_000, CreatedAt: f.at.Add(-ago).UTC()})
	}
	stat(1, 40*time.Second, 10, 22)
	stat(1, 5*time.Second, 98, 22)
	stat(1, time.Hour, 100, 99)
	stat(2, 5*time.Second, 31, 41)

	v := f.see()
	if len(v.Servers) != 3 {
		t.Fatalf("servers = %+v", v.Servers)
	}
	s := v.Servers[0]
	if s.Address != "panel.example.com" || s.CPUPct != 54 || s.MemoryPct != 38 || s.RxBps != 40_000_000 || s.TxBps != 2_000_000 {
		t.Errorf("own server = %+v", s)
	}
	if v.Servers[1].Address != "198.51.100.61" || v.Servers[1].State != "maintenance" || v.Servers[2].State != "off" {
		t.Errorf("servers = %+v", v.Servers)
	}
	want := Health{State: "good", CPUPct: 54, MemoryPct: 38, DiskPct: 22, UptimeSeconds: 19 * 24 * 3600}
	if v.Health != want {
		t.Errorf("health = %+v", v.Health)
	}
}

func TestHealthWords(t *testing.T) {
	for _, c := range []struct {
		cpu, memory, disk float64
		want              string
	}{
		{14, 38, 22, "good"}, {84, 84, 84, "good"}, {90, 10, 10, "busy"}, {100, 10, 10, "busy"},
		{10, 88, 10, "busy"}, {10, 10, 90, "busy"}, {10, 96, 10, "problem"}, {10, 10, 97, "problem"},
	} {
		u := newUsecase(Deps{Machine: func(context.Context) (float64, float64, float64) { return c.cpu, c.memory, c.disk }})
		if got := u.health(context.Background(), nil).State; got != c.want {
			t.Errorf("cpu %v, memory %v, disk %v: %s, want %s", c.cpu, c.memory, c.disk, got, c.want)
		}
	}
}

func TestMonth(t *testing.T) {
	f := newFixture(t)
	f.add(&nodeDomain.Node{ID: 1, Name: "This server", IP: "203.0.113.24", IsActive: true, IsOnline: true})
	daily := func(node uint, d time.Time, up, down int64) {
		f.add(&nodeDomain.NodeDailyTraffic{NodeID: node, Date: d, Uplink: up, Downlink: down})
	}
	daily(1, utcDay(2026, 11, 22), 1, 1) // thirty-one days ago
	daily(1, utcDay(2026, 12, 13), 1*gb, 9*gb)
	daily(1, utcDay(2026, 12, 22), 2*gb, 8*gb)
	daily(2, utcDay(2026, 12, 22), 1*gb, 9*gb) // a server that's gone still carried it

	v := f.see()
	if v.Month.Total != 30*gb || v.Month.PerDay != 3*gb {
		t.Errorf("total %d, a day %d", v.Month.Total/gb, v.Month.PerDay/gb)
	}
	last := v.Month.Days[29]
	if len(v.Month.Days) != 30 || v.Month.Days[0].Date != "2026-11-23" || last.Date != "2026-12-22" || last.Rx != 17*gb || last.Tx != 3*gb {
		t.Errorf("days from %+v to %+v", v.Month.Days[0], last)
	}
	if v.Servers[0].Month != 20*gb {
		t.Errorf("this server = %d", v.Servers[0].Month/gb)
	}
}

func TestTop(t *testing.T) {
	f := newFixture(t)
	for i := range 8 {
		s := f.person(fmt.Sprintf("p%d", i), nil)
		for d := range 3 {
			f.add(&subDomain.SubscriptionDailyUsage{SubscriptionID: s.ID, Date: utcDay(2026, 12, 20+d), DataUsed: int64(i) * gb})
		}
		f.add(&subDomain.SubscriptionDailyUsage{SubscriptionID: s.ID, Date: utcDay(2026, 10, 1), DataUsed: 900 * gb})
	}
	top := f.see().Top
	if len(top) != 6 || top[0] != (Top{"p7", 21 * gb}) || top[5] != (Top{"p2", 6 * gb}) {
		t.Errorf("top = %+v", top)
	}
}

func TestPeak(t *testing.T) {
	f := newFixture(t)
	var id uint
	at := func(day, hour, minute, count int) {
		id += 12 // one row in twelve is read
		f.add(&adminDomain.OnlineUsersSnapshot{ID: id, Count: count, CreatedAt: time.Date(2026, 12, day, hour, minute, 0, 0, tehran)})
	}
	for _, day := range []int{18, 19, 20} {
		at(day, 12, 10, 4)
		at(day, 20, 0, 12)
		at(day, 20, 59, 14)
		at(day, 21, 30, 15)
		at(day, 22, 45, 11)
	}
	at(1, 3, 0, 500) // older than a week
	p := f.see().Peak
	if p.FromHour != 20 || p.ToHour != 23 || p.Average != 13 || p.Hours[20] != 13 || p.Hours[12] != 4 || p.Hours[3] != 0 {
		t.Errorf("peak = %+v", p)
	}
}

func TestPeak_OverMidnight(t *testing.T) {
	var q []repository.Quarter
	for h, n := range map[int]float64{23: 9, 0: 10, 1: 8, 12: 5} {
		q = append(q, repository.Quarter{Bucket: time.Date(2026, 12, 20, h, 0, 0, 0, time.UTC).Unix() / 900, Average: n, Samples: 10})
	}
	if p := busiest(q, time.UTC); p.FromHour != 23 || p.ToHour != 2 || p.Average != 9 {
		t.Errorf("peak = %+v", p)
	}
	if p := busiest(nil, time.UTC); p.FromHour != 0 || p.ToHour != 0 || p.Average != 0 {
		t.Errorf("nobody yet = %+v", p)
	}
}

func TestToday_IsThePanelsDay(t *testing.T) {
	ctx := context.Background()
	f := newFixture(t)
	carry := func(d time.Time, up, down int64) {
		f.t.Helper()
		if err := f.db.Exec("INSERT INTO node_daily_traffics (node_id, date, uplink, downlink) VALUES (1, ?, ?, ?) "+
			"ON CONFLICT (node_id, date) DO UPDATE SET uplink = node_daily_traffics.uplink + excluded.uplink, downlink = node_daily_traffics.downlink + excluded.downlink",
			d, up, down).Error; err != nil {
			f.t.Fatal(err)
		}
	}
	carry(utcDay(2026, 12, 22), 10, 100)
	if got := f.see().Today; got != (Bytes{Rx: 100, Tx: 10}) {
		t.Errorf("first day = %+v, want the UTC day until a midnight has passed", got)
	}

	// Midnight here is 20:30 UTC, still the 22nd there.
	f.at = time.Date(2026, 12, 23, 0, 0, 0, 0, tehran)
	if err := f.markDay(ctx); err != nil {
		t.Fatal(err)
	}
	carry(utcDay(2026, 12, 22), 1, 30)
	carry(utcDay(2026, 12, 23), 2, 40)
	f.at = f.at.Add(9 * time.Hour)
	if got := f.see().Today; got != (Bytes{Rx: 70, Tx: 3}) {
		t.Errorf("today = %+v, want what came after midnight here", got)
	}
	// A restart in the middle of the day keeps the mark it has.
	if err := f.markDay(ctx); err != nil {
		t.Fatal(err)
	}
	f.at = f.at.Add(2 * time.Minute)
	if got := f.see().Today; got != (Bytes{Rx: 70, Tx: 3}) {
		t.Errorf("after a restart = %+v", got)
	}

	f.at = time.Date(2027, 1, 2, 0, 0, 0, 0, tehran)
	if err := f.markDay(ctx); err != nil {
		t.Fatal(err)
	}
	var marks []domain.DayMark
	f.db.Find(&marks)
	if len(marks) != 1 || marks[0].Day != "2027-01-02" {
		t.Errorf("marks = %+v, want the old one gone", marks)
	}
}

func TestStartDayMarks_LeavesTheFirstDayAlone(t *testing.T) {
	ctx, stop := context.WithCancel(context.Background())
	defer stop()
	f := newFixture(t)
	f.StartDayMarks(ctx)
	if has, _ := f.Repo.HasMarks(ctx); has {
		t.Error("marked in the middle of the first day")
	}
	if err := f.markDay(ctx); err != nil {
		t.Fatal(err)
	}
	tomorrow := f.at.AddDate(0, 0, 1)
	newUsecase(Deps{Repo: f.Repo, Now: func() time.Time { return tomorrow }}).StartDayMarks(ctx)
	if m, _ := f.Repo.Mark(ctx, "2026-12-23"); m == nil {
		t.Error("a panel that was off at midnight has no mark")
	}
}

func TestOverview_IsSharedForAMoment(t *testing.T) {
	f := newFixture(t)
	f.person("Sara", nil)
	first := f.see()
	f.person("Reza", nil)
	if f.see() != first {
		t.Error("asked the database again right away")
	}
	f.at = f.at.Add(freshNow)
	if got := f.see().People.Total; got != 2 {
		t.Errorf("%d people after a few seconds, want 2", got)
	}
	f.person("Mina", nil)
	f.Changed()
	if got := f.see().People.Total; got != 3 {
		t.Errorf("%d people right after a change, want 3", got)
	}
}

// The web side is written against these names.
func TestOverview_Names(t *testing.T) {
	f := newFixture(t)
	b, err := json.Marshal(f.see())
	if err != nil {
		t.Fatal(err)
	}
	want := `{"people":{"connected":0,"total":0,"devices":0,"attention":[]},` +
		`"health":{"state":"good","cpu_pct":0,"memory_pct":0,"disk_pct":0,"uptime_seconds":0},"month":{"total":0,"per_day":0,"days":[`
	if got := string(b); len(got) < len(want) || got[:len(want)] != want {
		t.Errorf("got %.300s", got)
	}
	var v map[string]any
	_ = json.Unmarshal(b, &v)
	for _, k := range []string{"now", "servers", "top"} {
		if _, ok := v[k].([]any); !ok {
			t.Errorf("%s = %v, want an empty list", k, v[k])
		}
	}
	if h := v["peak"].(map[string]any)["hours"].([]any); len(h) != 24 {
		t.Errorf("%d hours", len(h))
	}
}

func TestEventsFeed(t *testing.T) {
	ctx := context.Background()
	f := newFixture(t)
	f.BackupDir = t.TempDir()
	at := func(h, m int) time.Time { return time.Date(2026, 12, 22, h, m, 0, 0, tehran) }
	f.add(&nodeDomain.Node{ID: 1, Name: "Amsterdam", IP: "192.0.2.18", IsActive: true})
	dariush := f.person("Dariush", func(s *subDomain.Subscription) { s.CreatedAt = at(2, 0) })
	ended, soon := at(9, 20), at(23, 0)
	omid := f.person("Omid", func(s *subDomain.Subscription) {
		s.CreatedAt, s.Status, s.EndDate = at(1, 0), subDomain.SubscriptionStatusExpired, &ended
	})
	leila := f.person("Leila", func(s *subDomain.Subscription) {
		s.CreatedAt, s.Status, s.EndDate, s.LastActiveAt = at(1, 0), subDomain.SubscriptionStatusTrafficExhausted, &soon, &ended
	})
	// Never connected, so nobody knows when.
	f.person("Mina", func(s *subDomain.Subscription) {
		s.CreatedAt, s.Status = at(1, 0), subDomain.SubscriptionStatusTrafficExhausted
	})

	for _, name := range []string{"backup_20261222_030000_0001.sql", "backup.sql.tmp"} {
		p := filepath.Join(f.BackupDir, name)
		if err := os.WriteFile(p, []byte("12345"), 0o600); err != nil {
			t.Fatal(err)
		}
		if err := os.Chtimes(p, at(3, 0), at(3, 0)); err != nil {
			t.Fatal(err)
		}
	}
	f.add(&updateDomain.PanelUpdate{JobID: "a", Kind: "update", ToVersion: "v1.5.0", Result: "ok", FinishedAt: at(4, 0)})
	f.add(&updateDomain.PanelUpdate{JobID: "b", Kind: "update", ToVersion: "v1.6.0", Result: "failed", FinishedAt: at(5, 0)})
	for _, a := range []auditDomain.AuditLog{
		{Action: "auth.admin_login", ActorName: "admin", NewValues: `{"result":"success"}`, CreatedAt: at(6, 0)},
		{Action: "auth.admin_login", ActorName: "root", NewValues: `{"result":"invalid_password"}`, CreatedAt: at(7, 0)},
		{Action: "subscription.extend", ActorName: "admin", EntityID: dariush.ID, NewValues: "30 days", CreatedAt: at(8, 0)},
		{Action: "subscription.add_data", ActorName: "admin", EntityID: dariush.ID, NewValues: "+2.5 GB", CreatedAt: at(9, 0)},
		{Action: "subscription.add_data", ActorName: "admin", EntityID: 999, NewValues: "+1 GB", CreatedAt: at(9, 30)},
		{Action: "setting.update", ActorName: "admin", CreatedAt: at(9, 40)},
	} {
		f.add(&a)
	}
	for _, e := range []nodeDomain.NodeUptimeEvent{
		{NodeID: 1, Status: "online", Reason: "hub_start", Timestamp: at(9, 45)},
		{NodeID: 1, Status: "offline", Reason: "heartbeat_timeout", Timestamp: at(10, 0)},
		{NodeID: 1, Status: "online", Reason: "heartbeat_ok", Timestamp: at(10, 3)},
		{NodeID: 1, Status: "offline", Reason: "maintenance", Timestamp: at(11, 0)},
		{NodeID: 1, Status: "online", Reason: "admin_enabled", Timestamp: at(12, 0)},
		{NodeID: 1, Status: "offline", Reason: "panel_down", Timestamp: at(13, 0)},
	} {
		f.add(&e)
	}

	got, err := f.EventsFeed(ctx, 20)
	if err != nil {
		t.Fatal(err)
	}
	var lines []string
	for _, e := range got {
		p, _ := json.Marshal(e.Params)
		lines = append(lines, e.At.In(tehran).Format("15:04 ")+e.Kind+" "+string(p))
	}
	want := []string{
		`10:03 server_back {"seconds":180,"server":"Amsterdam"}`,
		`10:00 server_stopped {"server":"Amsterdam"}`,
		fmt.Sprintf(`09:20 person_used_up {"name":"Leila","subscription_id":%d}`, leila.ID),
		fmt.Sprintf(`09:20 person_ended {"name":"Omid","subscription_id":%d}`, omid.ID),
		fmt.Sprintf(`09:00 data_added {"by":"admin","bytes":2684354560,"name":"Dariush","subscription_id":%d}`, dariush.ID),
		fmt.Sprintf(`08:00 renewed {"by":"admin","days":30,"name":"Dariush","subscription_id":%d}`, dariush.ID),
		`06:00 signed_in {"by":"admin"}`,
		`04:00 panel_updated {"version":"v1.5.0"}`,
		`03:00 backup_saved {"bytes":5}`,
		fmt.Sprintf(`02:00 person_added {"name":"Dariush","subscription_id":%d}`, dariush.ID),
		fmt.Sprintf(`01:00 person_added {"name":"Mina","subscription_id":%d}`, leila.ID+1),
		fmt.Sprintf(`01:00 person_added {"name":"Leila","subscription_id":%d}`, leila.ID),
		fmt.Sprintf(`01:00 person_added {"name":"Omid","subscription_id":%d}`, omid.ID),
	}
	if !slices.Equal(lines, want) {
		t.Errorf("got\n%s", fmt.Sprint(lines))
	}
	if few, _ := f.EventsFeed(ctx, 2); len(few) != 2 || few[1].Kind != "server_stopped" {
		t.Errorf("limit 2 = %+v", few)
	}
	router, err := f.PanelEvents(ctx, 3)
	if err != nil || len(router) != 3 || router[0].Kind != "person_used_up" {
		t.Errorf("for the router = %+v, %v", router, err)
	}
}

// fill makes a busy server: a third of the people connected, a month of days and
// a row of history every five seconds.
func fill(f *fixture, people, snapshots int) {
	f.t.Helper()
	subs := make([]subDomain.Subscription, people)
	usage := make([]subDomain.SubscriptionDailyUsage, 0, people*30)
	for i := range subs {
		end := f.at.AddDate(0, 0, i%40-5)
		subs[i] = subDomain.Subscription{ID: uint(i + 1), Label: fmt.Sprintf("p%d", i), Status: "active", EndDate: &end, LinkKey: fmt.Sprintf("k%d", i),
			ConfigID: fmt.Sprintf("uuid-%d", i), ConfigEmail: fmt.Sprintf("p%d@panel", i), DataLimit: 50 * gb, DataUsed: int64(i%50) * gb}
		for d := range 30 {
			usage = append(usage, subDomain.SubscriptionDailyUsage{SubscriptionID: uint(i + 1), Date: utcDay(2026, 12, 22-d), DataUsed: gb})
		}
		if i%3 == 0 {
			f.online[subs[i].ConfigEmail] = map[string]int64{"192.0.2.1": 1}
		}
	}
	snaps := make([]adminDomain.OnlineUsersSnapshot, snapshots)
	for i := range snaps {
		snaps[i] = adminDomain.OnlineUsersSnapshot{Count: i % 20, CreatedAt: f.at.Add(-time.Duration(i) * 5 * time.Second)}
	}
	for _, rows := range []any{&subs, &usage, &snaps} {
		if err := f.db.CreateInBatches(rows, 500).Error; err != nil {
			f.t.Fatal(err)
		}
	}
	for n := range uint(3) {
		f.add(&nodeDomain.Node{ID: n + 1, Name: fmt.Sprintf("n%d", n), IP: "192.0.2.1", IsActive: true, IsOnline: true})
	}
}

func TestOverview_FastWith500People(t *testing.T) {
	f := newFixture(t)
	fill(f, 500, 7200)
	began := time.Now()
	v := f.see()
	if took := time.Since(began); took > 2*time.Second {
		t.Errorf("the first answer took %v", took)
	}
	if v.People.Connected != 167 || len(v.Top) != 6 {
		t.Errorf("people = %d, top = %d", v.People.Connected, len(v.Top))
	}
}

// Five hundred people and a whole week of history. "first" has nothing cached,
// "next" is what a dashboard left open costs.
func BenchmarkOverview(b *testing.B) {
	f := newFixture(b)
	fill(f, 500, 7*24*720)
	b.Run("first", func(b *testing.B) {
		for b.Loop() {
			f.at = f.at.Add(freshPeak)
			f.see()
		}
	})
	b.Run("next", func(b *testing.B) {
		for b.Loop() {
			f.at = f.at.Add(freshNow)
			f.see()
		}
	})
}
