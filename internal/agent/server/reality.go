package server

import (
	"context"
	"net"
	"net/netip"
	"sync/atomic"
	"time"

	"github.com/nasnet-community/nasnet-panel-linux/pkg/agent/pb"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/xray/realitydest"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/xray/realityscan"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
)

// SetRealityDialer is for a router, where a plain dial takes the VPN and Xray
// doesn't. Call it before anybody can ask for a check.
func (s *Server) SetRealityDialer(dial func(ctx context.Context, network, address string) (net.Conn, error)) {
	s.realityDial = dial
}

// ProbeRealityDest runs the REALITY dest check from the node's own network,
// which is the vantage point that matters: the dest is dialled from here when
// the inbound serves clients.
func (s *Server) ProbeRealityDest(ctx context.Context, req *pb.RealityDestProbeRequest) (*pb.RealityDestProbeResponse, error) {
	if len(req.GetServerNames()) > realitydest.MaxServerNames {
		return nil, status.Errorf(codes.InvalidArgument, "at most %d server names per check", realitydest.MaxServerNames)
	}
	pr := realitydest.FromProtoRequest(req)
	pr.Dial = s.realityDial
	report, err := realitydest.Probe(ctx, pr)
	if err != nil {
		return nil, status.Error(codes.InvalidArgument, err.Error())
	}
	return realitydest.ReportToProto(report), nil
}

// scanning lets one scan run at a time on a node, whoever asks.
var scanning atomic.Bool

// ScanRealityTargets looks for REALITY targets in one small range, from the
// node's own network. One scan runs at a time; a second is refused, not
// queued, so that nothing can make a node sweep its neighbours over and over.
func (s *Server) ScanRealityTargets(ctx context.Context, req *pb.RealityScanRequest) (*pb.RealityScanResponse, error) {
	prefix, err := netip.ParsePrefix(req.GetCidr())
	if err != nil {
		return nil, status.Errorf(codes.InvalidArgument, "the range %q isn't a prefix", req.GetCidr())
	}
	var skip []netip.Addr
	for _, a := range req.GetSkip() {
		ip, err := netip.ParseAddr(a)
		if err != nil {
			return nil, status.Errorf(codes.InvalidArgument, "%q isn't an address", a)
		}
		skip = append(skip, ip)
	}
	sr := realityscan.Request{
		Prefix: prefix, Port: int(req.GetPort()), Skip: skip,
		Workers: int(req.GetWorkers()), Connect: time.Duration(req.GetConnectTimeoutMs()) * time.Millisecond,
		MaxNames: int(req.GetMaxNames()), Want: int(req.GetWant()),
		Dial: s.realityDial,
	}
	if err := sr.Validate(); err != nil {
		return nil, status.Error(codes.InvalidArgument, err.Error())
	}
	if !scanning.CompareAndSwap(false, true) {
		return nil, status.Error(codes.ResourceExhausted, "another scan is running on this node")
	}
	defer scanning.Store(false)

	res, err := realityscan.Scan(ctx, sr)
	if err != nil {
		return nil, status.FromContextError(err).Err()
	}
	out := &pb.RealityScanResponse{
		Tried: int32(res.Tried), Answered: int32(res.Answered), Shook: int32(res.Shook), CutShort: res.CutShort,
	}
	for _, h := range res.Hits {
		out.Hits = append(out.Hits, &pb.RealityScanHit{Address: h.Addr.String(), ServerName: h.Name, Check: realitydest.CheckToProto(h.Check)})
	}
	return out, nil
}
