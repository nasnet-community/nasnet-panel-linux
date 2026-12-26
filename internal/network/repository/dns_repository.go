package repository

import (
	"context"
	"errors"

	"github.com/nasnet-community/nasnet-panel-linux/internal/network/domain"
	"gorm.io/gorm"
)

// DNSRepository holds the DNS page: one settings row and the home's own names.
type DNSRepository interface {
	// Settings never returns nil: with no row everything is Automatic.
	Settings(ctx context.Context) (*domain.DNSSettings, error)
	SaveSettings(ctx context.Context, s *domain.DNSSettings) error

	Records(ctx context.Context) ([]domain.DNSRecord, error)
	SaveRecord(ctx context.Context, r *domain.DNSRecord) error
	DeleteRecord(ctx context.Context, id uint) error
}

type dnsRepository struct{ db *gorm.DB }

func NewDNSRepository(db *gorm.DB) DNSRepository { return &dnsRepository{db: db} }

func (r *dnsRepository) Settings(ctx context.Context) (*domain.DNSSettings, error) {
	var s domain.DNSSettings
	err := r.db.WithContext(ctx).Where("node_id = ?", 1).First(&s).Error
	if err != nil && !errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, err
	}
	// The page reads lists, never null.
	if s.Foreign == nil {
		s.Foreign = []string{}
	}
	if s.Domestic == nil {
		s.Domestic = []string{}
	}
	return &s, nil
}

func (r *dnsRepository) SaveSettings(ctx context.Context, s *domain.DNSSettings) error {
	now, err := r.Settings(ctx)
	if err != nil {
		return err
	}
	row := *s
	row.ID, row.NodeID, row.CreatedAt = now.ID, 1, now.CreatedAt
	return r.db.WithContext(ctx).Save(&row).Error
}

func (r *dnsRepository) Records(ctx context.Context) ([]domain.DNSRecord, error) {
	rows := []domain.DNSRecord{}
	return rows, r.db.WithContext(ctx).Order("name").Find(&rows).Error
}

func (r *dnsRepository) SaveRecord(ctx context.Context, rec *domain.DNSRecord) error {
	rec.NodeID = 1
	if rec.ID == 0 {
		on := rec.Enabled
		if err := r.db.WithContext(ctx).Create(rec).Error; err != nil || on {
			return err
		}
		// The column's default would switch it on.
		rec.Enabled = false
	}
	res := r.db.WithContext(ctx).Model(&domain.DNSRecord{}).Where("id = ?", rec.ID).
		Select("Name", "Address", "Enabled").Updates(rec)
	if res.Error == nil && res.RowsAffected == 0 {
		return gorm.ErrRecordNotFound
	}
	return res.Error
}

func (r *dnsRepository) DeleteRecord(ctx context.Context, id uint) error {
	return r.db.WithContext(ctx).Delete(&domain.DNSRecord{}, id).Error
}
