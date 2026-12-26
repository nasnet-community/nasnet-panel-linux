package repository

import (
	"context"
	"errors"
	"testing"

	"github.com/nasnet-community/nasnet-panel-linux/internal/network/domain"
	"gorm.io/gorm"
)

func newDNSRepo(t *testing.T) (DNSRepository, *gorm.DB) {
	t.Helper()
	db := newOwnDB(t)
	if err := db.AutoMigrate(&domain.DNSSettings{}, &domain.DNSRecord{}); err != nil {
		t.Fatal(err)
	}
	return NewDNSRepository(db), db
}

func TestDNSRepository_SettingsAreOneRow(t *testing.T) {
	ctx := context.Background()
	r, db := newDNSRepo(t)
	s, err := r.Settings(ctx)
	if err != nil || s.Foreign == nil || s.Domestic == nil || len(s.Foreign) != 0 || s.Family || s.AdBlock {
		t.Fatalf("a fresh box: %+v, %v", s, err)
	}
	for _, want := range []domain.DNSSettings{
		{Foreign: []string{"9.9.9.9", "vpn"}, Domestic: []string{}, Family: true, AdBlock: true},
		{Foreign: []string{}, Domestic: []string{"178.22.122.100"}},
	} {
		if err := r.SaveSettings(ctx, &want); err != nil {
			t.Fatal(err)
		}
		got, err := r.Settings(ctx)
		if err != nil || len(got.Foreign) != len(want.Foreign) || len(got.Domestic) != len(want.Domestic) ||
			got.Family != want.Family || got.AdBlock != want.AdBlock {
			t.Errorf("got %+v, %v", got, err)
		}
	}
	var n int64
	if db.Model(&domain.DNSSettings{}).Count(&n); n != 1 {
		t.Errorf("%d rows", n)
	}
}

func TestDNSRepository_Records(t *testing.T) {
	ctx := context.Background()
	r, _ := newDNSRepo(t)
	off := domain.DNSRecord{Name: "b.home", Address: "10.0.0.2"}
	on := domain.DNSRecord{Name: "a.home", Address: "10.0.0.1", Enabled: true}
	for _, rec := range []*domain.DNSRecord{&off, &on} {
		if err := r.SaveRecord(ctx, rec); err != nil {
			t.Fatal(err)
		}
	}
	rows, err := r.Records(ctx)
	if err != nil || len(rows) != 2 || rows[0].Name != "a.home" || !rows[0].Enabled || rows[1].Enabled {
		t.Fatalf("%+v, %v", rows, err)
	}
	on.Enabled, on.Address = false, "10.0.0.9"
	if err := r.SaveRecord(ctx, &on); err != nil {
		t.Fatal(err)
	}
	if rows, _ = r.Records(ctx); rows[0].Enabled || rows[0].Address != "10.0.0.9" {
		t.Errorf("%+v", rows[0])
	}
	if err := r.SaveRecord(ctx, &domain.DNSRecord{ID: 99, Name: "c.home", Address: "10.0.0.3"}); !errors.Is(err, gorm.ErrRecordNotFound) {
		t.Errorf("a row that isn't there: %v", err)
	}
	// Deleted for good, so the name is free again.
	if err := r.DeleteRecord(ctx, on.ID); err != nil {
		t.Fatal(err)
	}
	if err := r.SaveRecord(ctx, &domain.DNSRecord{Name: "a.home", Address: "10.0.0.1", Enabled: true}); err != nil {
		t.Error(err)
	}
}
