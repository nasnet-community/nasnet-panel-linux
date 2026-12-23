package cmd

import (
	"context"
	"errors"
	"slices"
	"sync"
	"sync/atomic"
	"testing"
	"testing/synctest"
	"time"

	accountUC "github.com/nasnet-community/nasnet-panel-linux/internal/account/usecase"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/events"
)

// noted is what the looks in the background leave for the test to read.
type noted[T any] struct {
	mu   sync.Mutex
	list []T
}

// add says how many there are now.
func (n *noted[T]) add(v T) int {
	n.mu.Lock()
	defer n.mu.Unlock()
	n.list = append(n.list, v)
	return len(n.list)
}

func (n *noted[T]) all() []T {
	n.mu.Lock()
	defer n.mu.Unlock()
	return slices.Clone(n.list)
}

func noFiles(context.Context, map[uint]bool) (int, int, error) { return 0, 0, nil }

// A server that is away isn't looked for by the clock. When it's back it is
// looked at then, and with nothing left nobody looks again.
func TestFlowsAreCaughtUpWhenAServerReturns(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		bus := events.NewEventBus()
		var looks noted[time.Duration]
		var home atomic.Bool
		start := time.Now()
		catchUpFlows(t.Context(), flowCatchUp{
			people: func(context.Context, *accountUC.FlowCatchUp) (time.Duration, int, error) {
				if looks.add(time.Since(start)); home.Load() {
					return 0, 0, nil
				}
				return 0, 1, nil
			},
			files: noFiles, bus: bus, first: 5 * time.Second, every: 10 * time.Minute,
		})
		synctest.Wait()
		if len(looks.all()) != 0 {
			t.Fatal("looked before the panel had its time to start")
		}
		time.Sleep(30 * 24 * time.Hour)
		bus.Publish(events.Event{Type: events.EventNodeOffline})
		synctest.Wait()
		if n := len(looks.all()); n != 1 {
			t.Fatalf("%d looks in a month at a server that is away, want 1", n)
		}
		home.Store(true)
		bus.Publish(events.Event{Type: events.EventNodeOnline, Payload: events.NodeStatusPayload{NodeID: 7}})
		synctest.Wait()
		if at := looks.all(); len(at) != 2 || bus.SubscriberCount() != 0 {
			t.Fatalf("looks at %v, %d still looking", at, bus.SubscriberCount())
		}
	})
}

// People go on when they ask for it, after an error too; a config that can't be
// read is tried less and less often, and the servers done are remembered.
func TestFlowsAreCaughtUpStepByStep(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		bus := events.NewEventBus()
		start := time.Now()
		var people, files noted[time.Duration]
		var seen noted[int]
		catchUpFlows(t.Context(), flowCatchUp{
			people: func(context.Context, *accountUC.FlowCatchUp) (time.Duration, int, error) {
				switch people.add(time.Since(start)) {
				case 2:
					return time.Minute, 0, errors.New("database is locked")
				case 4:
					return 0, 0, nil
				}
				return 5 * time.Second, 0, nil
			},
			files: func(_ context.Context, done map[uint]bool) (int, int, error) {
				seen.add(len(done))
				n := files.add(time.Since(start))
				done[uint(n)] = true
				return 4 - n, 0, nil
			},
			bus: bus, first: 5 * time.Second, every: 10 * time.Minute,
		})
		time.Sleep(time.Hour)
		synctest.Wait()
		if want := []time.Duration{5 * time.Second, 10 * time.Second, 70 * time.Second, 75 * time.Second}; !slices.Equal(people.all(), want) {
			t.Errorf("people at %v, want %v", people.all(), want)
		}
		if want := []time.Duration{5 * time.Second, 65 * time.Second, 665 * time.Second, 1265 * time.Second}; !slices.Equal(files.all(), want) {
			t.Errorf("configs at %v, want %v", files.all(), want)
		}
		if !slices.Equal(seen.all(), []int{0, 1, 2, 3}) {
			t.Errorf("done before each look: %v", seen.all())
		}
		if bus.SubscriberCount() != 0 {
			t.Error("still looking")
		}
	})
}
