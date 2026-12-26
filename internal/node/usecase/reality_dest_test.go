package usecase

import (
	"context"
	"errors"
	"net"
	"net/netip"
	"syscall"
	"testing"

	agentserver "github.com/nasnet-community/nasnet-panel-linux/internal/agent/server"
	"github.com/nasnet-community/nasnet-panel-linux/internal/homevpn/sites"
	"github.com/nasnet-community/nasnet-panel-linux/internal/node/domain"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/agent"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/agent/pb"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/xray/realitydest"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
)

var _ sites.Nodes = (*nodeUsecase)(nil)

type localNodeRepo struct{ settingsRepo }

func (*localNodeRepo) GetNode(_ context.Context, id uint) (*domain.Node, error) {
	if id != 1 {
		return nil, errors.New("no such row")
	}
	return &domain.Node{ID: 1, ConnectMode: domain.ConnectModeLocal}, nil
}

func TestLeadsHome(t *testing.T) {
	inIran := func(_ context.Context, ip netip.Addr) bool { return ip.String() == "192.0.2.9" }
	for _, c := range []struct {
		name    string
		source  func(context.Context, netip.Addr) bool
		address string
		want    bool
	}{
		{"a domestic site", inIran, "192.0.2.9:443", true},
		{"the same, written as IPv6", inIran, "[::ffff:192.0.2.9]:443", true},
		{"a foreign site", inIran, "203.0.113.5:443", false},
		{"no list yet", nil, "192.0.2.9:443", false},
		{"a socket on this machine", inIran, "/run/site.sock", false},
	} {
		u := &nodeUsecase{domesticAddr: c.source}
		if got := u.leadsHome(context.Background(), c.address); got != c.want {
			t.Errorf("%s: %v", c.name, got)
		}
	}
}

// Only a router has a line to choose, so only there does a check ask which one.
func TestARoutersSiteChecksPickTheLine(t *testing.T) {
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer l.Close()
	deadHomeLine(t, nil) // it lives, but without the mark, which needs root
	go func() {
		for {
			c, err := l.Accept()
			if err != nil {
				return
			}
			_ = c.Close()
		}
	}()
	for _, router := range []bool{true, false} {
		asked := 0
		u := &nodeUsecase{nodeRepo: &localNodeRepo{}, routerMode: router}
		u.SetEmbeddedServer(&agentserver.Server{})
		u.SetDomesticAddrSource(func(_ context.Context, ip netip.Addr) bool { asked++; return ip.IsLoopback() })
		report, err := u.CheckRealityDest(context.Background(), 1, &domain.RealitySettings{Dest: l.Addr().String(), ServerNames: []string{"www.example.org"}})
		if err != nil || report.OK || report.Checks[0].Reason == "dial_failed" {
			t.Fatalf("router %v: %+v, %v", router, report, err)
		}
		if (asked > 0) != router {
			t.Errorf("router %v: the line was asked for %d times", router, asked)
		}
	}
}

// deadHomeLine has every dial over the home internet line end with why.
func deadHomeLine(t *testing.T, why error) {
	was := homeLineDialer
	t.Cleanup(func() { homeLineDialer = was })
	homeLineDialer = func() *net.Dialer {
		return &net.Dialer{Control: func(string, string, syscall.RawConn) error { return why }}
	}
}

// A site at home that takes the call and hangs up, on a router.
func routerAndSite(t *testing.T) (*nodeUsecase, string) {
	t.Helper()
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = l.Close() })
	go func() {
		for {
			c, err := l.Accept()
			if err != nil {
				return
			}
			_ = c.Close()
		}
	}()
	u := &nodeUsecase{nodeRepo: &localNodeRepo{}, routerMode: true}
	u.SetEmbeddedServer(&agentserver.Server{})
	u.SetDomesticAddrSource(func(_ context.Context, ip netip.Addr) bool { return ip.IsLoopback() })
	return u, l.Addr().String()
}

func TestOnlyAConnectionMadeByHandGoesAroundADeadHomeLine(t *testing.T) {
	for _, c := range []struct {
		name   string
		why    error
		around bool
	}{
		{"there is none", syscall.EINVAL, true},
		{"it has no way out", syscall.ENETUNREACH, true},
		{"the modem says so", syscall.EHOSTUNREACH, true},
		{"nobody answers", syscall.ETIMEDOUT, true},
		{"it works and the site refuses", syscall.ECONNREFUSED, false},
	} {
		t.Run(c.name, func(t *testing.T) {
			u, site := routerAndSite(t)
			deadHomeLine(t, c.why)
			reached := func(ctx context.Context) bool {
				t.Helper()
				report, err := u.CheckRealityDest(ctx, 1, &domain.RealitySettings{Dest: site, ServerNames: []string{"www.example.org"}})
				if err != nil {
					t.Fatal(err)
				}
				return report.Checks[0].Reason != realitydest.ReasonDialFailed
			}
			if got := reached(AnyLine(context.Background())); got != c.around {
				t.Errorf("made by hand: reached %v", got)
			}
			if reached(context.Background()) {
				t.Error("the VPN server's check took another line")
			}
		})
	}
}

// Saving a connection checks its site, and the VPN server's is saved the same way.
func TestSavingChecksTheSiteOverTheRightLine(t *testing.T) {
	u, site := routerAndSite(t)
	u.UseHomeVPN(homeSource{1: {InboundTags: []string{"hv-in"}}})
	deadHomeLine(t, syscall.EHOSTUNREACH)
	for tag, around := range map[string]bool{"by-hand": true, "hv-in": false} {
		in := realityInbound(10, 1, tag)
		in.RealitySettings.Dest = site
		var no *RealityDestError
		if err := u.guardRealityDest(context.Background(), in, nil); !errors.As(err, &no) {
			t.Fatalf("%s: %v", tag, err)
		}
		if got := no.Report.Checks[0].Reason != realitydest.ReasonDialFailed; got != around {
			t.Errorf("%s: reached %v", tag, got)
		}
	}
}

func TestScanRealityTargets(t *testing.T) {
	u := &nodeUsecase{nodeRepo: &localNodeRepo{}, embeddedSrv: &agentserver.Server{}}
	ctx := context.Background()
	resp, err := u.ScanRealityTargets(ctx, 1, &pb.RealityScanRequest{Cidr: "192.0.2.1/32", Skip: []string{"192.0.2.1"}})
	if err != nil || resp.GetTried() != 0 {
		t.Fatalf("a range with nothing left to try: %v, %v", resp, err)
	}
	if _, err = u.ScanRealityTargets(ctx, 1, &pb.RealityScanRequest{Cidr: "192.0.0.0/16"}); status.Code(err) != codes.InvalidArgument {
		t.Errorf("too wide: %v", err)
	}
	if _, err = u.ScanRealityTargets(ctx, 2, &pb.RealityScanRequest{}); !errors.Is(err, ErrNodeNotFound) {
		t.Errorf("no such node: %v", err)
	}
}

type oldAgent struct{ agent.NodeClient }

func TestAnAgentThatCantScanSaysSo(t *testing.T) {
	p := &pooledAgentClient{NodeClient: oldAgent{}}
	if _, err := p.ScanRealityTargets(context.Background(), &pb.RealityScanRequest{}); status.Code(err) != codes.Unimplemented {
		t.Errorf("err %v", err)
	}
}
