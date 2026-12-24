package usecase

import (
	"context"
	"errors"
	"slices"

	"github.com/nasnet-community/nasnet-panel-linux/internal/homevpn/domain"
	nodeDomain "github.com/nasnet-community/nasnet-panel-linux/internal/node/domain"
	nodeUC "github.com/nasnet-community/nasnet-panel-linux/internal/node/usecase"
	pb "github.com/nasnet-community/nasnet-panel-linux/pkg/agent/pb"
)

// ErrKept answers Advanced when it deletes a part of the VPN server.
var ErrKept = errors.New("Remove it under VPN server") //nolint:staticcheck // shown as it is

// ErrTunnelKept answers Advanced when it takes the people off their tunnel.
var ErrTunnelKept = errors.New("The VPN server needs its inbound in this tunnel") //nolint:staticcheck // shown as it is

// Kept is the node service for everybody else: what the VPN server is made of
// can't be deleted there.
func Kept(nodes nodeUC.NodeUsecase, s *Service) nodeUC.NodeUsecase {
	if s == nil {
		return nodes
	}
	return kept{nodes, s}
}

type kept struct {
	nodeUC.NodeUsecase
	s *Service
}

func (k kept) DeleteNode(ctx context.Context, id uint, force bool) error {
	if k.s.has(func(v server) bool { return v.VPS != nil && v.NodeID == id }) {
		return ErrKept
	}
	return k.NodeUsecase.DeleteNode(ctx, id, force)
}

// Nuke wipes the server and can take its row with it.
func (k kept) Nuke(ctx context.Context, id uint, opts nodeUC.NukeOptions, tell nodeUC.NukeEmitter) (*pb.NukeReport, error) {
	if !opts.DryRun && k.s.has(func(v server) bool { return v.VPS != nil && v.NodeID == id }) {
		return nil, ErrKept
	}
	return k.NodeUsecase.Nuke(ctx, id, opts, tell)
}

func (k kept) DeleteInbound(ctx context.Context, id uint) error {
	if k.s.has(func(v server) bool { return v.InboundID == id }) {
		return ErrKept
	}
	return k.NodeUsecase.DeleteInbound(ctx, id)
}

func (k kept) DeleteReverseTunnel(ctx context.Context, id uint) error {
	if k.s.has(func(v server) bool { return v.TunnelID == id }) {
		return ErrKept
	}
	return k.NodeUsecase.DeleteReverseTunnel(ctx, id)
}

// UpdateReverseTunnel leaves the people on it: without the tunnel's rule they
// could only leave from the VPS.
func (k kept) UpdateReverseTunnel(ctx context.Context, id uint, in *nodeDomain.ReverseTunnel) (*nodeUC.ReverseTunnelView, error) {
	if k.s.has(func(v server) bool {
		return v.TunnelID == id && (in.PortalInboundID == nil || *in.PortalInboundID != v.InboundID || !slices.Contains(in.InboundTags, v.Tag))
	}) {
		return nil, ErrTunnelKept
	}
	return k.NodeUsecase.UpdateReverseTunnel(ctx, id, in)
}

// has looks through everything the VPN server has built and not taken away yet.
func (s *Service) has(it func(server) bool) bool {
	v := s.now()
	all := v.Down
	if v.Server != nil {
		all = append(all, *v.Server)
	}
	if v.Job != nil && v.Job.Phase != domain.PhaseDone {
		all = append(all, v.Job.New)
	}
	return slices.ContainsFunc(all, func(v server) bool { return v.there() && it(v) })
}
