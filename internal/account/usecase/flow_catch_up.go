package usecase

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/nasnet-community/nasnet-panel-linux/internal/account/domain"
	nodeDomain "github.com/nasnet-community/nasnet-panel-linux/internal/node/domain"
	provDomain "github.com/nasnet-community/nasnet-panel-linux/internal/provisioning/domain"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/logger"
	"gorm.io/gorm"
)

const (
	// catchUpBatch is how many tasks may wait when catch-up work is added. The
	// queue takes 20 a round, so whatever somebody does now still fits in the next one.
	catchUpBatch = 10
	catchUpStep  = 5 * time.Second
	// catchUpRetry is for whoever a server doesn't take. They have waited since
	// v1.4.0, so a slow one will do.
	catchUpRetry = 10 * time.Minute
)

// FlowCatchUp is how far each server is. The zero value starts from the beginning.
type FlowCatchUp struct {
	servers map[uint]*catchUpServer
}

type catchUpServer struct {
	asked   bool // the people were looked up
	done    bool
	people  []uint // still to tell
	told    []uint // the last few, to see how it went
	some    bool   // somebody was told since the people were looked up
	works   bool   // the last few got through
	refused bool   // the first one didn't
	until   time.Time
}

// Back starts again with a server that was away.
func (c *FlowCatchUp) Back(nodeID uint) {
	if s := c.servers[nodeID]; s != nil && !s.done {
		*s = catchUpServer{}
	}
}

func (c *FlowCatchUp) server(id uint) *catchUpServer {
	if c.servers == nil {
		c.servers = map[uint]*catchUpServer{}
	}
	if c.servers[id] == nil {
		c.servers[id] = &catchUpServer{}
	}
	return c.servers[id]
}

// CatchUpFlows tells servers about the next few people they were last told
// another VLESS flow for than their link has: v1.4.0 saved most without one, and
// gave the running Xray what was saved. The accounts stay as they are; what the
// queue has done says who is left. again is when to go on, 0 if only the servers
// that are away are left; away counts those.
func (u *accountUsecase) CatchUpFlows(ctx context.Context, c *FlowCatchUp) (again time.Duration, away int, err error) {
	nodes, err := u.nodeRepo.ListActiveNodes(ctx)
	if err != nil {
		return catchUpRetry, 0, err
	}
	for _, node := range nodes {
		s := c.server(node.ID)
		// The built-in Xray read its file when the panel started.
		if s.done || node.IsLocal() {
			continue
		}
		if !node.IsOnline {
			c.Back(node.ID)
			away++
			continue
		}
		rest := time.Until(s.until)
		if rest <= 0 {
			var failed error
			if rest, failed = u.catchUpServer(ctx, node, s); failed != nil {
				rest, err = catchUpRetry, failed
				s.until = time.Now().Add(rest)
			}
		}
		if !s.done && (again == 0 || rest < again) {
			again = rest
		}
	}
	return again, away, err
}

// catchUpServer is one step for one server, and says when the next one is due.
func (u *accountUsecase) catchUpServer(ctx context.Context, node *nodeDomain.Node, s *catchUpServer) (time.Duration, error) {
	rest := func(d time.Duration) (time.Duration, error) {
		s.until = time.Now().Add(d)
		return d, nil
	}
	if len(s.told) > 0 {
		runs, err := u.lastAdds(ctx, s)
		if err != nil {
			return 0, err
		}
		if runs {
			return catchUpStep, nil
		}
		if !s.works {
			first := !s.refused
			if s.refused = true; first {
				return rest(time.Minute)
			}
			return rest(catchUpRetry)
		}
		s.refused = false
	}
	if len(s.people) == 0 {
		// The first look, or one more when all of them were told.
		people, waiting, err := u.toldAnotherFlow(ctx, node)
		if err != nil {
			return 0, err
		}
		if s.asked && !s.some {
			people = nil // nobody the server should have
		}
		if len(people)+waiting == 0 {
			s.done = true
			return 0, nil
		}
		if s.asked || len(people) == 0 {
			*s = catchUpServer{}
			return rest(catchUpRetry)
		}
		s.asked, s.people = true, people
		logger.GetLogger().WithField("node_id", node.ID).WithField("people", len(people)).
			Info("[CatchUpFlows] Telling this server the VLESS flow that is in people's links, a few at a time")
	}
	due, err := u.provService.Due(ctx, catchUpBatch)
	if err != nil {
		return 0, err
	}
	// One goes first: each try at a server that hangs holds up the queue.
	room := catchUpBatch - due
	if !s.works {
		room = min(room, 1)
	}
	return catchUpStep, u.tellNext(ctx, node, s, room)
}

// lastAdds is whether the last people told are still in the queue, and notes if
// the server took any of them.
func (u *accountUsecase) lastAdds(ctx context.Context, s *catchUpServer) (bool, error) {
	adds, err := u.provService.LastAdds(ctx, s.told)
	if err != nil {
		return false, err
	}
	failed := 0
	for _, status := range adds {
		switch status {
		case provDomain.StatusPending, provDomain.StatusProcessing:
			return true, nil
		case provDomain.StatusFailed:
			failed++
		}
	}
	s.works = failed < len(s.told)
	s.told = nil
	return false, nil
}

func (u *accountUsecase) tellNext(ctx context.Context, node *nodeDomain.Node, s *catchUpServer, room int) error {
	for ; len(s.people) > 0 && len(s.told) < room; s.people = s.people[1:] {
		a, err := u.accountRepo.FindByID(ctx, s.people[0])
		if err != nil && !errors.Is(err, gorm.ErrRecordNotFound) {
			return err
		}
		// Deleted, paused or moved since the look.
		if err != nil || !onServer(a, node.ID) {
			continue
		}
		if err := u.provService.EnqueueAddUser(ctx, a, fmt.Sprintf("%s:%d", node.IP, node.APIPort)); err != nil {
			return err
		}
		s.told, s.some = append(s.told, a.ID), true
	}
	return nil
}

func (u *accountUsecase) toldAnotherFlow(ctx context.Context, node *nodeDomain.Node) (people []uint, waiting int, err error) {
	for i := range node.Inbounds {
		in := &node.Inbounds[i]
		if in.IsDisabled || !strings.EqualFold(in.Protocol, "vless") {
			continue
		}
		ids, n, err := u.provService.ToldAnotherFlow(ctx, in.ID, in.UserFlow())
		if err != nil {
			return nil, 0, err
		}
		people, waiting = append(people, ids...), waiting+n
	}
	return people, waiting, nil
}

// onServer is whether a config push would put this person on that server.
func onServer(a *domain.Account, nodeID uint) bool {
	return a.Status == domain.AccountStatusActive && a.Inbound != nil && a.Inbound.NodeID == nodeID && !a.Inbound.IsDisabled &&
		(a.Subscription == nil || a.Subscription.GrantsAccess())
}

// CorrectWaitingFlows puts the flow of the link in what an older panel left in
// the queue. It has to be over before the queue starts.
func (u *accountUsecase) CorrectWaitingFlows(ctx context.Context) error {
	ids, err := u.provService.WaitingInbounds(ctx)
	if err != nil {
		return err
	}
	inbounds, err := u.nodeRepo.FindInboundsByIDs(ctx, ids)
	if err != nil {
		return err
	}
	for _, in := range inbounds {
		if !strings.EqualFold(in.Protocol, "vless") {
			continue
		}
		if err := u.provService.CorrectWaiting(ctx, in.ID, in.UserFlow()); err != nil {
			return err
		}
	}
	return nil
}
