package repository

import (
	"context"
	"testing"
	"time"

	"github.com/nasnet-community/nasnet-panel-linux/internal/network/domain"
)

func TestNasNetRepository_OneRowPerNode(t *testing.T) {
	ctx := context.Background()
	db := newOwnDB(t)
	if err := db.AutoMigrate(&domain.NasNetVPN{}); err != nil {
		t.Fatal(err)
	}
	r := NewNasNetRepository(db)

	st, err := r.Get(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if st.Wanted || st.Status != domain.NasNetNone {
		t.Fatalf("a fresh install already wants the VPN: %+v", st)
	}

	next := time.Now().Add(time.Minute)
	st.Wanted, st.Status, st.Reason, st.NextTryAt = true, domain.NasNetFailed, "no line", &next
	if err := r.Save(ctx, st); err != nil {
		t.Fatal(err)
	}
	st, err = r.Get(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if !st.Wanted || st.Reason != "no line" || st.NextTryAt == nil || !st.NextTryAt.Equal(next) {
		t.Errorf("read back %+v", st)
	}

	// Zero values have to be written too, or a stopped claim starts again.
	st.Wanted, st.Status, st.Reason, st.NextTryAt = false, domain.NasNetNone, "", nil
	if err := r.Save(ctx, st); err != nil {
		t.Fatal(err)
	}
	st, _ = r.Get(ctx)
	if st.Wanted || st.Reason != "" || st.NextTryAt != nil {
		t.Errorf("the stop was not stored: %+v", st)
	}
	var rows int64
	if db.Model(&domain.NasNetVPN{}).Count(&rows); rows != 1 {
		t.Errorf("%d rows, want one", rows)
	}
}

// Every profile made before the free VPN existed is the person's own.
func TestVPNRepository_SourceDefaultsToOwn(t *testing.T) {
	ctx := context.Background()
	r := newVPNRepo(t)
	own, free := makeProfile("frankfurt"), makeProfile(domain.NasNetProfileName)
	free.Source = domain.VPNSourceNasNet
	for _, p := range []*domain.VPNProfile{own, free} {
		if err := r.Create(ctx, p); err != nil {
			t.Fatal(err)
		}
	}
	rows, err := r.List(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if rows[0].Source != domain.VPNSourceOwn || rows[1].Source != domain.VPNSourceNasNet {
		t.Errorf("sources = %q, %q", rows[0].Source, rows[1].Source)
	}
}
