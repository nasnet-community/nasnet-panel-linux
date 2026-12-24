package usecase

import (
	"context"
	"errors"
	"slices"
	"strings"
	"testing"

	nodeDomain "github.com/nasnet-community/nasnet-panel-linux/internal/node/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/setup/domain"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/product"
	productXray "github.com/nasnet-community/nasnet-panel-linux/pkg/product/xray"
)

// What the VPN server of a home router borrows from here.

func TestMatchRealityOverXHTTP(t *testing.T) {
	in := &nodeDomain.Inbound{
		Protocol: "vless", Port: 443, Network: "xhttp", Security: "reality", VLESSSettings: &nodeDomain.VLESSSettings{},
		TransportSettings: &nodeDomain.TransportSettings{Path: "/5f2c", Mode: "auto"},
		RealitySettings: &nodeDomain.RealitySettings{
			Dest: "www.example.org:443", ServerNames: []string{"www.example.org", "old.example.org"},
			PublicKey: "pub", ShortID: "ab12", Fingerprint: "chrome",
		},
	}
	d := product.LinkDetail(in, &nodeDomain.Node{Name: "home", IP: "203.0.113.57"})
	d.ConfigID = "0e4bd1a9-3c0c-4f5a-9d55-0a1c1b3f7f10"
	link, err := productXray.Link(d, "home")
	if err != nil {
		t.Fatal(err)
	}
	if err := MatchReality(link, in); err != nil {
		t.Errorf("%s: %v", link, err)
	}
	for old, new := range map[string]string{
		"%2F5f2c": "%2Fother", "mode=auto": "mode=packet-up", "sni=www.": "sni=old.", "type=xhttp": "type=tcp", "sid=ab12": "sid=cd34",
	} {
		bad := strings.Replace(link, old, new, 1)
		if bad == link {
			t.Fatalf("%q isn't in %s", old, link)
		}
		if MatchReality(bad, in) == nil {
			t.Errorf("%s passes for %s", new, old)
		}
	}
}

func TestTryLinkAsksOneSiteOnly(t *testing.T) {
	const link, site = "vless://0e4bd1a9@127.0.0.1:443?type=xhttp", "192.0.2.80:443"
	for _, c := range []struct {
		name   string
		set    func(*fakePanel)
		tries  int
		tested bool
		fails  bool
	}{
		{name: "it gets through", set: func(*fakePanel) {}, tries: 1, tested: true},
		{name: "after Xray is back up", set: func(f *fakePanel) { f.refuse = 1; f.queued = 2 }, tries: 2, tested: true},
		{name: "turned away", set: func(f *fakePanel) { f.refuse = 100 }, tries: linkTries, tested: true, fails: true},
		{name: "the site is silent", set: func(f *fakePanel) { f.offline = true }, tries: linkTries, fails: true},
	} {
		s, f, _ := newServer(t, domain.RoleRouter)
		c.set(f)
		tested, err := s.TryLink(t.Context(), 7, link, site)
		if tested != c.tested || (err != nil) != c.fails || len(f.tried) != c.tries {
			t.Errorf("%s: tested %v, %v after %d tries", c.name, tested, err, len(f.tried))
		}
		if slices.ContainsFunc(f.tried, func(s string) bool { return !strings.HasSuffix(s, " "+site) }) {
			t.Errorf("%s: another site was asked: %q", c.name, f.tried)
		}
		if err != nil && strings.Contains(err.Error(), "0e4bd1a9") {
			t.Errorf("%s: the key is in %q", c.name, err)
		}
	}
}

func TestPortHolder(t *testing.T) {
	s, f, _ := newServer(t, domain.RoleRouter)
	f.inbounds[7] = &nodeDomain.Inbound{ID: 7, NodeID: 1, Protocol: "vless", Network: "xhttp", Port: 443, Remark: "VPN server"}
	f.inbounds[8] = &nodeDomain.Inbound{ID: 8, NodeID: 1, Protocol: "vless", Network: "tcp", Port: 8443, Tag: "in-8443"}
	f.inbounds[9] = &nodeDomain.Inbound{ID: 9, NodeID: 1, Protocol: "hysteria", Network: "udp", Port: 9443, Tag: "udp"}
	f.held = map[string]string{"443/tcp": "xray", "2053/tcp": "nginx", "2083/tcp": ""}
	for _, c := range []struct {
		port   int
		but    uint
		holder string
	}{
		{443, 0, "VPN server"}, {443, 7, ""}, {443, 8, "VPN server"},
		{8443, 7, "in-8443"}, {2053, 7, "nginx"}, {2083, 0, "another program"}, {2087, 0, ""},
	} {
		holder, free, err := s.PortHolder(t.Context(), c.port, c.but)
		if err != nil || holder != c.holder || (free == 0) != (holder == "") || free == c.port {
			t.Errorf("port %d but %d: %q, free %d, %v; want %q", c.port, c.but, holder, free, err, c.holder)
		}
	}
	s.d.Nodes = goneNodes{s.d.Nodes}
	if _, _, err := s.PortHolder(t.Context(), 443, 0); err == nil {
		t.Error("a database that is gone isn't a free port")
	}
}

type goneNodes struct{ Nodes }

func (goneNodes) ListInbounds(context.Context, uint) ([]*nodeDomain.Inbound, error) {
	return nil, errors.New("database is gone")
}
