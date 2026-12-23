package product

import (
	"slices"
	"testing"

	nodeDomain "github.com/nasnet-community/nasnet-panel-linux/internal/node/domain"
)

func TestLinkName(t *testing.T) {
	for _, c := range []struct {
		d            InboundDetail
		person, want string
	}{
		{InboundDetail{NodeName: "Local", Protocol: "vless", Network: "tcp", Security: "reality"}, "Sara", "Sara · VLESS REALITY"},
		{InboundDetail{NodeName: "Local", Protocol: "vless", Network: "xhttp", Security: "reality"}, "", "NasNet · VLESS XHTTP REALITY"},
		{InboundDetail{NodeName: "Local", Protocol: "wireguard", Network: "tcp"}, "Manual", "NasNet · WireGuard"},
		{InboundDetail{NodeName: "Frankfurt 1", Protocol: "vmess", Network: "ws", Security: "tls"}, "Sara", "Frankfurt 1 · VMess WS TLS"},
		{InboundDetail{NodeName: "Frankfurt 1", Protocol: "hysteria2", Security: "tls"}, "Sara", "Frankfurt 1 · Hysteria2"},
		{InboundDetail{NodeName: "Frankfurt 1", Protocol: "trojan", Network: "grpc", Security: "none"}, "Sara", "Frankfurt 1 · Trojan gRPC"},
		// The owner's own words stay.
		{InboundDetail{NodeName: "Local", Remark: "Fast one", RemarkIsTemplate: true}, "Sara", ""},
		{InboundDetail{NodeName: "Local", Remark: "{node} CDN", RemarkIsTemplate: true}, "Sara", ""},
		{InboundDetail{Remark: "Ends soon", IsInfoOnly: true}, "Sara", ""},
		// A host without a name got the default one.
		{InboundDetail{NodeName: "Local", Protocol: "vless", Remark: DefaultRemarkTemplate, RemarkIsTemplate: true}, "Sara", "Sara · VLESS"},
	} {
		if got := LinkName(c.d, c.person); got != c.want {
			t.Errorf("%+v for %q: %q, want %q", c.d, c.person, got, c.want)
		}
	}
}

func TestTellApart(t *testing.T) {
	at := func(host string, port int) InboundDetail { return InboundDetail{NodeIP: host, PublicPort: port} }
	for _, c := range []struct {
		why         string
		d           []InboundDetail
		names, want []string
	}{
		{"different already", []InboundDetail{at("a", 1), at("a", 2)}, []string{"x", "y"}, []string{"x", "y"}},
		{"by port", []InboundDetail{at("a", 443), at("a", 8443), at("a", 1)}, []string{"x", "x", "y"}, []string{"x 443", "x 8443", "y"}},
		{"by address", []InboundDetail{at("a.example", 443), at("b.example", 443)}, []string{"x", "x"}, []string{"x a.example", "x b.example"}},
		{"by both", []InboundDetail{at("a", 1), at("a", 2), at("b", 1)}, []string{"x", "x", "x"}, []string{"x a:1", "x a:2", "x b:1"}},
		{"nothing differs", []InboundDetail{at("a", 1), at("a", 1), at("a", 1)}, []string{"x", "x", "x"}, []string{"x", "x 2", "x 3"}},
		{"what is added is taken", []InboundDetail{at("a", 1), at("a", 2), at("a", 3)}, []string{"x", "x", "x 1"}, []string{"x 1", "x 2", "x 1 2"}},
		{"named by hand", []InboundDetail{at("a", 1), at("a", 2)}, []string{"", ""}, []string{"", ""}},
	} {
		if got := TellApart(c.d, c.names); !slices.Equal(got, c.want) {
			t.Errorf("%s: %q, want %q", c.why, got, c.want)
		}
	}
}

func TestServerName(t *testing.T) {
	node := &nodeDomain.Node{Name: "Frankfurt 1"}
	in := &nodeDomain.Inbound{Protocol: "vless", Network: "tcp", Security: "reality", Remark: "Home"}
	if got := ServerName(in, node); got != "Frankfurt 1 - Home" {
		t.Errorf("%q", got)
	}
	in.Remark = ""
	if got := ServerName(in, node); got != "Frankfurt 1 - VLESS REALITY" {
		t.Errorf("%q", got)
	}
}
