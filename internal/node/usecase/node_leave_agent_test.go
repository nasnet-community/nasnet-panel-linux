package usecase

import (
	"context"
	"slices"
	"testing"

	"github.com/sirupsen/logrus"
	logtest "github.com/sirupsen/logrus/hooks/test"

	"github.com/nasnet-community/nasnet-panel-linux/internal/node/domain"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/logger"
)

type noTunnels struct{ *fakeNodeRepo }

func (noTunnels) ListReverseTunnelsByNode(context.Context, uint) ([]*domain.ReverseTunnel, error) {
	return nil, nil
}

// A caller that cleaned the server itself only wants the row gone.
func TestDeleteNodeLeavesTheAgent(t *testing.T) {
	hook := logtest.NewLocal(logger.GetLogger())
	t.Cleanup(func() { logger.GetLogger().ReplaceHooks(logrus.LevelHooks{}) })
	for _, leave := range []bool{false, true} {
		hook.Reset()
		repo := newFakeNodeRepo(&domain.Node{ID: 7, IP: "192.0.2.45", ConnectMode: domain.ConnectModeDirect})
		u := &nodeUsecase{nodeRepo: noTunnels{repo}}
		ctx := t.Context()
		if leave {
			ctx = LeaveAgent(ctx)
		}
		if err := u.DeleteNode(ctx, 7, true); err != nil || !repo.deleted[7] {
			t.Fatalf("leave %v: %v", leave, err)
		}
		tried := slices.ContainsFunc(hook.AllEntries(), func(e *logrus.Entry) bool {
			return e.Message == "[DeleteNode] Attempting to uninstall agent on remote node"
		})
		if tried == leave {
			t.Errorf("leave %v: tried to uninstall: %v", leave, tried)
		}
	}
}
