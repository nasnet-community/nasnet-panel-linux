package usecase

import (
	"context"
	"errors"
	"time"

	"github.com/nasnet-community/nasnet-panel-linux/internal/network/system"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/logger"
)

// eraseDeletedVPNs takes the keys of deleted VPNs off the disk. While a change
// can still be undone they are needed, so the health loop comes back for them.
func (u *networkUsecase) eraseDeletedVPNs(ctx context.Context) {
	if u.VPNRepo == nil || !u.eraseDue.Swap(false) {
		return
	}
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 30*time.Second)
	defer cancel()
	err := u.applier.Settled(ctx, u.VPNRepo.EraseDeleted)
	if err == nil {
		return
	}
	u.eraseDue.Store(true)
	if !errors.Is(err, system.ErrStillArmed) && !errors.Is(err, system.ErrNetworkBusy) {
		logger.GetLogger().WithError(err).Warn("[VPN] couldn't erase the keys of a deleted VPN, trying again")
	}
}
