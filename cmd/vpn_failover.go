package cmd

import (
	"cmp"
	"errors"
	"slices"

	"gorm.io/gorm"

	networkDomain "github.com/nasnet-community/nasnet-panel-linux/internal/network/domain"
	networkUC "github.com/nasnet-community/nasnet-panel-linux/internal/network/usecase"
	settingDomain "github.com/nasnet-community/nasnet-panel-linux/internal/setting/domain"
)

// moveToVPNFailover makes failover the way several VPNs are used, once, on the
// first start that knows roles. "Share evenly" used to be there without anyone
// choosing it, so only a home that shares right now keeps it: an update must not
// change how its traffic goes.
func moveToVPNFailover(db *gorm.DB) error {
	return db.Transaction(func(tx *gorm.DB) error {
		var on []networkDomain.VPNProfile
		if err := tx.Where("enabled").Find(&on).Error; err != nil {
			return err
		}
		var way settingDomain.Setting
		err := tx.First(&way, "key = ?", networkUC.PoolStrategyKey).Error
		missing := errors.Is(err, gorm.ErrRecordNotFound)
		if err != nil && !missing {
			return err
		}
		shares := missing || way.Value == string(networkUC.StrategySpread)
		switch {
		case len(on) > 1 && missing:
			way = settingDomain.Setting{Key: networkUC.PoolStrategyKey, Value: string(networkUC.StrategySpread),
				Type: "string", Category: "router"}
			err = tx.Create(&way).Error
		case len(on) < 2 && shares && !missing:
			err = tx.Model(&way).Update("value", string(networkUC.StrategyOrder)).Error
		default:
			err = nil // chosen before, or filled in by the defaults
		}
		if err != nil {
			return err
		}
		// Older panels could leave two on one place.
		slot := func(p networkDomain.VPNProfile) int {
			if p.WGSlot == nil {
				return networkDomain.MaxEnabledProfiles
			}
			return *p.WGSlot
		}
		slices.SortStableFunc(on, func(a, b networkDomain.VPNProfile) int {
			return cmp.Or(cmp.Compare(a.Priority, b.Priority), cmp.Compare(slot(a), slot(b)))
		})
		for i := range on {
			if err := tx.Model(&on[i]).UpdateColumn("priority", i).Error; err != nil {
				return err
			}
		}
		return nil
	})
}
