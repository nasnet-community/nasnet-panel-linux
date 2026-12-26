package repository

import (
	"context"
	"errors"
	"testing"

	"github.com/nasnet-community/nasnet-panel-linux/internal/network/domain"
	"gorm.io/gorm"
)

func TestDomesticAddrRepository(t *testing.T) {
	ctx := context.Background()
	db := newOwnDB(t)
	if err := db.AutoMigrate(&domain.DomesticAddr{}); err != nil {
		t.Fatal(err)
	}
	r := NewDomesticAddrRepository(db)
	a := domain.DomesticAddr{Address: "203.0.113.0/24", Note: "bank"}
	if err := r.Save(ctx, &a); err != nil || a.ID == 0 {
		t.Fatalf("%+v, %v", a, err)
	}
	if err := r.Save(ctx, &domain.DomesticAddr{Address: "203.0.113.0/24"}); err == nil {
		t.Error("the same range twice")
	}
	a.Address, a.Note = "203.0.113.7", ""
	if err := r.Save(ctx, &a); err != nil {
		t.Fatal(err)
	}
	rows, err := r.List(ctx)
	if err != nil || len(rows) != 1 || rows[0].Address != "203.0.113.7" || rows[0].Note != "" {
		t.Errorf("%+v, %v", rows, err)
	}
	if err := r.Save(ctx, &domain.DomesticAddr{ID: 99, Address: "198.51.100.1"}); !errors.Is(err, gorm.ErrRecordNotFound) {
		t.Errorf("a row that isn't there: %v", err)
	}
	if err := r.Delete(ctx, a.ID); err != nil {
		t.Fatal(err)
	}
	if rows, err = r.List(ctx); err != nil || rows == nil || len(rows) != 0 {
		t.Errorf("%+v, %v", rows, err)
	}
}
