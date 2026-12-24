package usecase

import (
	"context"
	"errors"
	"fmt"
	"net"
	"net/netip"
	"slices"
	"strings"
	"sync/atomic"
	"syscall"
	"time"

	"github.com/nasnet-community/nasnet-panel-linux/internal/node/domain"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/agent"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/agent/pb"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/httpclient"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/logger"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/xray/realitydest"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
)

// RealityDestError is returned when a REALITY inbound is saved with a dest the
// server could not hijack. The report carries the per-server-name detail the
// panel shows next to the "Save anyway" action.
type RealityDestError struct {
	Report *realitydest.Report
}

func (e *RealityDestError) Error() string {
	return "REALITY destination check failed: " + e.Report.Summary
}

// hubVantageWarning is attached when the check had to run from the hub.
const hubVantageWarning = "Checked from the panel because the agent on this node predates destination checks. Update the agent to test from the node's own network, which is what clients will hit."

// CheckRealityDest performs the dest handshake from the node's network. When
// the agent is too old for the RPC the hub runs the same probe itself and says
// so, since reachability and TLS behaviour can differ between the two.
func (u *nodeUsecase) CheckRealityDest(ctx context.Context, nodeID uint, settings *domain.RealitySettings) (*realitydest.Report, error) {
	if settings == nil {
		return nil, fmt.Errorf("reality settings are required")
	}
	node, err := u.nodeRepo.GetNode(ctx, nodeID)
	if err != nil {
		return nil, ErrNodeNotFound
	}
	req := realitydest.Request{Dest: settings.Dest, Xver: settings.Xver, ServerNames: settings.ServerNames}
	if err := req.Validate(); err != nil {
		return nil, err
	}
	if len(req.ServerNames) > realitydest.MaxServerNames {
		return nil, fmt.Errorf("at most %d server names per check", realitydest.MaxServerNames)
	}

	client, err := u.getAgentClient(node)
	if err != nil {
		return nil, fmt.Errorf("node is unreachable: %w", err)
	}
	defer closeAgentClient(client)
	// The remote RPC's deadline is 45s; in-process calls and the hub's own
	// probe get the same bound.
	ctx, cancel := context.WithTimeout(ctx, 45*time.Second)
	defer cancel()

	if rc, ok := client.(agent.RealityDestClient); ok {
		resp, err := rc.ProbeRealityDest(ctx, realitydest.ToProto(req))
		switch {
		case err == nil:
			report := realitydest.ReportFromProto(resp)
			report.CheckedFrom = "node"
			return report, nil
		case status.Code(err) == codes.InvalidArgument:
			return nil, fmt.Errorf("%s", status.Convert(err).Message())
		case status.Code(err) != codes.Unimplemented && !isUnknownMethod(err):
			return nil, fmt.Errorf("destination check failed on node: %w", err)
		}
	}

	report, err := realitydest.Probe(ctx, req)
	if err != nil {
		return nil, err
	}
	report.CheckedFrom = "hub"
	report.Warnings = append([]string{hubVantageWarning}, report.Warnings...)
	return report, nil
}

// ScanRealityTargets has the node look for sites REALITY can pair with in one
// small range. An agent from before it answers codes.Unimplemented.
func (u *nodeUsecase) ScanRealityTargets(ctx context.Context, nodeID uint, req *pb.RealityScanRequest) (*pb.RealityScanResponse, error) {
	node, err := u.nodeRepo.GetNode(ctx, nodeID)
	if err != nil {
		return nil, ErrNodeNotFound
	}
	client, err := u.getAgentClient(node)
	if err != nil {
		return nil, fmt.Errorf("node is unreachable: %w", err)
	}
	defer closeAgentClient(client)
	old := status.Error(codes.Unimplemented, "the agent on this node can't look for sites yet")
	sc, ok := client.(agent.RealityScanClient)
	if !ok {
		return nil, old
	}
	ctx, cancel := agent.WithRPCDeadline(ctx, "ScanRealityTargets")
	defer cancel()
	resp, err := sc.ScanRealityTargets(ctx, req)
	if isUnknownMethod(err) {
		return nil, old
	}
	return resp, err
}

type anyLine struct{}

// AnyLine lets a site check go around a home internet line that is down. It is
// for a connection made by hand: the VPN server has no other way to its site.
func AnyLine(ctx context.Context) context.Context {
	return context.WithValue(ctx, anyLine{}, true)
}

