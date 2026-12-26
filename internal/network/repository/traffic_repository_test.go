package repository

import (
	"context"
	"path/filepath"
	"testing"

	"github.com/glebarez/sqlite"
	"gorm.io/gorm"

	"github.com/nasnet-community/nasnet-panel-linux/internal/network/domain"
)

func TestTrafficRepository(t *testing.T) {
	ctx := context.Background()
	db, err := gorm.Open(sqlite.Open(filepath.Join(t.TempDir(), "panel.db")), &gorm.Config{})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if s, err := db.DB(); err == nil {
			_ = s.Close()
		}
	})
	if err := db.AutoMigrate(&domain.TrafficHour{}, &domain.PathSpan{}, &domain.TrafficCounter{}, &domain.VPNTraffic{}); err != nil {
		t.Fatal(err)
	}
	r := NewTrafficRepository(db)
	hour := func(at int64, rx int64) []domain.TrafficHour {
		return []domain.TrafficHour{{HourUnix: at, Kind: domain.TrafficPath, Subject: domain.PathForeign, RxBytes: rx, TxBytes: 1}}
	}
	span := &domain.PathSpan{Subject: "foreign", State: "working", FromUnix: 3600, ToUnix: 7000, Open: true}
	flush := func(h []domain.TrafficHour, rx int64) {
		t.Helper()
		err := r.Flush(ctx, h, []*domain.PathSpan{span}, []domain.TrafficCounter{{IfName: "eth0", BootID: "a", RxBytes: rx, AtUnix: 7000}}, []domain.VPNTraffic{{ProfileID: 7, RxBytes: rx, SinceUnix: 1}})
		if err != nil {
			t.Fatal(err)
		}
	}
	flush(hour(3600, 100), 10)
	span.ToUnix = 7200
	flush(hour(3600, 50), 20)
	flush(hour(7200, 7), 30)

	hours, err := r.HoursSince(ctx, 0, domain.TrafficPath)
	if err != nil || len(hours) != 2 || hours[0].RxBytes != 150 || hours[0].TxBytes != 2 || hours[1].RxBytes != 7 {
		t.Errorf("hours = %+v, %v", hours, err)
	}
	if other, _ := r.HoursSince(ctx, 0, domain.TrafficLine); len(other) != 0 {
		t.Errorf("lines = %+v", other)
	}
	if c, _ := r.Counters(ctx); len(c) != 1 || c[0].RxBytes != 30 {
		t.Errorf("counters = %+v", c)
	}
	if v, _ := r.VPNTotals(ctx); len(v) != 1 || v[0] != (domain.VPNTraffic{ProfileID: 7, RxBytes: 30, SinceUnix: 1}) {
		t.Errorf("totals = %+v, want the last ones written, not a sum", v)
	}
	if s, _ := r.OpenSpans(ctx); len(s) != 1 || s[0].ToUnix != 7200 {
		t.Errorf("open = %+v", s)
	}
	if s, _ := r.SpansSince(ctx, 7200); len(s) != 0 {
		t.Errorf("spans = %+v", s)
	}
	if err := r.Prune(ctx, 7200); err != nil {
		t.Fatal(err)
	}
	hours, _ = r.HoursSince(ctx, 0, domain.TrafficPath)
	left, _ := r.Counters(ctx)
	if len(hours) != 1 || hours[0].HourUnix != 7200 || len(left) != 0 {
		t.Errorf("after pruning: %+v, %+v", hours, left)
	}
}
