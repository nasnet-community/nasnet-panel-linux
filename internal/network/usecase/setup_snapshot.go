package usecase

import (
	"context"
	"errors"

	"github.com/nasnet-community/nasnet-panel-linux/internal/network/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/network/repository"
	"github.com/nasnet-community/nasnet-panel-linux/internal/network/system"
)

// NewSnapshotter is shared by the panel and the rollback timer, so both save
// and restore the same things.
func NewSnapshotter(d Deps) *system.Snapshotter {
	snap := &system.Snapshotter{Backend: d.Backend, Nft: d.Nft, Paths: d.Paths, Links: d.Links}
	if d.IfRepo != nil {
		snap.CaptureInterfaces = func(ctx context.Context) ([]domain.InterfaceIntent, error) {
			return repository.CaptureInterfaceIntent(ctx, d.IfRepo.DB())
		}
		snap.RestoreInterfaces = func(ctx context.Context, rows []domain.InterfaceIntent) error {
			return repository.RestoreInterfaceIntent(ctx, d.IfRepo.DB(), rows)
		}
	}
	if d.LANRepo != nil {
		snap.CaptureLAN, snap.RestoreLAN = d.LANRepo.Get, d.LANRepo.Save
		snap.RestorePanelAccess = d.LANRepo.SetPanelHomeOnly
	}
	if d.DNSRepo != nil {
		snap.CaptureDNS, snap.RestoreDNS = d.DNSRepo.Settings, d.DNSRepo.SaveSettings
	}
	if d.VPNRepo != nil {
		snap.CapturePool = d.VPNRepo.Enabled
		snap.RestorePool = newVPNPoolRestorer(d)
		snap.DropProfiles = func(ctx context.Context, ids []uint) error {
			var errs []error
			for _, id := range ids {
				if err := d.VPNRepo.Delete(ctx, id); err != nil && !errors.Is(err, domain.ErrProfileNotFound) {
					errs = append(errs, err)
				}
			}
			return errors.Join(errs...)
		}
	}
	if d.WifiRepo != nil {
		snap.CaptureWifi, snap.RestoreWifi = d.WifiRepo.List, d.WifiRepo.ReplaceAll
	}
	if d.WifiNetworks != nil {
		snap.CaptureWifiNetworks, snap.RestoreWifiNetworks = d.WifiNetworks.List, d.WifiNetworks.ReplaceAll
	}
	if d.NasNetRepo != nil {
		snap.RestoreNasNet = func(ctx context.Context, was *domain.NasNetVPN) error {
			return restoreNasNet(ctx, d, was)
		}
	}
	return snap
}

// restoreNasNet puts the claim back as it was. A VPN fetched since then goes:
// nobody asked for it before.
func restoreNasNet(ctx context.Context, d Deps, was *domain.NasNetVPN) error {
	now, err := d.NasNetRepo.Get(ctx)
	if err != nil {
		return err
	}
	row := domain.NasNetVPN{NodeID: 1, Status: domain.NasNetNone}
	if was != nil {
		row = *was
	}
	if now.ProfileID != 0 && now.ProfileID != row.ProfileID && d.VPNRepo != nil {
		if err := d.VPNRepo.Delete(ctx, now.ProfileID); err != nil && !errors.Is(err, domain.ErrProfileNotFound) {
			return err
		}
	}
	row.ID, row.CreatedAt = now.ID, now.CreatedAt
	return d.NasNetRepo.Save(ctx, &row)
}
