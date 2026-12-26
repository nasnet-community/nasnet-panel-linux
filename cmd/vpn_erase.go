package cmd

import (
	"context"
	"errors"

	"gorm.io/gorm"

	networkDomain "github.com/nasnet-community/nasnet-panel-linux/internal/network/domain"
	networkRepo "github.com/nasnet-community/nasnet-panel-linux/internal/network/repository"
	networkSystem "github.com/nasnet-community/nasnet-panel-linux/internal/network/system"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/database"
)

// eraseOldVPNKeys clears up after older panels: they kept the keys of a deleted
// VPN in its row, in the snapshots and in the free space of the database.
func eraseOldVPNKeys(ctx context.Context, db *gorm.DB, paths networkSystem.Paths) error {
	var vpns int64
	if err := db.WithContext(ctx).Unscoped().Model(&networkDomain.VPNProfile{}).Count(&vpns).Error; err != nil {
		return err
	}
	// On a full disk the first can't work, the keys in the rows can go all the same
	err := database.DropLeftovers(ctx, db, vpns > 0)
	if vpns == 0 {
		return err
	}
	applier := &networkSystem.Applier{Paths: paths}
	return errors.Join(err, applier.Settled(ctx, networkRepo.NewVPNRepository(db).EraseDeleted))
}
