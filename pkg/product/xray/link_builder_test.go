package xray

import (
	"encoding/base64"
	"fmt"
	"strings"
	"testing"

	"github.com/nasnet-community/nasnet-panel-linux/pkg/product"
)

const (
	oldUUID   = "11111111-1111-1111-1111-111111111111"
	newUUID   = "22222222-2222-2222-2222-222222222222"
	oldRemark = "oldRemark"
	newRemark = "newRemark"
	oldPass   = "old-trojan-pass"
	newPass   = "new-trojan-pass"
)

// vmessTemplate builds a minimal vmess:// link with std-base64 JSON payload.
// Note: port and aid must be JSON numbers, not strings — xray-knife rejects
// the string variant by returning an empty link.
func vmessTemplate(id, ps string) string {
	j := fmt.Sprintf(
		`{"add":"example.com","aid":0,"alpn":"","fp":"","host":"","id":%q,"net":"tcp","path":"","port":443,"ps":%q,"scy":"auto","sni":"","tls":"","type":"none","v":"2"}`,
		id, ps,
	)
	return "vmess://" + base64.StdEncoding.EncodeToString([]byte(j))
}

// vmessDecode tries the base64 encodings xray-knife / our rebuild may emit.
func vmessDecode(t *testing.T, link string) string {
	t.Helper()
	payload := strings.TrimPrefix(link, "vmess://")
	for _, dec := range []func(string) ([]byte, error){
		base64.StdEncoding.DecodeString,
		base64.RawStdEncoding.DecodeString,
		base64.RawURLEncoding.DecodeString,
		base64.URLEncoding.DecodeString,
	} {
		if b, err := dec(payload); err == nil {
			return string(b)
		}
	}
	t.Fatalf("cannot base64-decode vmess payload: %s", payload)
	return ""
}

func TestBuildVlessLink_ReplacesIDAndRemark(t *testing.T) {
	lb := NewLinkBuilder()
	tmpl := "vless://" + oldUUID + "@example.com:443?security=tls&type=tcp&sni=example.com#" + oldRemark
	got, err := lb.BuildVlessLink(tmpl, newUUID, newRemark)
	if err != nil {
		t.Fatalf("BuildVlessLink: %v", err)
	}
	if !strings.Contains(got, newUUID) {
		t.Errorf("new uuid missing: %s", got)
	}
	if !strings.Contains(got, newRemark) {
		t.Errorf("new remark missing: %s", got)
	}
	if strings.Contains(got, oldUUID) {
		t.Errorf("old uuid leaked: %s", got)
	}
}

func TestBuildVmessLink_ReplacesIDAndRemark(t *testing.T) {
	lb := NewLinkBuilder()
	got, err := lb.BuildVmessLink(vmessTemplate(oldUUID, oldRemark), newUUID, newRemark)
	if err != nil {
		t.Fatalf("BuildVmessLink: %v", err)
	}
	if !strings.HasPrefix(got, "vmess://") {
		t.Fatalf("missing vmess:// prefix: %s", got)
	}
	json := vmessDecode(t, got)
	if !strings.Contains(json, newUUID) {
		t.Errorf("new uuid missing from payload: %s", json)
	}
	if !strings.Contains(json, newRemark) {
		t.Errorf("new remark missing from payload: %s", json)
	}
	if strings.Contains(json, oldUUID) {
		t.Errorf("old uuid leaked: %s", json)
	}
}

func TestBuildTrojanLink_ReplacesPasswordAndRemark(t *testing.T) {
	lb := NewLinkBuilder()
	tmpl := "trojan://" + oldPass + "@example.com:443?security=tls&type=tcp&sni=example.com#" + oldRemark
	got, err := lb.BuildTrojanLink(tmpl, newPass, newRemark)
	if err != nil {
		t.Fatalf("BuildTrojanLink: %v", err)
	}
	if !strings.Contains(got, newPass) || !strings.Contains(got, newRemark) {
		t.Errorf("missing new password or remark: %s", got)
	}
	if strings.Contains(got, oldPass) {
		t.Errorf("old password leaked: %s", got)
	}
}

func TestBuildVlessLink_BadTemplate(t *testing.T) {
	if _, err := NewLinkBuilder().BuildVlessLink("not-a-link", newUUID, newRemark); err == nil {
		t.Fatal("garbage template should error")
	}
}

