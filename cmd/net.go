package cmd

import (
	"context"
	"errors"
	"fmt"
	"os"

	"github.com/nasnet-community/nasnet-panel-linux/config"
	"github.com/nasnet-community/nasnet-panel-linux/internal/network/repository"
	"github.com/nasnet-community/nasnet-panel-linux/internal/network/system"
	"github.com/nasnet-community/nasnet-panel-linux/internal/network/usecase"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/database"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/nft"
	"github.com/spf13/cobra"
	"gorm.io/gorm"
)

func newNetCmd() *cobra.Command {
	net := &cobra.Command{
		Use:   "net",
		Short: "Network administration",
	}

	var ifExpired bool
	rollback := &cobra.Command{
		Use:   "rollback",
		Short: "Revert the last network apply",
		Long: `Revert the last network apply from its snapshot.

With --if-expired this exits 0 immediately unless /var/lib/nasnet/net-pending.json
holds an unconfirmed deadline that has passed. That is how nasnet-netrollback.timer
calls it, every 10 seconds, so the no-op path must stay cheap.

This lives outside the panel deliberately: a bad network apply is most likely to
break the panel itself, and a dead-man held by the panel process would die with
it. The same check runs at boot before the reconciler, so a reboot mid-apply
reverts too.`,
		RunE: func(_ *cobra.Command, _ []string) error {
			return runNetRollback(ifExpired)
		},
	}
	rollback.Flags().BoolVar(&ifExpired, "if-expired", false,
		"exit 0 unless an unconfirmed apply deadline has passed")

	net.AddCommand(rollback)
	return net
}

func statePaths() system.Paths {
	p := system.DefaultPaths()
	if d := os.Getenv("NASNET_STATE_DIR"); d != "" {
		p.StateDir = d
	}
	return p
}

// netApplyPending: a network apply waits for confirmation, so an update
// must wait too.
func netApplyPending() bool {
	m, err := system.ReadMarker(statePaths())
	return err == nil && m != nil
}

// rollbackApplier puts everything back on its own: the panel may be dead.
func rollbackApplier(db *gorm.DB, backend system.Backend, paths system.Paths) *system.Applier {
	return &system.Applier{
		Snap: usecase.NewSnapshotter(usecase.Deps{
			Backend:      backend,
			Nft:          nft.NewManager(nft.NewCmdApplier("")),
			Paths:        paths,
			IfRepo:       repository.NewInterfaceRepository(db),
			LANRepo:      repository.NewLANRepository(db),
			VPNRepo:      repository.NewVPNRepository(db),
			WifiRepo:     repository.NewWifiRepository(db),
			WifiNetworks: repository.NewWifiNetworkRepository(db),
			NasNetRepo:   repository.NewNasNetRepository(db),
			DNSRepo:      repository.NewDNSRepository(db),
			DomesticRepo: repository.NewDomesticAddrRepository(db),
		}),
		Repo:   repository.NewApplyRepository(db),
		Paths:  paths,
		Reload: system.ReloadNetworkd,
	}
}

// rollbackDue looks for something to do. It never opens the DB to find that out.
func rollbackDue(paths system.Paths, ifExpired bool) (*system.Marker, bool, error) {
	m, err := system.ReadMarker(paths)
	switch {
	case errors.Is(err, system.ErrMarkerBroken):
		return nil, true, nil // the database knows what it was about
	case err != nil:
		return nil, false, fmt.Errorf("read marker: %w", err)
	}
	return m, m != nil && (!ifExpired || m.Expired(system.Now())), nil
}

func runNetRollback(ifExpired bool) error {
	paths := statePaths()

	m, due, err := rollbackDue(paths, ifExpired)
	if err != nil || !due {
		return err
	}

	cfg := config.Load()
	db, err := database.Connect(&cfg.Database)
	if err != nil {
		return fmt.Errorf("connect database: %w", err)
	}

	backend, err := system.NewNetlinkBackend()
	if err != nil {
		return fmt.Errorf("netlink backend: %w", err)
	}

	ctx := context.Background()
	did, err := rollbackApplier(db, backend, paths).Rollback(ctx, ifExpired)
	if err != nil {
		return fmt.Errorf("rollback: %w", err)
	}
	if did {
		// The kernel is back but the intent is not: an armed firewall would
		// re-apply the very change just reverted for cutting the operator off.
		if err := repository.NewLANRepository(db).DisarmInputFirewall(ctx); err != nil {
			fmt.Fprintf(os.Stderr, "nasnet: could not disarm the input firewall: %v\n", err)
		}
		which := "the last network apply"
		if m != nil {
			which = fmt.Sprintf("network apply %d", m.PlanID)
		}
		fmt.Fprintf(os.Stderr, "nasnet: reverted %s (confirm window expired)\n", which)
	}
	return nil
}
