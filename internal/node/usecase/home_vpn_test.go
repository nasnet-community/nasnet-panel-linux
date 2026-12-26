package usecase

import (
	"context"
	"encoding/json"
	"net/netip"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	accountDomain "github.com/nasnet-community/nasnet-panel-linux/internal/account/domain"
	accountRepo "github.com/nasnet-community/nasnet-panel-linux/internal/account/repository"
	homevpn "github.com/nasnet-community/nasnet-panel-linux/internal/homevpn/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/node/domain"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/agent"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/agent/pb"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/geoip"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/netmark"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/xray"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
)

type homeRepo struct {
	*fakeNodeRepo
	inbounds []*domain.Inbound
	tunnels  []*domain.ReverseTunnel
	rules    []*domain.RoutingRule
}

func (r *homeRepo) ListInboundsByNode(_ context.Context, id uint) ([]*domain.Inbound, error) {
	return slices.DeleteFunc(slices.Clone(r.inbounds), func(in *domain.Inbound) bool { return in.NodeID != id }), nil
}
func (r *homeRepo) ListOutboundsByNode(context.Context, uint) ([]*domain.Outbound, error) {
	return nil, nil
}
func (r *homeRepo) ListRoutingRulesByNode(_ context.Context, id uint) ([]*domain.RoutingRule, error) {
	return slices.DeleteFunc(slices.Clone(r.rules), func(rule *domain.RoutingRule) bool { return rule.NodeID != id }), nil
}
func (r *homeRepo) ListReverseProxiesByNode(context.Context, uint) ([]*domain.ReverseProxy, error) {
	return nil, nil
}
func (r *homeRepo) ListBalancingRulesByNode(context.Context, uint) ([]*domain.BalancingRule, error) {
	return nil, nil
}
func (r *homeRepo) ListReverseTunnelsByNode(_ context.Context, id uint) ([]*domain.ReverseTunnel, error) {
	return slices.DeleteFunc(slices.Clone(r.tunnels), func(t *domain.ReverseTunnel) bool {
		return (t.PortalNodeID == nil || *t.PortalNodeID != id) && *t.BridgeNodeID != id
	}), nil
}
func (r *homeRepo) GetInbound(_ context.Context, id uint) (*domain.Inbound, error) {
	return r.inbounds[slices.IndexFunc(r.inbounds, func(in *domain.Inbound) bool { return in.ID == id })], nil
}
func (r *homeRepo) GetInboundWithNodeAndHosts(ctx context.Context, id uint) (*domain.Inbound, error) {
	in, _ := r.GetInbound(ctx, id)
	with := *in
	with.Node = r.nodes[in.NodeID]
	return &with, nil
}

type noAccounts struct{ accountRepo.AccountRepository }

func (noAccounts) ListByNodeID(context.Context, uint) ([]*accountDomain.Account, error) {
	return nil, nil
}

type homeSource map[uint]homevpn.XrayPart

func (s homeSource) XrayPart(id uint) (homevpn.XrayPart, bool) { p, ok := s[id]; return p, ok }

func realityInbound(id, nodeID uint, tag string) *domain.Inbound {
	return &domain.Inbound{
		ID: id, NodeID: nodeID, Tag: tag, Protocol: "vless", Port: 443, Network: "xhttp", Security: "reality",
		TransportSettings: &domain.TransportSettings{Path: "/a7kq", Mode: "auto"},
		RealitySettings: &domain.RealitySettings{
			Dest: "www.example.org:443", ServerNames: []string{"www.example.org"}, ShortID: "6ba85179e30d4fc2",
			PrivateKey: "AJvYr1h2uCeEm-dm1CgRdUPzXD3he_bG7hrzQ1ieUlU", PublicKey: "tb8Epy_hQB-Odn0KUP4CSQ8Ogzmf_mX_BmckrvZgKW4",
		},
	}
}