func TestBuildLink_DispatchByScheme(t *testing.T) {
	lb := NewLinkBuilder()

	tmpl := "vless://" + oldUUID + "@example.com:443?security=tls&type=tcp#" + oldRemark
	if got, err := lb.BuildLink(tmpl, newUUID, newRemark); err != nil || !strings.Contains(got, newUUID) {
		t.Errorf("vless dispatch: got=%q err=%v", got, err)
	}

	if _, err := lb.BuildLink("", newUUID, newRemark); err == nil {
		t.Error("empty template should error")
	}

	if _, err := lb.BuildLink("ssh://x@h:22", newUUID, newRemark); err == nil {
		t.Error("ssh scheme should error")
	}
}

func TestBuildLinkWithFallback(t *testing.T) {
	lb := NewLinkBuilder()
	if got := lb.BuildLinkWithFallback("", "u", "h", 1, "r"); got != "" {
		t.Errorf("empty template: got %q", got)
	}
	// Non-link template: placeholders get substituted and the result is
	// returned verbatim because xray-knife can't parse it.
	got := lb.BuildLinkWithFallback("literal-{uuid}-{name}", "ABC", "h", 1, "XYZ")
	if got != "literal-ABC-XYZ" {
		t.Errorf("fallback = %q, want literal-ABC-XYZ", got)
	}
}

func TestBuildHysteria2Link(t *testing.T) {
	lb := NewLinkBuilder()
	tmpl := "hysteria2://placeholder@example.com:443?sni=example.com&insecure=1#old"

	link, err := lb.BuildLink(tmpl, newUUID, "MyNode")
	if err != nil {
		t.Fatalf("BuildLink hysteria2 failed: %v", err)
	}
	// auth (userinfo) must become the account UUID (server uses it as auth)
	if !strings.HasPrefix(link, "hysteria2://"+newUUID+"@example.com:443") {
		t.Errorf("auth not set to uuid: %s", link)
	}
	// query params preserved
	if !strings.Contains(link, "sni=example.com") || !strings.Contains(link, "insecure=1") {
		t.Errorf("query params lost: %s", link)
	}
	// remark updated
	if !strings.HasSuffix(link, "#MyNode") {
		t.Errorf("remark not set: %s", link)
	}
}

func TestBuildLinkWithFallback_Hysteria2Placeholders(t *testing.T) {
	lb := NewLinkBuilder()
	tmpl := "hysteria2://{uuid}@{host}:{port}?sni=cdn.example.com#{name}"
	link := lb.BuildLinkWithFallback(tmpl, newUUID, "1.2.3.4", 8443, "Node A")
	if !strings.Contains(link, newUUID) || !strings.Contains(link, "1.2.3.4:8443") {
		t.Errorf("placeholders not substituted: %s", link)
	}
	if !strings.HasPrefix(link, "hysteria2://") {
		t.Errorf("scheme lost: %s", link)
	}
}

// What the panel doesn't know in a template is somebody's own setting, and stays
// as it was written.
func TestATemplateKeepsWhatThePanelDoesntKnow(t *testing.T) {
	const more = `ech=AEX+DQBB%2F&pqv=a%20b&extra={"xmux":{"cMaxReuseTimes":"64-128"},"a;b":1}&allowInsecure=1&x=1&x=2&flag`
	tls := product.InboundDetail{Protocol: "vless", Network: "ws", Security: "tls", TLSSni: "vpn.example.com", TransportPath: "/way"}
	reality := product.InboundDetail{Protocol: "vless", Network: "tcp", Security: "reality", RealityPublicKey: "pub", RealityShortID: "ab", RealitySNI: "www.example.org", VLESSFlow: "xtls-rprx-vision"}
	trojan, hysteria, ss := tls, tls, tls
	trojan.Protocol, hysteria.Protocol = "trojan", "hysteria2"
	ss.Protocol, ss.Network, ss.Security = "shadowsocks", "tcp", "none"
	for _, c := range []struct {
		format string
		detail product.InboundDetail
		adds   []string
	}{
		{"vless://{uuid}@{host}:{port}?type=ws&security=tls&" + more + "#{name}", tls, []string{"&sni=vpn.example.com", "&path=%2Fway", "&fp=chrome"}},
		{"vless://{uuid}@{host}:{port}?" + more + "&type=ws#{name}", tls, []string{"&security=tls", "&sni=vpn.example.com"}},
		{"vless://{uuid}@{host}:{port}?security=reality&spx=%2Fown&" + more + "#{name}", reality, []string{"&pbk=pub", "&sid=ab", "&flow=xtls-rprx-vision", "&type=tcp", "&encryption=none"}},
		{"trojan://{uuid}@{host}:{port}?security=tls&type=ws&" + more + "#{name}", trojan, []string{"&sni=vpn.example.com", "&path=%2Fway"}},
		{"hysteria2://{uuid}@{host}:{port}?" + more + "#{name}", hysteria, []string{"&sni=vpn.example.com"}},
		{"ss://{uuid}@{host}:{port}?" + more + "#{name}", ss, nil},
	} {
		d := c.detail
		d.LinkFormat, d.ConfigID, d.NodeIP, d.PublicPort = c.format, newUUID, "vpn.example.com", 443
		got, err := Link(d, "50% Sara")
		if err != nil {
			t.Fatal(err)
		}
		scheme, _, _ := strings.Cut(c.format, ":")
		if !strings.HasPrefix(got, scheme+"://"+newUUID+"@vpn.example.com:443?") || !strings.Contains(got, more) || !strings.HasSuffix(got, "#50%25%20Sara") {
			t.Errorf("%s\nmade\n%s", c.format, got)
		}
		for _, add := range c.adds {
			if !strings.Contains(got, add) {
				t.Errorf("no %s in %s", add, got)
			}
		}
	}
}

