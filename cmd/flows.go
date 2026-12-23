package cmd

import (
	"context"
	"time"

	accountUC "github.com/nasnet-community/nasnet-panel-linux/internal/account/usecase"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/events"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/logger"
)

type flowCatchUp struct {
	// people tells servers about those they were told another VLESS flow for than
	// their link has, files rewrites the configs that have it wrong.
	people func(context.Context, *accountUC.FlowCatchUp) (again time.Duration, away int, err error)
	files  func(context.Context, map[uint]bool) (left, away int, err error)
	bus    *events.EventBus
	first  time.Duration
	every  time.Duration // the longest wait for a config that couldn't be read
}

// catchUpFlows puts right what panels up to v1.4.0 left on servers, behind
// everything else the panel does.
func catchUpFlows(ctx context.Context, c flowCatchUp) {
	done, wait := map[uint]bool{}, c.first
	go lookUntilDone(ctx, c.bus, "flow-files", c.first, func(uint) (time.Duration, int, error) {
		left, away, err := c.files(ctx, done)
		if left == 0 && err == nil {
			return 0, away, nil
		}
		wait = min(12*wait, c.every)
		return wait, away, err
	})
	var servers accountUC.FlowCatchUp
	go lookUntilDone(ctx, c.bus, "flow-people", c.first, func(back uint) (time.Duration, int, error) {
		servers.Back(back)
		return c.people(ctx, &servers)
	})
}

// lookUntilDone calls look whenever it asks to be called again, and when a
// server is back, until nothing is left and no server is away.
func lookUntilDone(ctx context.Context, bus *events.EventBus, id string, again time.Duration, look func(back uint) (again time.Duration, away int, err error)) {
	online := bus.SubscribeFiltered(id, func(e events.Event) bool { return e.Type == events.EventNodeOnline })
	defer bus.Unsubscribe(id)
	for {
		var later <-chan time.Time
		if again > 0 {
			later = time.After(again)
		}
		var back uint
		select {
		case <-ctx.Done():
			return
		case e, open := <-online:
			if !open {
				return
			}
			if p, ok := e.Payload.(events.NodeStatusPayload); ok {
				back = p.NodeID
			}
		case <-later:
		}
		var away int
		var err error
		again, away, err = look(back)
		if ctx.Err() != nil {
			return
		}
		if err != nil {
			logger.GetLogger().WithError(err).WithField("job", id).Warn("[flows] Couldn't check what servers have, trying again later")
		} else if again == 0 && away == 0 {
			return
		}
	}
}
