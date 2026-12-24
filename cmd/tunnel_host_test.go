package cmd

import (
	"testing"

	nodeDomain "github.com/nasnet-community/nasnet-panel-linux/internal/node/domain"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/publicaddr"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/xray"
)

// Xray starts for nobody when a tunnel has the port of its own loopback inbound.
func TestATunnelStaysOffTheHopsPort(t *testing.T) {
	d := tunnelDeps{Nodes: oneServer{}}
	for port, want := range map[int]bool{xray.HomeVPNHopPort: true, xray.HomeVPNHopPort - 1: false, 2222: false} {
		if got, err := tunnelPortTaken(t.Context(), d, 1, port); err != nil || got != want {
			t.Errorf("port %d is taken: %v, %v", port, got, err)
		}
	}
}

// SSH and MTProto links follow the same rule as every other link.
func TestTunnelHost(t *testing.T) {
	defer publicaddr.Use(nil)
	says := func(v string) func() string { return func() string { return v } }
	lookup := publicaddr.Source{Lookup: says("203.0.113.8")}
	named := publicaddr.Source{Lookup: says("203.0.113.8"), Setting: says("vpn.example.com")}
	const local, direct = nodeDomain.ConnectModeLocal, nodeDomain.ConnectModeDirect
	cases := []struct {
		name string
		src  publicaddr.Source
		node nodeDomain.Node
		base string
		want string
	}{
		{"a private address set by hand stays", lookup, nodeDomain.Node{IP: "192.168.1.10", ConnectMode: local}, "http://203.0.113.7:9761", "192.168.1.10"},
		{"until somebody picks another one", named, nodeDomain.Node{IP: "192.168.1.10", ConnectMode: local}, "", "vpn.example.com"},
		{"loopback gets the looked-up address", lookup, nodeDomain.Node{IP: "127.0.0.1", ConnectMode: local}, "http://localhost:9761", "203.0.113.8"},
		{"loopback without a panel address either", lookup, nodeDomain.Node{IP: "127.0.0.1", ConnectMode: local}, "", "203.0.113.8"},
		{"loopback with nothing known", publicaddr.Source{}, nodeDomain.Node{IP: "127.0.0.1", ConnectMode: local}, "", ""},
		// What these links carried before the update.
		{"the panel's own host stays", lookup, nodeDomain.Node{IP: "127.0.0.1", ConnectMode: local}, "https://panel.example.com", "panel.example.com"},
		{"on a home network too", lookup, nodeDomain.Node{IP: "127.0.0.1", ConnectMode: local}, "http://192.168.1.9:9761", "192.168.1.9"},
		{"the setting beats the panel's host", named, nodeDomain.Node{IP: "127.0.0.1", ConnectMode: local}, "https://panel.example.com", "vpn.example.com"},
		{"another server keeps its own", named, nodeDomain.Node{IP: "10.8.0.2", ConnectMode: direct}, "", "10.8.0.2"},
	}
	for _, c := range cases {
		publicaddr.Use(&c.src)
		if got := tunnelHost(&c.node, c.base); got != c.want {
			t.Errorf("%s: %q, want %q", c.name, got, c.want)
		}
	}
}
