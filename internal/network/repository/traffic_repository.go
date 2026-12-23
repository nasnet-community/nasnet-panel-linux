package repository

import (
	"context"

	"github.com/nasnet-community/nasnet-panel-linux/internal/network/domain"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

// TrafficRepository keeps the hours, the spans and the last counters.
type TrafficRepository interface {
	Counters(ctx context.Context) ([]domain.TrafficCounter, error)
	OpenSpans(ctx context.Context) ([]domain.PathSpan, error)
	// Flush adds hours to what is stored and overwrites spans and counters, all
	// or nothing: bytes counted twice are worse than bytes counted late.
	Flush(ctx context.Context, hours []domain.TrafficHour, spans []*domain.PathSpan, counters []domain.TrafficCounter) error
	HoursSince(ctx context.Context, since int64, kinds ...string) ([]domain.TrafficHour, error)
	// SpansSince returns the spans that ended after since, oldest first.
	SpansSince(ctx context.Context, since int64) ([]domain.PathSpan, error)
	Prune(ctx context.Context, before int64) error
}

type trafficRepository struct {
	db *gorm.DB
}

func NewTrafficRepository(db *gorm.DB) TrafficRepository {
	return &trafficRepository{db: db}
}

func (r *trafficRepository) Counters(ctx context.Context) ([]domain.TrafficCounter, error) {
	var rows []domain.TrafficCounter
	return rows, r.db.WithContext(ctx).Find(&rows).Error
}

func (r *trafficRepository) OpenSpans(ctx context.Context) ([]domain.PathSpan, error) {
	var rows []domain.PathSpan
	return rows, r.db.WithContext(ctx).Where("open = ?", true).Order("from_unix").Find(&rows).Error
}

func (r *trafficRepository) Flush(ctx context.Context, hours []domain.TrafficHour, spans []*domain.PathSpan, counters []domain.TrafficCounter) error {
	return r.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if len(hours) > 0 {
			err := tx.Clauses(clause.OnConflict{
				Columns: []clause.Column{{Name: "hour_unix"}, {Name: "kind"}, {Name: "subject"}},
				DoUpdates: clause.Assignments(map[string]any{
					"rx_bytes": gorm.Expr("network_traffic_hours.rx_bytes + EXCLUDED.rx_bytes"),
					"tx_bytes": gorm.Expr("network_traffic_hours.tx_bytes + EXCLUDED.tx_bytes"),
				}),
			}).Create(&hours).Error
			if err != nil {
				return err
			}
		}
		for _, s := range spans {
			if err := tx.Save(s).Error; err != nil {
				return err
			}
		}
		if len(counters) > 0 {
			return tx.Clauses(clause.OnConflict{UpdateAll: true}).Create(&counters).Error
		}
		return nil
	})
}

func (r *trafficRepository) HoursSince(ctx context.Context, since int64, kinds ...string) ([]domain.TrafficHour, error) {
	var rows []domain.TrafficHour
	return rows, r.db.WithContext(ctx).
		Where("hour_unix >= ? AND kind IN ?", since, kinds).Order("hour_unix").Find(&rows).Error
}

func (r *trafficRepository) SpansSince(ctx context.Context, since int64) ([]domain.PathSpan, error) {
	var rows []domain.PathSpan
	return rows, r.db.WithContext(ctx).
		Where("to_unix > ?", since).Order("from_unix, id").Find(&rows).Error
}

func (r *trafficRepository) Prune(ctx context.Context, before int64) error {
	db := r.db.WithContext(ctx)
	if err := db.Where("hour_unix < ?", before).Delete(&domain.TrafficHour{}).Error; err != nil {
		return err
	}
	if err := db.Where("to_unix < ?", before).Delete(&domain.PathSpan{}).Error; err != nil {
		return err
	}
	return db.Where("at_unix < ?", before).Delete(&domain.TrafficCounter{}).Error
}
