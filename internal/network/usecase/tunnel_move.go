package usecase

import (
	"context"
	"time"

	"github.com/nasnet-community/nasnet-panel-linux/internal/network/system"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/logger"
)

// endTunnelsWait is the longest a route change waits for this.
const endTunnelsWait = time.Second

// endTunnelsOnMove ends this router's own tunnel connections just before
// domestic traffic moves. Left alone they hang on the old way for a minute.
func (u *networkUsecase) endTunnelsOnMove(ctx context.Context, plan []domesticRoute) {
	way := u.wayOf(ctx, plan)
	if way == "" {
		return
	}
	u.healthMu.Lock()
	was := u.domesticWay
	u.domesticWay = way
	u.healthMu.Unlock()
	if was == "" || was == way || u.TunnelEnds == nil {
		return
	}
	ctx, cancel := context.WithTimeout(ctx, endTunnelsWait)
	defer cancel()
	done := make(chan error, 1)
	go func() { done <- u.endTunnels(ctx) }()
	var err error
	select {
	case err = <-done:
	case <-ctx.Done():
		err = ctx.Err()
	}
	if err != nil {
		logger.GetLogger().WithError(err).Info("[Network] Couldn't end the tunnels' connections before the move, they follow later by themselves")
	}
}

func (u *networkUsecase) endTunnels(ctx context.Context) error {
	ends, err := u.TunnelEnds(ctx)
	if err != nil || len(ends) == 0 {
		return err
	}
	end := u.EndTCP
	if end == nil {
		end = system.EndTCP
	}
	_, err = end(ctx, ends)
	return err
}

// wayOf is what carries domestic traffic under this plan: the first line with a
// route. "" while there is none, or while that line's route isn't ours to say.
func (u *networkUsecase) wayOf(ctx context.Context, plan []domesticRoute) string {
	for _, r := range plan {
		if !u.domesticReady(r) {
			return ""
		}
		switch r.Via {
		case viaOwn:
			return r.Up.IfName
		case viaSibling:
			return r.Sibling.Up.IfName
		case viaPool:
			if len(u.domesticPoolNexthops(ctx)) == 0 {
				return ""
			}
			return "pool"
		}
	}
	return ""
}
