//go:build linux

package system

import (
	"context"
	"net/netip"
	"os"
	"testing"
	"time"

	"github.com/vishvananda/netlink"
	"golang.zx2c4.com/wireguard/wgctrl"
	"golang.zx2c4.com/wireguard/wgctrl/wgtypes"
)

// Moves a real tunnel to another server. It needs root and a network of its own:
// WG_DRILL=1 in a container without a network but with NET_ADMIN.
func TestWGDevice_AMoveLeavesNothingOfTheOldServer(t *testing.T) {
	if os.Getenv("WG_DRILL") != "1" {
		t.Skip("set WG_DRILL=1 in a network namespace of its own")
	}
	ctx := context.Background()
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	login := func(n int, address string) WGApplyConfig {
		mine, err := wgtypes.GeneratePrivateKey()
		must(err)
		theirs, err := wgtypes.GeneratePrivateKey()
		must(err)
		return WGApplyConfig{PrivateKey: mine.String(), PeerPublicKey: theirs.PublicKey().String(),
			Endpoint:   netip.AddrPortFrom(netip.AddrFrom4([4]byte{192, 0, 2, byte(n)}), 51820),
			AllowedIPs: []netip.Prefix{netip.MustParsePrefix("0.0.0.0/0")}, Address: netip.MustParsePrefix(address),
			MTU: 1380, Keepalive: 25 * time.Second, FirewallMark: 0x02000000}
	}
	d := NewWGDevice()
	be, err := NewNetlinkBackend()
	must(err)
	t.Cleanup(func() { _ = d.Delete(ctx, WGLinkName) })

	must(d.Ensure(ctx, WGLinkName, login(1, "10.9.0.77/32")))
	for i, address := range []string{"10.9.1.77/32", "10.9.2.77/24", "10.9.2.78/24", "10.9.0.77/32"} {
		must(be.RouteReplace(ctx, Route{Table: WGTable, Dest: "default", Nexthops: []Nexthop{{OifName: WGLinkName, Weight: 1}}}))
		must(be.RouteReplace(ctx, Route{Table: WGTable, Dest: "default", OifName: WGLinkName, Metric: 5000}))
		want := login(i+2, address)
		must(d.Ensure(ctx, WGLinkName, want))

		link, err := netlink.LinkByName(WGLinkName)
		must(err)
		addrs, err := netlink.AddrList(link, netlink.FAMILY_V4)
		must(err)
		if len(addrs) != 1 || addrs[0].IPNet.String() != address {
			t.Errorf("%s: addresses = %v", address, addrs)
		}
		c, err := wgctrl.New()
		must(err)
		dev, err := c.Device(WGLinkName)
		_ = c.Close()
		must(err)
		if dev.PrivateKey.String() != want.PrivateKey || dev.FirewallMark != int(want.FirewallMark) || len(dev.Peers) != 1 ||
			dev.Peers[0].PublicKey.String() != want.PeerPublicKey || dev.Peers[0].Endpoint.String() != want.Endpoint.String() {
			t.Errorf("%s: something of the old server is left: %d peers", address, len(dev.Peers))
		}
		// Without these the home has no way out until the next health check. The
		// third shares its subnet with the second, and there the kernel drops both.
		if routes, err := be.RouteList(ctx, WGTable); i != 2 && (err != nil || len(routes) != 2) {
			t.Errorf("%s: routes = %+v, %v", address, routes, err)
		}
	}
}