// A router (1) and its VPS (2), with a tunnel between them.
func homeAndVPS(vpsAddr string) (*nodeUsecase, *homeRepo) {
	router, vps := uint(1), uint(2)
	portal := uint(20)
	repo := &homeRepo{
		fakeNodeRepo: newFakeNodeRepo(
			&domain.Node{ID: router, Name: "home", ConnectMode: domain.ConnectModeLocal, IsActive: true},
			&domain.Node{ID: vps, Name: "vps", IP: vpsAddr, ConnectMode: domain.ConnectModeDirect, IsActive: true}),
		inbounds: []*domain.Inbound{realityInbound(10, router, "people-home"), realityInbound(portal, vps, "people-vps")},
		tunnels: []*domain.ReverseTunnel{{ID: 1, Name: "home", UUID: "0f1de942-0571-4f22-a4b2-e00451a76daa",
			PortalNodeID: &vps, PortalInboundID: &portal, BridgeNodeID: &router, PortalTag: "rvs-out-1", BridgeTag: "rvs-in-1"}},
		rules: []*domain.RoutingRule{{ID: 1, NodeID: vps, Enabled: true, InboundTags: []string{"people-vps"}, OutboundTag: "rvs-out-1"}},
	}
	u := &nodeUsecase{nodeRepo: repo, accountRepo: noAccounts{}, routerMode: true}
	u.SetDomesticAddrSource(func(_ context.Context, ip netip.Addr) bool { return ip.String() == "192.0.2.45" })
	return u, repo
}

type builtConfig struct {
	DNS      map[string]any
	Routing  struct{ DomainStrategy string }
	Inbounds []struct {
		Tag            string
		StreamSettings struct {
			RealitySettings struct{ Dest string }
			Sockopt         struct{ TCPUserTimeout int }
		}
	}
	Outbounds []builtOutbound
}

type builtOutbound struct {
	Tag            string
	StreamSettings struct {
		XHTTPSettings struct {
			XMUX struct{ HKeepAlivePeriod int }
		}
		Sockopt struct {
			Mark           uint32
			TCPUserTimeout int
		}
	}
}

// Whatever is previewed, compared or pushed has to be the same config.
func buildHome(t *testing.T, u *nodeUsecase, id uint) (string, builtConfig) {
	t.Helper()
	ctx := context.Background()
	preview, err := u.GenerateXrayConfig(ctx, id)
	if err != nil {
		t.Fatal(err)
	}
	node, _ := u.nodeRepo.GetNode(ctx, id)
	diff, err := u.buildNodeConfigForDiff(ctx, node)
	if err != nil {
		t.Fatal(err)
	}
	// the preview keeps the API port of the row, 0 here
	if strings.Replace(preview, `"port": 0,`, `"port": 10085,`, 1) != diff {
		t.Errorf("node %d: the preview and the diff differ:\n%s\n%s", id, preview, diff)
	}
	var c builtConfig
	if err := json.Unmarshal([]byte(diff), &c); err != nil {
		t.Fatal(err)
	}
	return diff, c
}

func TestHomeVPNReachesEveryBuild(t *testing.T) {
	u, repo := homeAndVPS("192.0.2.45")
	routerBefore, _ := buildHome(t, u, 1)
	vpsBefore, _ := buildHome(t, u, 2)

	u.UseHomeVPN(homeSource{})
	for id, before := range map[uint]string{1: routerBefore, 2: vpsBefore} {
		if after, _ := buildHome(t, u, id); after != before {
			t.Errorf("node %d changed without a VPN server", id)
		}
	}

	u.UseHomeVPN(homeSource{
		1: {Role: homevpn.XrayRouter, InboundTags: []string{"people-home"}, TunnelTags: []string{"rvs-in-1"}, Site: "www.example.org:443", TargetPort: 20443},
		2: {Role: homevpn.XrayVPS, InboundTags: []string{"people-vps"}, Site: "www.example.org:443"},
	})
	_, router := buildHome(t, u, 1)
	link := router.Outbounds[slices.IndexFunc(router.Outbounds, func(o builtOutbound) bool { return o.Tag == repo.tunnels[0].LinkTag() })].StreamSettings
	if link.XHTTPSettings.XMUX.HKeepAlivePeriod != 10 || link.Sockopt.TCPUserTimeout != 30000 {
		t.Errorf("the router doesn't notice a dead link soon: %+v", link)
	}
	if got := router.Inbounds[1].StreamSettings.RealitySettings.Dest; got != "127.0.0.2:20443" {
		t.Errorf("the router's REALITY calls %q", got)
	}
	if repo.inbounds[0].RealitySettings.Dest != "www.example.org:443" {
		t.Error("the stored site changed")
	}
	if router.DNS == nil {
		t.Error("the router's config has no DNS section")
	}
	vpsJSON, vps := buildHome(t, u, 2)
	if got := vps.Inbounds[1].StreamSettings.Sockopt.TCPUserTimeout; got != 30000 {
		t.Errorf("the VPS lets go of a dead link after %d ms", got)
	}
	if !strings.Contains(vpsJSON, `"tag": "`+xray.TagHomeVPNHop+`"`) {
		t.Error("the VPS's config has no hop for UDP")
	}
	if got := vps.Inbounds[1].StreamSettings.RealitySettings.Dest; got != "www.example.org:443" {
		t.Errorf("the VPS's REALITY calls %q", got)
	}
	if vps.Routing.DomainStrategy != "IPOnDemand" || vps.DNS == nil {
		t.Errorf("the VPS looks names up %q with %v", vps.Routing.DomainStrategy, vps.DNS)
	}
}

