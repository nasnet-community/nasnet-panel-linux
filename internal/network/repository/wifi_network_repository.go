package repository

import (
	"context"

	"gorm.io/gorm"

	"github.com/nasnet-community/nasnet-panel-linux/internal/network/domain"
)

// WifiNetworkRepository holds the networks next to the home's own.
type WifiNetworkRepository interface {
	List(ctx context.Context) ([]domain.WifiNetwork, error)
	Save(ctx context.Context, n *domain.WifiNetwork) error
	Delete(ctx context.Context, id uint) error
	// ReplaceAll is for an undo. The numbers stay: interface names come from them.
	ReplaceAll(ctx context.Context, rows []domain.WifiNetwork) error
}

type wifiNetworkRepository struct{ db *gorm.DB }

func NewWifiNetworkRepository(db *gorm.DB) WifiNetworkRepository {
	return &wifiNetworkRepository{db: db}
}

func (r *wifiNetworkRepository) List(ctx context.Context) ([]domain.WifiNetwork, error) {
	rows := []domain.WifiNetwork{}
	err := r.db.WithContext(ctx).Order("id").Find(&rows).Error
	return rows, err
}

func (r *wifiNetworkRepository) Save(ctx context.Context, n *domain.WifiNetwork) error {
	if n.ID == 0 {
		return r.db.WithContext(ctx).Select("*").Omit("ID").Create(n).Error
	}
	return r.db.WithContext(ctx).Model(&domain.WifiNetwork{}).Where("id = ?", n.ID).
		Select("SSID", "PSK", "Band", "Route", "Hidden", "Guest", "Enabled").Updates(n).Error
}

func (r *wifiNetworkRepository) Delete(ctx context.Context, id uint) error {
	return r.db.WithContext(ctx).Delete(&domain.WifiNetwork{}, id).Error
}

func (r *wifiNetworkRepository) ReplaceAll(ctx context.Context, rows []domain.WifiNetwork) error {
	return r.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := tx.Where("1 = 1").Delete(&domain.WifiNetwork{}).Error; err != nil {
			return err
		}
		for i := range rows {
			row := rows[i]
			if err := tx.Select("*").Create(&row).Error; err != nil {
				return err
			}
		}
		return nil
	})
}
