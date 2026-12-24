package product

import (
	"testing"

	nodeDomain "github.com/nasnet-community/nasnet-panel-linux/internal/node/domain"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/publicaddr"
)

func source(s publicaddr.Source) *publicaddr.Source { return &s }

func says(v string) func() string { return func() string { return v } }

func TestLinkAddress(t *testing.T) {
	defer publicaddr.Use(nil)
	builtin := &nodeDomain.Node{IP: "127.0.0.1", ConnectMode: nodeDomain.ConnectModeLocal}
	byHand := &nodeDomain.Node{IP: "192.168.1.10", ConnectMode: nodeDomain.ConnectModeLocal}
	remote := &nodeDomain.Node{IP: "10.8.0.2", ConnectMode: nodeDomain.ConnectModeDirect}
	known := publicaddr.Source{Lookup: says("203.0.113.8")}
	router := publicaddr.Source{Router: true, Lookup: says("203.0.113.8")}
	named := publicaddr.Source{Setting: says("vpn.example.com"), Lookup: says("203.0.113.8")}

	cases := []struct {
		name string
		src  *publicaddr.Source
		in   nodeDomain.Inbound
		node *nodeDomain.Node
		want string
	}{
		{"an old install gets its public address", source(known), nodeDomain.Inbound{}, builtin, "203.0.113.8"},
		{"the setting beats the lookup", source(named), nodeDomain.Inbound{}, builtin, "vpn.example.com"},
		{"an address set by hand stays", source(named), nodeDomain.Inbound{Address: "cdn.example.com"}, builtin, "cdn.example.com"},
		{"a private server address set by hand stays", source(known), nodeDomain.Inbound{}, byHand, "192.168.1.10"},
		{"until somebody picks another one", source(named), nodeDomain.Inbound{}, byHand, "vpn.example.com"},
		{"nothing known about this server", source(publicaddr.Source{}), nodeDomain.Inbound{}, builtin, "127.0.0.1"},
		{"a loopback set by hand doesn't", source(known), nodeDomain.Inbound{Address: "127.0.0.1"}, builtin, "203.0.113.8"},
		{"another server keeps its own", source(named), nodeDomain.Inbound{}, remote, "10.8.0.2"},
		{"a router stays as it is today", source(router), nodeDomain.Inbound{}, builtin, "127.0.0.1"},
		{"a router with an address of its own for people", source(router), nodeDomain.Inbound{Address: "vpn.example.ir"}, builtin, "vpn.example.ir"},
		{"nothing wired", nil, nodeDomain.Inbound{}, builtin, "127.0.0.1"},
	}
	for _, c := range cases {
		publicaddr.Use(c.src)
		d := LinkDetail(&c.in, c.node)
		if d.NodeIP != c.want {
			t.Errorf("%s: %q, want %q", c.name, d.NodeIP, c.want)
		}
		// Provisioning still talks to the node itself.
		if d.ProvisionIP != c.node.IP {
			t.Errorf("%s: provisioning moved to %q", c.name, d.ProvisionIP)
		}
	}
}

// A panel that already has a Host hands out exactly what it did before.
func TestHostStillWins(t *testing.T) {
	defer publicaddr.Use(nil)
	in := &nodeDomain.Inbound{Tag: "in", Protocol: "vless", Port: 443}
	node := &nodeDomain.Node{IP: "127.0.0.1", ConnectMode: nodeDomain.ConnectModeLocal}
	host := &nodeDomain.Host{Address: "old.example.com"}

	publicaddr.Use(nil)
	before := LinkDetail(in, node)
	ApplyHostOverrides(&before, host)
	publicaddr.Use(&publicaddr.Source{Setting: says("vpn.example.com"), Lookup: says("203.0.113.8")})
	after := LinkDetail(in, node)
	ApplyHostOverrides(&after, host)
	if before.NodeIP != "old.example.com" || after.NodeIP != before.NodeIP {
		t.Fatalf("before %q, after %q", before.NodeIP, after.NodeIP)
	}
}