// pushConfigToAgent needs a live agent, so its call is checked in the source.
func TestEveryBuildAsksForTheVPNServer(t *testing.T) {
	files, _ := filepath.Glob("*.go")
	builds, asks := 0, 0
	for _, f := range files {
		if strings.HasSuffix(f, "_test.go") {
			continue
		}
		src, err := os.ReadFile(f)
		if err != nil {
			t.Fatal(err)
		}
		builds += strings.Count(string(src), "xray.NewFullConfigBuilder(")
		asks += strings.Count(string(src), "WithHomeVPN(u.homeVPNConfig(ctx, node))")
	}
	if builds == 0 || builds != asks {
		t.Errorf("%d builds, %d of them ask for the VPN server's part", builds, asks)
	}
}

func TestATunnelsLinkTakesThePortalsLine(t *testing.T) {
	for addr, group := range map[string]uint32{
		"192.0.2.45":      netmark.GroupDomestic,
		"203.0.113.9":     netmark.GroupForeign,
		"vps.example.ir":  netmark.GroupDomestic,
		"vps.example.org": netmark.GroupForeign,
	} {
		u, _ := homeAndVPS(addr)
		_, c := buildHome(t, u, 1)
		found := 0
		for _, out := range c.Outbounds {
			want := netmark.GroupMark(group)
			switch out.Tag {
			case domain.ReverseExitTag:
				want = netmark.GroupMark(netmark.GroupForeign)
			case (&domain.ReverseTunnel{ID: 1}).LinkTag():
			default:
				continue
			}
			found++
			if out.StreamSettings.Sockopt.Mark != want {
				t.Errorf("%s: %s has mark %#x, want %#x", addr, out.Tag, out.StreamSettings.Sockopt.Mark, want)
			}
		}
		if found != 2 {
			t.Errorf("%s: %d ends of the tunnel in the config", addr, found)
		}
	}
}

func TestDomesticTunnelEnds(t *testing.T) {
	ctx := context.Background()
	router := uint(1)
	for addr, want := range map[string][]netip.AddrPort{
		"192.0.2.45":     {netip.MustParseAddrPort("192.0.2.45:443")},
		"203.0.113.9":    nil, // goes over the VPN, whatever the home lines do
		"vps.example.ir": nil,
	} {
		u, repo := homeAndVPS(addr)
		if got, err := u.DomesticTunnelEnds(ctx); len(got) != 0 || err != nil {
			t.Errorf("%s: before the router's own node is known: %v, %v", addr, got, err)
		}
		u.localNodeID.Store(1)
		if got, err := u.DomesticTunnelEnds(ctx); !slices.Equal(got, want) || err != nil {
			t.Errorf("%s: %v, %v, want %v", addr, got, err, want)
		}
		// one made by hand from a link, to a server of its own
		repo.tunnels = append(repo.tunnels, &domain.ReverseTunnel{ID: 2, Name: "by hand", BridgeNodeID: &router, BridgeTag: "rvs-in-2",
			PortalLink: "vless://0f1de942-0571-4f22-a4b2-e00451a76daa@192.0.2.45:8443?type=tcp&security=tls&sni=vps.example.org&encryption=none#x"})
		if got, err := u.DomesticTunnelEnds(ctx); !slices.Equal(got, append(want, netip.MustParseAddrPort("192.0.2.45:8443"))) || err != nil {
			t.Errorf("%s, with one made by hand: %v, %v", addr, got, err)
		}
		u.localNodeID.Store(2)
		if got, _ := u.DomesticTunnelEnds(ctx); len(got) != 0 {
			t.Errorf("%s: the far end of a tunnel counts as ours: %v", addr, got)
		}
	}
}