func TestAVMessTemplateKeepsWhatThePanelDoesntKnow(t *testing.T) {
	format := "vmess://" + base64.StdEncoding.EncodeToString([]byte(`{"add":"h","port":"443","id":"`+oldUUID+`","aid":"0","net":"ws","tls":"tls","ech":"AEX+","extra":{"a":1}}`))
	got, err := Link(product.InboundDetail{Protocol: "vmess", Network: "ws", Security: "tls", LinkFormat: format, ConfigID: newUUID, NodeIP: "h", PublicPort: 443}, "a")
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{`"ech":"AEX+"`, `"extra":{"a":1}`, newUUID} {
		if json := vmessDecode(t, got); !strings.Contains(json, want) {
			t.Errorf("no %s in %s", want, json)
		}
	}
}

// Another flow or an unusable fingerprint is put right where it stands.
func TestATemplateIsCorrectedInPlace(t *testing.T) {
	d := product.InboundDetail{Protocol: "vless", Network: "xhttp", Security: "reality", RealityPublicKey: "pub", RealityFingerprint: "chrome",
		ConfigID: newUUID, NodeIP: "h", PublicPort: 443, LinkFormat: "vless://{uuid}@{host}:{port}?type=xhttp&security=reality&flow=xtls-rprx-vision&fp=unsafe&encryption=none&own=1#{name}"}
	d.VLESSEncryption = "mlkem"
	got, err := Link(d, "a")
	if want := "vless://" + newUUID + "@h:443?type=xhttp&security=reality&fp=chrome&encryption=mlkem&own=1&pbk=pub#a"; err != nil || got != want {
		t.Errorf("made\n%s, want\n%s, %v", got, want, err)
	}
}

// Without brackets nobody can tell the port from the address.
func TestAnIPv6AddressIsInBrackets(t *testing.T) {
	for _, ip := range []string{"2001:db8::1", "[2001:db8::1]"} {
		for _, d := range []product.InboundDetail{
			{Protocol: "vless", Network: "tcp"}, {Protocol: "trojan", Network: "tcp", Security: "tls"}, {Protocol: "hysteria2", Security: "tls"},
			{Protocol: "shadowsocks", Network: "tcp", SSMethod: "chacha20-ietf-poly1305"},
			{Protocol: "vless", Network: "tcp", LinkFormat: "vless://{uuid}@{host}:{port}#{name}"},
			{Protocol: "vless", Network: "tcp", LinkFormat: "vless://{uuid}@[{host}]:{port}#{name}"},
		} {
			d.ConfigID, d.NodeIP, d.PublicPort = newUUID, ip, 443
			got, err := Link(d, "Sara")
			if err != nil || !strings.Contains(got, "@[2001:db8::1]:443") {
				t.Errorf("%s %s: %s, %v", d.Protocol, d.LinkFormat, got, err)
			}
		}
	}
	got, err := Link(product.InboundDetail{Protocol: "vmess", Network: "tcp", ConfigID: newUUID, NodeIP: "2001:db8::1", PublicPort: 443}, "Sara")
	if err != nil || !strings.Contains(vmessDecode(t, got), `"add":"2001:db8::1"`) {
		t.Errorf("vmess: %s, %v", got, err)
	}
}
