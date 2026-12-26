package repository

import (
	"context"

	"github.com/nasnet-community/nasnet-panel-linux/internal/network/domain"
	"gorm.io/gorm"
)

// DomesticAddrRepository holds what was added to the domestic list by hand.
type DomesticAddrRepository interface {
	List(ctx context.Context) ([]domain.DomesticAddr, error)
	Save(ctx context.Context, a *domain.DomesticAddr) error
	Delete(ctx context.Context, id uint) error
}

type domesticAddrRepository struct{ db *gorm.DB }

func NewDomesticAddrRepository(db *gorm.DB) DomesticAddrRepository {
	return &domesticAddrRepository{db: db}
}

func (r *domesticAddrRepository) List(ctx context.Context) ([]domain.DomesticAddr, error) {
	rows := []domain.DomesticAddr{}
	return rows, r.db.WithContext(ctx).Order("id").Find(&rows).Error
}

func (r *domesticAddrRepository) Save(ctx context.Context, a *domain.DomesticAddr) error {
	a.NodeID = 1
	if a.ID == 0 {
		return r.db.WithContext(ctx).Create(a).Error
	}
	res := r.db.WithContext(ctx).Model(&domain.DomesticAddr{}).Where("id = ?", a.ID).
		Select("Address", "Note").Updates(a)
	if res.Error == nil && res.RowsAffected == 0 {
		return gorm.ErrRecordNotFound
	}
	return res.Error
}

func (r *domesticAddrRepository) Delete(ctx context.Context, id uint) error {
	return r.db.WithContext(ctx).Delete(&domain.DomesticAddr{}, id).Error
}