type scanningAgent struct{ agent.NodeClient }

func (scanningAgent) ScanRealityTargets(_ context.Context, r *pb.RealityScanRequest) (*pb.RealityScanResponse, error) {
	return &pb.RealityScanResponse{Tried: 7}, nil
}

func TestASharedAgentConnectionCanLookForSites(t *testing.T) {
	req := &pb.RealityScanRequest{Cidr: "192.0.2.0/24"}
	got, err := (&pooledAgentClient{NodeClient: scanningAgent{}}).ScanRealityTargets(context.Background(), req)
	if err != nil || got.GetTried() != 7 {
		t.Errorf("the scan came back as %v, %v", got, err)
	}
	if _, err := (&pooledAgentClient{}).ScanRealityTargets(context.Background(), req); status.Code(err) != codes.Unimplemented {
		t.Errorf("an agent that can't scan answers %v", err)
	}
}

// A second handler with one of these tags stops Xray from starting.
func TestTheVPNServersTagsAreTaken(t *testing.T) {
	u, _ := homeAndVPS("192.0.2.45")
	ctx := context.Background()
	for _, tag := range []string{xray.TagHomeVPNTarget, xray.TagHomeVPNDomestic, xray.TagHomeVPNForeignDNS, xray.TagHomeVPNDomesticDNS, xray.TagHomeVPNHop, xray.TagHomeVPNViaHop} {
		if err := u.ensureUniqueTag(ctx, &domain.Inbound{NodeID: 1, Tag: tag}); err == nil {
			t.Errorf("a connection may be called %s", tag)
		}
		if err := u.ensureUniqueOutboundTag(ctx, &domain.Outbound{NodeID: 1, Tag: tag}); err == nil {
			t.Errorf("a way out may be called %s", tag)
		}
		if !domain.IsGeneratedXrayTag(tag) {
			t.Errorf("%s isn't known as generated", tag)
		}
	}
	if err := u.ensureUniqueTag(ctx, &domain.Inbound{NodeID: 1, Tag: "hv-in"}); err != nil {
		t.Errorf("the people's own tag is refused: %v", err)
	}
}

func TestOnlyTheRouterFollowsItsOwnList(t *testing.T) {
	u, repo := homeAndVPS("192.0.2.45")
	ctx := context.Background()
	announced, err := geoip.IranAnnounced()
	if err != nil {
		t.Fatal(err)
	}
	builtIn := slices.Concat(announced.V4, announced.V6)
	if got := u.domesticCIDRsFor(ctx, repo.nodes[1]); !slices.Equal(got, builtIn) {
		t.Errorf("without a list the router has %d ranges, want the built-in %d", len(got), len(builtIn))
	}
	u.UseDomesticRanges(func(context.Context) []netip.Prefix {
		return []netip.Prefix{netip.MustParsePrefix("198.51.100.0/24")}
	})
	if got := u.domesticCIDRsFor(ctx, repo.nodes[1]); !slices.Equal(got, []string{"198.51.100.0/24"}) {
		t.Errorf("the router has %d ranges", len(got))
	}
	if got := u.domesticCIDRsFor(ctx, repo.nodes[2]); !slices.Equal(got, builtIn) {
		t.Errorf("the VPS has %d ranges", len(got))
	}
}