// homeLineWait leaves a check, 8 seconds in all, enough time for the other way.
const homeLineWait = 3 * time.Second

var homeLineDialer = func() *net.Dialer { // replaced in tests
	return httpclient.MarkedDialer(httpclient.EgressDomestic.Mark(), 0)
}

// dialRealitySite takes the home internet line to a domestic site, as the VPN
// server's Xray does. The rest goes out unmarked, as before.
func (u *nodeUsecase) dialRealitySite(ctx context.Context, network, address string) (net.Conn, error) {
	around := ctx.Value(anyLine{}) != nil
	homeCtx, giveUp := context.WithCancel(ctx)
	defer giveUp()
	var overHome atomic.Bool
	home := homeLineDialer()
	home.ControlContext = func(ctx context.Context, network, address string, c syscall.RawConn) error {
		if !u.leadsHome(ctx, address) {
			return nil
		}
		if !overHome.Swap(true) && around {
			time.AfterFunc(homeLineWait, giveUp)
		}
		return home.Control(network, address, c)
	}
	conn, err := home.DialContext(homeCtx, network, address)
	// A site that refuses was reached, so the line works
	if err == nil || !around || !overHome.Load() || errors.Is(err, syscall.ECONNREFUSED) {
		return conn, err
	}
	return (&net.Dialer{}).DialContext(ctx, network, address)
}

func (u *nodeUsecase) leadsHome(ctx context.Context, address string) bool {
	to, err := netip.ParseAddrPort(address)
	return err == nil && u.domesticAddr != nil && u.domesticAddr(ctx, to.Addr().Unmap())
}

// isUnknownMethod matches the reverse tunnel's answer for an RPC the agent
// build does not dispatch; direct gRPC reports codes.Unimplemented instead.
func isUnknownMethod(err error) bool {
	if err == nil {
		return false
	}
	msg := strings.ToLower(err.Error())
	return strings.Contains(msg, "unknown method") || strings.Contains(msg, "code = unimplemented")
}

// guardRealityDest blocks saving a REALITY inbound whose dest cannot be
// hijacked. It runs only when the dest-related fields are new or changed and
// the caller did not opt out. A node that cannot be reached is not a verdict:
// the push that follows reports that on its own. A remote node already marked
// offline is skipped rather than dialled, so the save doesn't wait out the
// check's deadline.
func (u *nodeUsecase) guardRealityDest(ctx context.Context, inbound, prev *domain.Inbound) error {
	if inbound.Security != "reality" || inbound.RealitySettings == nil || inbound.SkipDestCheck {
		return nil
	}
	if prev != nil && prev.Security == "reality" && prev.RealitySettings != nil && sameRealityDest(prev.RealitySettings, inbound.RealitySettings) {
		return nil
	}
	if node, err := u.nodeRepo.GetNode(ctx, inbound.NodeID); err == nil && !node.IsLocal() && !node.IsOnline {
		logger.GetLogger().WithFields(map[string]interface{}{
			"node_id": inbound.NodeID,
			"tag":     inbound.Tag,
		}).Warn("[guardRealityDest] Destination check skipped, node offline")
		return nil
	}
	check := ctx
	if !u.ofHomeVPN(inbound) {
		check = AnyLine(ctx)
	}
	report, err := u.CheckRealityDest(check, inbound.NodeID, inbound.RealitySettings)
	if err != nil {
		logger.GetLogger().WithError(err).WithFields(map[string]interface{}{
			"node_id": inbound.NodeID,
			"tag":     inbound.Tag,
		}).Warn("[guardRealityDest] Destination check skipped")
		return nil
	}
	if !report.OK {
		return &RealityDestError{Report: report}
	}
	return nil
}

// ofHomeVPN tells the VPN server's own connection from those made by hand.
func (u *nodeUsecase) ofHomeVPN(inbound *domain.Inbound) bool {
	if u.homeVPN == nil {
		return false
	}
	part, ok := u.homeVPN.XrayPart(inbound.NodeID)
	return ok && slices.Contains(part.InboundTags, inbound.Tag)
}

func sameRealityDest(a, b *domain.RealitySettings) bool {
	return a.Dest == b.Dest && a.Xver == b.Xver && slices.Equal(a.ServerNames, b.ServerNames)
}
