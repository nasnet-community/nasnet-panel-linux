package cmd

import (
	"context"
	"time"

	"gorm.io/gorm"

	"github.com/nasnet-community/nasnet-panel-linux/internal/agent/stats"
	networkSystem "github.com/nasnet-community/nasnet-panel-linux/internal/network/system"
	nodeRepository "github.com/nasnet-community/nasnet-panel-linux/internal/node/repository"
	overviewRepo "github.com/nasnet-community/nasnet-panel-linux/internal/serveroverview/repository"
	overviewUC "github.com/nasnet-community/nasnet-panel-linux/internal/serveroverview/usecase"
)

func newServerOverview(db *gorm.DB, nodes nodeRepository.NodeRepository, baseURL, backupDir string) overviewUC.Usecase {
	machine := stats.NewCollector("/")
	return overviewUC.New(overviewUC.Deps{
		Repo:      overviewRepo.New(db),
		BackupDir: backupDir,
		Booted: func() time.Time {
			_, at := networkSystem.Boot()
			return at
		},
		Machine: func(ctx context.Context) (cpu, memory, disk float64) {
			s, err := machine.CollectQuick(ctx)
			if err != nil {
				return 0, 0, 0
			}
			return s.CPUUsagePercent, s.MemoryUsagePercent, s.DiskUsagePercent
		},
		Address: func(ctx context.Context, nodeID uint) string {
			n, err := nodes.GetNode(ctx, nodeID)
			if err != nil {
				return ""
			}
			return tunnelHost(n, baseURL)
		},
	})
}
