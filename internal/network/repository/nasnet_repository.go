package repository

import (
	"context"
	"errors"

	"github.com/nasnet-community/nasnet-panel-linux/internal/network/domain"
	"gorm.io/gorm"
)

// NasNetRepository holds the claim of the free VPN, one row per node.
type NasNetRepository interface {
	// Get never returns nil: with no row, nobody asked for the VPN yet.
	Get(ctx context.Context) (*domain.NasNetVPN, error)
	Save(ctx context.Context, st *domain.NasNetVPN) error
}

type nasnetRepository struct {
	db *gorm.DB
}

func NewNasNetRepository(db *gorm.DB) NasNetRepository {
	return &nasnetRepository{db: db}
}

func (r *nasnetRepository) Get(ctx context.Context) (*domain.NasNetVPN, error) {
	var st domain.NasNetVPN
	err := r.db.WithContext(ctx).Where("node_id = ?", 1).First(&st).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return &domain.NasNetVPN{NodeID: 1, Status: domain.NasNetNone}, nil
	}
	if err != nil {
		return nil, err
	}
	return &st, nil
}

func (r *nasnetRepository) Save(ctx context.Context, st *domain.NasNetVPN) error {
	return r.db.WithContext(ctx).Save(st).Error
}
