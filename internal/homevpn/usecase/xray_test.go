package usecase

import (
	"net/netip"
	"slices"
	"testing"

	"github.com/nasnet-community/nasnet-panel-linux/internal/homevpn/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/homevpn/homevpntest"
)

func TestHomeInbound(t *testing.T) {
	sv := server{Way: domain.WayPublicIP, NodeID: 1, Port: 8443, Home: "203.0.113.57", Site: &site{Name: homevpntest.SiteName, Dest: "192.0.2.80:443"}}
	in, err := buildHomeInbound(sv)
	if err != nil {
		t.Fatal(err)
	}
	r, tr := in.RealitySettings, in.TransportSettings
	if in.Protocol != "vless" || in.Network != "xhttp" || in.Security != "reality" || in.Port != 8443 || in.Address != "203.0.113.57" || in.NodeID != 1 || in.VLESSSettings.Flow != "" {
		t.Errorf("%+v", in)
	}
	if r.Dest != "192.0.2.80:443" || !slices.Equal(r.ServerNames, []string{homevpntest.SiteName}) || r.Fingerprint != "chrome" || len(r.PrivateKey) < 40 || len(r.PublicKey) < 40 || len(r.ShortID) != 8 {
		t.Errorf("%+v", r)
	}
	if len(tr.Path) != 17 || tr.Mode != "auto" {
		t.Errorf("%+v", tr)
	}
	other, err := buildHomeInbound(sv)
	if err != nil || other.Tag == in.Tag || other.TransportSettings.Path == tr.Path || other.RealitySettings.PrivateKey == r.PrivateKey {
		t.Error("two connections share something secret")
	}
	if _, err := buildHomeInbound(server{}); err == nil {
		t.Error("a connection without a site")
	}
	if fit(in, sv) {
		t.Error("it fits already")
	}
}

func TestXrayPart(t *testing.T) {
	w, p := setUp(t, domain.WayPublicIP)
	sv := p.now().Server
	part, ok := p.XrayPart(routerID)
	if !ok || part.Role != domain.XrayRouter || !slices.Equal(part.InboundTags, []string{sv.Tag}) || part.Site != homevpntest.SiteName+":443" ||
		part.TargetPort < firstTarget || part.TargetPort > lastTarget || !slices.Equal(part.OwnAddrs, []netip.Addr{homevpntest.OutsideAddr}) || len(part.TunnelTags) != 0 {
		t.Errorf("%+v %v", part, ok)
	}
	if part, ok := p.XrayPart(77); ok {
		t.Errorf("a node that has nothing to do with it: %+v", part)
	}

	// While the way changes, both servers are up.
	w.fail("TryLink", nil)
	if _, err := p.SetUp(t.Context(), p.overVPS()); err != nil {
		t.Fatal(err)
	}
	p.wait()
	p.swept()
	sv = p.now().Server
	part, ok = p.XrayPart(routerID)
	if !ok || len(part.InboundTags) != 0 || part.TargetPort != 0 || !slices.Equal(part.TunnelTags, []string{sv.BridgeTag}) || !slices.Equal(part.OwnAddrs, []netip.Addr{homevpntest.OutsideAddr}) {
		t.Errorf("router: %+v %v", part, ok)
	}
	part, ok = p.XrayPart(sv.NodeID)
	if !ok || part.Role != domain.XrayVPS || !slices.Equal(part.InboundTags, []string{sv.Tag}) || !slices.Equal(part.TunnelTags, []string{sv.PortalTag}) || part.TargetPort != 0 ||
		!slices.Equal(part.OwnAddrs, []netip.Addr{homevpntest.VPSAddr}) {
		t.Errorf("VPS: %+v %v", part, ok)
	}
	if _, err := p.TurnOn(t.Context(), false); err != nil {
		t.Fatal(err)
	}
	if part, ok := p.XrayPart(routerID); ok {
		t.Errorf("off: the router still has %+v", part)
	}
	// A config sent to the VPS now has to stop its people all the same.
	if part, ok := p.XrayPart(sv.NodeID); !ok || !slices.Equal(part.InboundTags, []string{sv.Tag}) || len(part.TunnelTags) != 0 || len(part.OwnAddrs) != 1 {
		t.Errorf("off: the VPS has %+v %v", part, ok)
	}
}

// People reach the VPS itself on none of its addresses.
func TestEveryAddressOfTheVPSIsClosed(t *testing.T) {
	second, third := netip.MustParseAddr("192.0.2.46"), netip.MustParseAddr("2001:db8::7")
	w := newWorld(t)
	w.VPS.OwnAddrs = []netip.Addr{homevpntest.VPSAddr, second, third}
	p := w.boot().start()
	if _, err := p.SetUp(t.Context(), p.overVPS()); err != nil {
		t.Fatal(err)
	}
	p.wait()
	if part, _ := p.XrayPart(p.now().Server.NodeID); !slices.Equal(part.OwnAddrs, w.VPS.OwnAddrs) {
		t.Errorf("the VPS closes %v", part.OwnAddrs)
	}
	if part, _ := p.XrayPart(routerID); !slices.Equal(part.OwnAddrs, []netip.Addr{homevpntest.OutsideAddr}) {
		t.Errorf("this router closes %v", part.OwnAddrs)
	}
}

// Both servers are in the config while people move from one to the other.
func TestXrayPartInTheMiddle(t *testing.T) {
	p := newWorld(t).boot()
	old := server{Way: domain.WayVPS, NodeID: 5, Tag: "old", BridgeTag: "out", PortalTag: "in", Home: "203.0.113.57", VPS: &vps{}}
	next := server{Way: domain.WayPublicIP, NodeID: routerID, Tag: "new", TargetPort: firstTarget, Home: "203.0.113.57", Site: &site{Name: "a", Dest: "a:443"}}
	p.row = saved{Server: &old, Job: &job{Phase: domain.PhaseWorking, New: next}}
	part, ok := p.XrayPart(routerID)
	if !ok || !slices.Equal(part.InboundTags, []string{"new"}) || !slices.Equal(part.TunnelTags, []string{"out"}) || part.Site != "a:443" || len(part.OwnAddrs) != 1 {
		t.Errorf("%+v %v", part, ok)
	}
	if part, ok = p.XrayPart(5); !ok || !slices.Equal(part.InboundTags, []string{"old"}) {
		t.Errorf("%+v %v", part, ok)
	}

	// The old one is still there until it was taken away.
	p.row = saved{Server: &next, Down: []server{old, {Way: domain.WayPublicIP, NodeID: routerID, Tag: "older", TargetPort: 9, Site: next.Site}}}
	if part, ok = p.XrayPart(5); !ok || !slices.Equal(part.InboundTags, []string{"old"}) {
		t.Errorf("on its way out: %+v %v", part, ok)
	}
	part, ok = p.XrayPart(routerID)
	if !ok || !slices.Equal(part.InboundTags, []string{"new"}) || !slices.Equal(part.TunnelTags, []string{"out"}) || part.TargetPort != firstTarget {
		t.Errorf("the router meanwhile: %+v %v", part, ok)
	}
	old.TunnelID, old.BridgeTag, old.PortalTag = 0, "", ""
	p.row = saved{Down: []server{old}}
	if part, ok = p.XrayPart(routerID); ok {
		t.Errorf("without a tunnel: %+v", part)
	}
}
