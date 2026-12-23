package xray

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"net/url"
	"slices"
	"strings"
	"testing"

	"github.com/nasnet-community/nasnet-panel-linux/pkg/product"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/xray"
)

// nameOf is what a phone app shows for a link.
func nameOf(t *testing.T, link string) string {
	t.Helper()
	if raw, ok := strings.CutPrefix(link, "vmess://"); ok {
		b, err := base64.StdEncoding.DecodeString(raw)
		var v struct{ Ps string }
		if err != nil || json.Unmarshal(b, &v) != nil {
			t.Fatalf("not a vmess link: %s", link)
		}
		return v.Ps
	}
	_, name, _ := strings.Cut(link, "#")
	name, err := url.PathUnescape(name)
	if err != nil {
		t.Fatal(err)
	}
	return name
}

// Two links of one person never look the same in their phone, the owner's own
// names stay, and nothing but the name is different from a link made alone.
func TestEveryLinkOfAPersonHasItsOwnName(t *testing.T) {
	reality := product.InboundDetail{NodeName: "Local", Protocol: "vless", Network: "tcp", Security: "reality", NodeIP: "203.0.113.24", PublicPort: 443,
		VLESSFlow: "xtls-rprx-vision", RealityPublicKey: "pub", RealityShortID: "ab", RealitySNI: "www.example.com"}
	with := func(d product.InboundDetail, change func(*product.InboundDetail)) product.InboundDetail {
		change(&d)
		return d
	}
	host := func(remark, address string) func(*product.InboundDetail) {
		return func(d *product.InboundDetail) { d.Remark, d.RemarkIsTemplate, d.NodeIP = remark, true, address }
	}
	details := []product.InboundDetail{
		reality,
		with(reality, func(d *product.InboundDetail) { d.PublicPort = 8443 }),
		with(reality, func(d *product.InboundDetail) { d.Network, d.VLESSFlow = "xhttp", "" }),
		with(reality, func(d *product.InboundDetail) { d.Protocol, d.Network, d.Security = "vmess", "ws", "none" }),
		with(reality, func(d *product.InboundDetail) { d.NodeName, d.CountryCode = "Frankfurt 1", "DE" }),
		with(reality, func(d *product.InboundDetail) {
			d.NodeName, d.LinkFormat = "Frankfurt 1", "trojan://{uuid}@{host}:{port}?type=tcp&security=tls#{name}"
			d.Protocol, d.Security = "trojan", "tls"
		}),
		with(with(reality, func(d *product.InboundDetail) { d.NodeName, d.Security = "Edge", "tls" }), host(product.DefaultRemarkTemplate, "a.example.com")),
		with(with(reality, func(d *product.InboundDetail) { d.NodeName, d.Security = "Edge", "tls" }), host(product.DefaultRemarkTemplate, "b.example.com")),
		with(reality, host("Fast one", "c.example.com")),
		with(reality, host("{node} CDN", "d.example.com")),
	}
	sub := &product.SubscriptionInfo{ConfigID: "0e4bd1a9-3c0c-4f5a-9d55-0a1c1b3f7f10", Email: "one@test", PlanName: "Sara", Inbounds: details}
	p := NewProvider(nil)
	list, err := p.GenerateClientConfig(context.Background(), sub)
	if err != nil {
		t.Fatal(err)
	}
	links := strings.Split(list, "\n")
	var names []string
	for _, l := range links {
		names = append(names, nameOf(t, l))
	}
	want := []string{
		"🌍 Sara · VLESS REALITY 443 | ♾️", "🌍 Sara · VLESS REALITY 8443 | ♾️", "🌍 Sara · VLESS XHTTP REALITY | ♾️", "🌍 Sara · VMess WS | ♾️",
		"🇩🇪 Frankfurt 1 · VLESS REALITY | ♾️", "🌍 Frankfurt 1 · Trojan TLS | ♾️",
		"🌍 Edge · VLESS TLS a.example.com | ♾️", "🌍 Edge · VLESS TLS b.example.com | ♾️", "Fast one", "Local CDN",
	}
	if !slices.Equal(names, want) {
		t.Errorf("names\n%q\nwant\n%q", names, want)
	}
	for i, d := range details {
		if d.LinkFormat != "" {
			continue
		}
		alone, err := xray.GenerateConfigLink(BuildInboundInfo(&d), sub.ConfigID, d.NodeIP, names[i])
		if err != nil || alone != links[i] {
			t.Errorf("%d: %s\nwant %s, %v", i, links[i], alone, err)
		}
	}
	// A template keeps its text, and the caller's list isn't renamed.
	if !strings.HasPrefix(links[5], "trojan://"+sub.ConfigID+"@203.0.113.24:443?") || details[0].Remark != "" {
		t.Errorf("%s, %q", links[5], details[0].Remark)
	}
}
