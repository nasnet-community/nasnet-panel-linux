package usecase

import (
	"context"
	"encoding/json"
	"strings"
	"time"

	"github.com/nasnet-community/nasnet-panel-linux/internal/node/domain"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/logger"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/xray"
)

// RewriteWrongFlows sends a server its config again when the file its Xray
// starts from has another VLESS flow for somebody than their link; v1.4.0 left
// such files behind. done keeps the servers already looked at, so none is
// restarted twice. left counts those to try again, away those that have to come
// back first.
func (u *nodeUsecase) RewriteWrongFlows(ctx context.Context, done map[uint]bool) (left, away int, err error) {
	nodes, err := u.nodeRepo.ListActiveNodes(ctx)
	if err != nil {
		return 0, 0, err
	}
	for _, node := range nodes {
		if done[node.ID] {
			continue
		}
		if !node.IsOnline {
			away++
			continue
		}
		// A push would start an Xray somebody stopped.
		if node.XrayStopped || !u.rewriteWrongFlows(ctx, node, u.runningConfig, u.pushConfigToAgent) {
			left++
			continue
		}
		done[node.ID] = true
	}
	return left, away, nil
}

// rewriteWrongFlows is false when the server didn't answer. One that did isn't
// tried again: a config its Xray refuses would restart it over and over.
func (u *nodeUsecase) rewriteWrongFlows(ctx context.Context, node *domain.Node,
	read func(context.Context, *domain.Node) (string, error), push func(context.Context, *domain.Node) error) bool {
	ctx, cancel := context.WithTimeout(ctx, time.Minute)
	defer cancel()
	log := logger.GetLogger().WithField("node_id", node.ID)

	running, err := read(ctx, node)
	if err != nil {
		log.WithError(err).Debug("[RewriteWrongFlows] Server not reached, trying again later")
		return false
	}
	users, err := u.nodeUsers(ctx, node)
	if err != nil {
		log.WithError(err).Warn("[RewriteWrongFlows] Couldn't read the people of this server")
		return false
	}
	n := wrongFlows(running, users)
	if n == 0 {
		return true
	}
	log.WithField("people", n).Warn("[RewriteWrongFlows] Xray's file has another VLESS flow than these people's links; sending the config again, which restarts Xray once")
	if err := push(ctx, node); err != nil {
		log.WithError(err).Error("[RewriteWrongFlows] The config wasn't accepted")
	}
	return true
}

func (u *nodeUsecase) runningConfig(ctx context.Context, node *domain.Node) (string, error) {
	client, err := u.getAgentClient(node)
	if err != nil {
		return "", err
	}
	defer closeAgentClient(client)
	running, _, err := client.GetCurrentConfig(ctx)
	return running, err
}

// wrongFlows counts the people whose flow in a running config isn't the one they
// should have. Somebody missing from it is the queue's business.
func wrongFlows(running string, users map[string][]*xray.User) int {
	var cfg struct {
		Inbounds []struct {
			Tag      string
			Protocol string
			Settings struct {
				Clients []struct{ Email, Flow string }
			}
		}
	}
	if json.Unmarshal([]byte(running), &cfg) != nil {
		return 0
	}
	n := 0
	for _, in := range cfg.Inbounds {
		if !strings.EqualFold(in.Protocol, "vless") {
			continue
		}
		want := map[string]string{}
		for _, p := range users[in.Tag] {
			want[p.Email] = p.Flow
		}
		for _, c := range in.Settings.Clients {
			if flow, ok := want[c.Email]; ok && flow != c.Flow {
				n++
			}
		}
	}
	return n
}
