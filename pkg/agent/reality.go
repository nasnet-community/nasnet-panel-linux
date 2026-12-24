package agent

import (
	"context"

	"github.com/nasnet-community/nasnet-panel-linux/pkg/agent/pb"
)

// RealityDestClient is optional so callers can fall back when an older agent
// does not know the RPC.
type RealityDestClient interface {
	ProbeRealityDest(context.Context, *pb.RealityDestProbeRequest) (*pb.RealityDestProbeResponse, error)
}

// RealityScanClient is optional for the same reason.
type RealityScanClient interface {
	ScanRealityTargets(context.Context, *pb.RealityScanRequest) (*pb.RealityScanResponse, error)
}

func (c *Client) ProbeRealityDest(ctx context.Context, req *pb.RealityDestProbeRequest) (*pb.RealityDestProbeResponse, error) {
	return c.client.ProbeRealityDest(ctx, req)
}

// ScanRealityTargets has the agent look for REALITY targets in one range.
// An agent from before it answers Unimplemented.
func (c *Client) ScanRealityTargets(ctx context.Context, req *pb.RealityScanRequest) (*pb.RealityScanResponse, error) {
	return c.client.ScanRealityTargets(ctx, req)
}

func (c *ReverseClient) ScanRealityTargets(ctx context.Context, req *pb.RealityScanRequest) (*pb.RealityScanResponse, error) {
	var resp pb.RealityScanResponse
	err := c.sendUnary(ctx, pb.NodeAgent_ScanRealityTargets_FullMethodName, req, &resp)
	return &resp, err
}

func (c *ReverseClient) ProbeRealityDest(ctx context.Context, req *pb.RealityDestProbeRequest) (*pb.RealityDestProbeResponse, error) {
	var resp pb.RealityDestProbeResponse
	err := c.sendUnary(ctx, pb.NodeAgent_ProbeRealityDest_FullMethodName, req, &resp)
	return &resp, err
}
