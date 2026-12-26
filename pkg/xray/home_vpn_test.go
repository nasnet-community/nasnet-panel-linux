package xray

import (
	"encoding/json"
	"flag"
	"fmt"
	"maps"
	"net/netip"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"

	d "github.com/nasnet-community/nasnet-panel-linux/internal/node/domain"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/jsontype"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/netmark"
	"github.com/xtls/xray-core/common/net"
	"github.com/xtls/xray-core/common/session"
	rs "github.com/xtls/xray-core/features/routing/session"
	"github.com/xtls/xray-core/infra/conf"
)

var updateGolden = flag.Bool("update-homevpn", false, "write the golden configs again")

const storedSite = "www.example.org:443"

func peopleInbound() *d.Inbound {
	return &d.Inbound{
		Tag: "people", Protocol: "vless", Port: 443, Network: "xhttp", Security: "reality",
		TransportSettings: &d.TransportSettings{Path: "/a7kq", Mode: "auto"},
		RealitySettings: &d.RealitySettings{
			Dest: storedSite, ServerNames: []string{"www.example.org", "old.example.org"},
			PrivateKey: "AJvYr1h2uCeEm-dm1CgRdUPzXD3he_bG7hrzQ1ieUlU", ShortID: "6ba85179e30d4fc2",
		},
	}
}

func homeRouter() *FullConfigBuilder {
	return NewFullConfigBuilder(&d.Node{}).WithRouterMode(true).
		WithInbounds([]*d.Inbound{peopleInbound(), {Tag: "other", Protocol: "vless", Port: 8443, Network: "tcp", Security: "none"}}).
		WithUsers(map[string][]*User{"people": {{UUID: "5384f6ac-ea19-4cfa-907c-bc2be8cb31e8", Email: "sara"}}})
}

func onRouter() *HomeVPNConfig {
	return &HomeVPNConfig{
		Role: HomeVPNRouter, InboundTags: []string{"people"}, Site: storedSite, TargetPort: 20443,
		DomesticCIDRs: []string{"192.0.2.0/24", "2001:db8:1::/48"},
		OwnAddrs:      []netip.Addr{netip.MustParseAddr("203.0.113.57")},
	}
}

func tunnelTo(domestic bool) []ReverseBridge {
	return []ReverseBridge{{Tag: "rvs-in", Domestic: domestic, Outbound: map[string]interface{}{
		"tag": "rvs-link", "protocol": "vless",
		"settings": map[string]interface{}{
			"address": "192.0.2.45", "port": 443, "id": "0f1de942-0571-4f22-a4b2-e00451a76daa", "encryption": "none",
			"reverse": map[string]interface{}{"tag": "rvs-in"},
		},
		"streamSettings": map[string]interface{}{"network": "tcp", "security": "tls"},
	}}}
}

func tunnelOverXHTTP() []ReverseBridge {
	b := tunnelTo(true)
	b[0].Outbound["streamSettings"] = map[string]interface{}{
		"network": "xhttp", "security": "tls", "xhttpSettings": map[string]interface{}{"path": "/a7kq", "mode": "auto"},
	}
	return b
}

func vps(h *HomeVPNConfig) *FullConfigBuilder {
	rule := uint(1)
	return NewFullConfigBuilder(&d.Node{}).WithInbounds([]*d.Inbound{peopleInbound()}).
		WithUsers(map[string][]*User{"people": {{UUID: "5384f6ac-ea19-4cfa-907c-bc2be8cb31e8", Email: "sara"}}}).
		WithRoutingRules([]*d.RoutingRule{{ID: rule, Enabled: true, Priority: 9000, InboundTags: jsontype.StringSlice{"people"}, OutboundTag: "rvs-home"}}).
		WithReverseTunnels([]ReversePortal{{InboundTag: "people", UUID: "0f1de942-0571-4f22-a4b2-e00451a76daa", Email: "rvs-1", Tag: "rvs-home", RuleID: &rule}}, nil).
		WithHomeVPN(h)
}

func onVPS() *HomeVPNConfig {
	return &HomeVPNConfig{Role: HomeVPNVPS, InboundTags: []string{"people"}, Site: storedSite,
		DomesticCIDRs: []string{"192.0.2.0/24"}, OwnAddrs: []netip.Addr{netip.MustParseAddr("192.0.2.45")}}
}

func TestHomeVPNGolden(t *testing.T) {
	tunnelOnly := onRouter()
	tunnelOnly.InboundTags, tunnelOnly.Site, tunnelOnly.TargetPort = nil, "", 0
	tunnelOnly.TunnelTags = []string{"rvs-in"}
	for name, b := range map[string]*FullConfigBuilder{
		"router-without":       homeRouter(),
		"router-public-ip":     homeRouter().WithHomeVPN(onRouter()),
		"router-vps":           homeRouter().WithReverseTunnels(nil, tunnelOverXHTTP()).WithHomeVPN(tunnelOnly),
		"router-hand-made":     homeRouter().WithReverseTunnels(nil, tunnelTo(false)),
		"vps-without":          vps(nil),
		"vps":                  vps(onVPS()),
		"server-with-a-bridge": NewFullConfigBuilder(&d.Node{}).WithReverseTunnels(nil, tunnelTo(false)),
	} {
		t.Run(name, func(t *testing.T) {
			got, err := b.Build()
			if err != nil {
				t.Fatal(err)
			}
			path := filepath.Join("testdata", "homevpn", name+".json")
			if *updateGolden {
				if err := os.WriteFile(path, []byte(got+"\n"), 0o644); err != nil {
					t.Fatal(err)
				}
			}
			want, err := os.ReadFile(path)
			if err != nil {
				t.Fatal(err)
			}
			if got+"\n" != string(want) {
				t.Errorf("the config changed, see testdata/homevpn/%s.json:\n%s", name, got)
			}
			var parsed conf.Config
			if err := json.Unmarshal([]byte(got), &parsed); err != nil {
				t.Fatal(err)
			}
			if _, err := parsed.Build(); err != nil {
				t.Fatalf("Xray refuses it: %v", err)
			}
		})
	}
}

func TestHomeVPNKeepsTheStoredSite(t *testing.T) {
	in := peopleInbound()
	c := homeRouter().WithInbounds([]*d.Inbound{in}).WithHomeVPN(onRouter()).buildOrderedConfig()
	if in.RealitySettings.Dest != storedSite {
		t.Errorf("the stored site became %q", in.RealitySettings.Dest)
	}
	stream := homeInbound(t, c, "people")["streamSettings"].(map[string]interface{})
	if got := stream["realitySettings"].(map[string]interface{})["dest"]; got != "127.0.0.2:20443" {
		t.Errorf("REALITY calls %v itself, on a line nothing chose", got)
	}
	target := homeInbound(t, c, TagHomeVPNTarget)
	want := map[string]interface{}{"address": "www.example.org", "port": 443, "network": "tcp"}
	if target["listen"] != "127.0.0.2" || !reflect.DeepEqual(target["settings"], want) {
		t.Errorf("the target is %v", target)
	}
}

// Without a mark a connection takes the home line once the VPN is off.
func TestEveryWayOutOfARouterHasAMark(t *testing.T) {
	unmarked := []string{"direct", "blocked"} // no rule of ours leads there, or nothing leaves
	for name, b := range map[string]*FullConfigBuilder{
		"public address":   homeRouter().WithHomeVPN(onRouter()),
		"VPS":              homeRouter().WithReverseTunnels(nil, tunnelTo(true)).WithHomeVPN(onRouter()),
		"hand-made tunnel": homeRouter().WithReverseTunnels(nil, tunnelTo(false)),
		"picked exit": homeRouter().WithOutbounds([]*d.Outbound{{ID: 4, Tag: "mine", Protocol: "freedom"}}).
			WithReverseTunnels(nil, func() []ReverseBridge { b := tunnelTo(true); b[0].ExitOutboundTag = "mine"; return b }()),
	} {
		c := b.buildOrderedConfig()
		for _, out := range c.Outbounds {
			tag := out["tag"].(string)
			if slices.Contains(unmarked, tag) || tag == "mine" {
				continue
			}
			stream, _ := out["streamSettings"].(map[string]interface{})
			sock, _ := stream["sockopt"].(map[string]interface{})
			if mark, _ := sock["mark"].(uint32); mark == 0 {
				t.Errorf("%s: %s has no mark", name, tag)
			}
		}
	}
}

func TestATunnelsLinkFollowsThePortal(t *testing.T) {
	for domestic, group := range map[bool]uint32{true: netmark.GroupDomestic, false: netmark.GroupForeign} {
		c := homeRouter().WithReverseTunnels(nil, tunnelTo(domestic)).buildOrderedConfig()
		if got := sockoptMark(t, panelOutbound(t, c, "rvs-link")); got != netmark.GroupMark(group) {
			t.Errorf("domestic %v: the link has mark %#x", domestic, got)
		}
		if got := sockoptMark(t, panelOutbound(t, c, d.ReverseExitTag)); got != netmark.GroupMark(netmark.GroupForeign) {
			t.Errorf("domestic %v: the exit has mark %#x", domestic, got)
		}
	}
}

func TestAMarkOnAPickedExitStays(t *testing.T) {
	mark := netmark.GroupMark(netmark.GroupForeignVia(3))
	bridge := tunnelTo(true)
	bridge[0].ExitOutboundTag = "mine"
	c := homeRouter().WithOutbounds([]*d.Outbound{{ID: 4, Tag: "mine", Protocol: "freedom", Network: "tcp", SockoptSettings: &d.SockoptSettings{Mark: mark}}}).
		WithReverseTunnels(nil, bridge).buildOrderedConfig()
	if got := sockoptMark(t, panelOutbound(t, c, d.ReverseExitCopyTag(4))); got != mark {
		t.Errorf("the exit's mark became %#x", got)
	}
}

func TestWherePeopleGoFromTheRouter(t *testing.T) {
	h := onRouter()
	h.DomesticCIDRs = []string{"217.218.127.0/24"} // the documentation ranges are on the closed list
	c := homeRouter().WithHomeVPN(h).buildOrderedConfig()
	for host, want := range map[string]string{
		"192.168.1.1":        "blocked", // the modem
		"10.20.0.8":          "blocked",
		"100.64.7.1":         "blocked",
		"127.0.0.1":          "blocked",
		"203.0.113.57":       "blocked", // the router itself
		"198.51.100.9":       "blocked", // on Xray's private list
		"shop.example.ir":    "",        // its address decides
		"217.218.127.127":    TagHomeVPNDomestic,
		"8.8.8.8":            "",
		"www.example.com":    "",
		"2001:db8:1::5":      "blocked",
		"::ffff:192.168.1.1": "blocked",
	} {
		if got, _ := firstPanelRoute(t, c, "people", "sara", host); got != want {
			t.Errorf("%s goes to %q, want %q", host, got, want)
		}
	}
	if got, _ := firstPanelRoute(t, c, "other", "", "192.168.1.1"); got != "" {
		t.Errorf("another connection's traffic goes to %q", got)
	}
	for tag, want := range map[string]string{
		TagHomeVPNTarget: TagHomeVPNDomestic, TagHomeVPNForeignDNS: TagDirectForeign, TagHomeVPNDomesticDNS: TagDirectDomestic,
	} {
		if got, _ := firstPanelRoute(t, c, tag, "", "192.0.2.53"); got != want {
			t.Errorf("%s leaves by %q", tag, got)
		}
	}
}

// A site kept by name may turn to an address at home later.
func TestTheSiteNeverLeadsHome(t *testing.T) {
	c := homeRouter().WithHomeVPN(onRouter()).buildOrderedConfig()
	tag, _ := firstPanelRoute(t, c, TagHomeVPNTarget, "", "www.example.org")
	rules, _ := panelOutbound(t, c, tag)["settings"].(map[string]interface{})["finalRules"].([]map[string]interface{})
	if len(rules) == 0 || rules[0]["action"] != "block" || rules[0]["network"] != nil || !slices.Contains(rules[0]["ip"].([]string), "192.168.0.0/16") {
		t.Errorf("the site is called by %s, which starts with %v", tag, rules)
	}
}

func TestWherePeopleGoFromTheVPS(t *testing.T) {
	c := vps(onVPS()).buildOrderedConfig()
	if c.Routing["domainStrategy"] != "IPOnDemand" {
		t.Errorf("names are looked up %v, after the tunnel's rule has matched", c.Routing["domainStrategy"])
	}
	for host, want := range map[string]string{
		"shop.example.ir": "rvs-home", // unless its address is on the list
		"192.0.2.102":     TagHomeVPNDomestic,
		"192.0.2.45":      "blocked",
		"www.example.com": "rvs-home",
		// a resolver there may answer a foreign name with one of these
		"10.10.34.35": "rvs-home",
	} {
		if got, _ := firstPanelRoute(t, c, "people", "sara", host); got != want {
			t.Errorf("%s goes to %q, want %q", host, got, want)
		}
	}
}

// A VPS may have more than one address, and all of them lead into it.
func TestEveryAddressOfTheVPSIsClosed(t *testing.T) {
	h := onVPS()
	h.DomesticCIDRs = append(h.DomesticCIDRs, "2001:db8:1::/48")
	h.OwnAddrs = append(h.OwnAddrs, netip.MustParseAddr("192.0.2.46"), netip.MustParseAddr("2001:db8:1::45"))
	c := vps(h).buildOrderedConfig()
	for host, want := range map[string]string{"192.0.2.45": "blocked", "192.0.2.46": "blocked", "2001:db8:1::45": "blocked", "192.0.2.47": TagHomeVPNDomestic} {
		if got, _ := firstPanelRoute(t, c, "people", "sara", host); got != want {
			t.Errorf("%s goes to %q, want %q", host, got, want)
		}
	}
	// a name may lead to one of them as well
	rules := panelOutbound(t, c, TagHomeVPNDomestic)["settings"].(map[string]interface{})["finalRules"].([]map[string]interface{})
	for _, a := range h.OwnAddrs {
		if rules[0]["action"] != "block" || !slices.ContainsFunc(rules[0]["ip"].([]string), func(s string) bool { return strings.HasPrefix(s, a.String()) }) {
			t.Errorf("%s is open on the way out: %v", a, rules[0])
		}
	}
}

// The VPS's own resolver belongs to a provider that would see every name, and
// may answer a foreign one with a lie.
func TestTheVPSAsksForForeignNamesThroughTheTunnel(t *testing.T) {
	want := map[string]interface{}{
		"queryStrategy": "UseIPv4",
		"servers": []interface{}{
			map[string]interface{}{"address": "tcp://1.1.1.1", "tag": TagHomeVPNForeignDNS},
			map[string]interface{}{"address": "tcp://8.8.8.8", "tag": TagHomeVPNForeignDNS},
			map[string]interface{}{"address": "localhost", "domains": []string{"domain:ir"}, "skipFallback": true, "finalQuery": true},
		},
	}
	hosts := map[string]any{"printer.example.org": "192.0.2.9"}
	withHosts := maps.Clone(want)
	withHosts["hosts"] = hosts
	for name, tc := range map[string]struct {
		byHand *d.DNSSettings
		want   map[string]interface{}
	}{
		"nothing set by hand": {nil, want},
		"localhost":           {&d.DNSSettings{Servers: []d.DNSServer{{Address: "localhost"}}}, want},
		"a resolver without a tag, no fallback": {&d.DNSSettings{
			Servers: []d.DNSServer{{Address: "9.9.9.9", Domains: []string{"domain:example.org"}}},
			Tag:     "mine", QueryStrategy: "UseIP", DisableFallback: true, DisableFallbackIfMatch: true, EnableParallelQuery: true, UseSystemHosts: true,
		}, want},
		"fixed addresses": {&d.DNSSettings{Hosts: hosts}, withHosts},
	} {
		b := vps(onVPS())
		b.node.DNSSettings = tc.byHand
		c := b.buildOrderedConfig()
		if !reflect.DeepEqual(c.DNS, tc.want) {
			t.Errorf("%s: the DNS section is %v", name, c.DNS)
		}
		first := c.Routing["rules"].([]map[string]interface{})[1] // after the API's
		if !reflect.DeepEqual(first, inboundRule([]string{TagHomeVPNForeignDNS}, "rvs-home")) {
			t.Errorf("%s: another rule may catch the questions before %v", name, first)
		}
		if got := panelSockopt(t, c, TagHomeVPNDomestic)["domainStrategy"]; got != "ForceIPv4" {
			t.Errorf("%s: a domestic site is looked up with %v, a second time and at the VPS's resolver", name, got)
		}
	}
}

// A stream that began without a tunnel hangs, only the hop lets go of it.
func TestPeoplesUDPTakesTheHop(t *testing.T) {
	c := vps(onVPS()).buildOrderedConfig()
	for _, tc := range []struct{ from, to, want string }{
		{"people", "8.8.8.8", TagHomeVPNViaHop},
		{"people", "www.example.com", TagHomeVPNViaHop},
		{"people", "192.0.2.102", TagHomeVPNDomestic},
		{"people", "shop.example.ir", TagHomeVPNViaHop},
		{"people", "192.0.2.45", "blocked"},
		{TagHomeVPNHop, "8.8.8.8", "rvs-home"},
		{TagHomeVPNHop, "192.0.2.102", "rvs-home"},
		{TagHomeVPNHop, "192.0.2.45", "blocked"},
		{TagHomeVPNForeignDNS, "1.1.1.1", "rvs-home"},
	} {
		if got := udpRoute(t, c, tc.from, tc.to); got != tc.want {
			t.Errorf("UDP from %s to %s goes to %q, want %q", tc.from, tc.to, got, tc.want)
		}
	}
	for from, want := range map[string]string{"people": "rvs-home", TagHomeVPNForeignDNS: "rvs-home", TagHomeVPNHop: "blocked"} {
		if got, _ := firstPanelRoute(t, c, from, "", "8.8.8.8"); got != want {
			t.Errorf("TCP from %s goes to %q, want %q", from, got, want)
		}
	}
}

// Every program on the VPS can call the hop.
func TestOnlyXrayItselfGetsThroughTheHop(t *testing.T) {
	hop := func(uuid string) (string, string) {
		portal := []ReversePortal{{InboundTag: "people", UUID: uuid, Tag: "rvs-home"}}
		c := vps(onVPS()).WithReverseTunnels(portal, nil).buildOrderedConfig()
		in := homeInbound(t, c, TagHomeVPNHop)
		settings := in["settings"].(map[string]interface{})
		server := panelOutbound(t, c, TagHomeVPNViaHop)["settings"].(map[string]interface{})["servers"].([]interface{})[0].(map[string]interface{})
		if in["listen"] != "127.0.0.3" || server["address"] != in["listen"] || server["port"] != in["port"] {
			t.Errorf("the hop is at %v:%v, called at %v:%v", in["listen"], in["port"], server["address"], server["port"])
		}
		if settings["auth"] != "password" || settings["udp"] != true || !reflect.DeepEqual(settings["accounts"], server["users"]) {
			t.Errorf("the hop takes %v, Xray calls with %v", settings, server["users"])
		}
		if c.Outbounds[0]["tag"] == TagHomeVPNViaHop {
			t.Error("everything without a rule takes the hop")
		}
		// the people's connection has counted all of it
		if _, counts := c.Policy["levels"].(map[string]interface{})[fmt.Sprint(settings["userLevel"])]; counts || settings["userLevel"] == nil {
			t.Errorf("the hop counts at level %v", settings["userLevel"])
		}
		account := settings["accounts"].([]interface{})[0].(map[string]interface{})
		return account["user"].(string), account["pass"].(string)
	}
	const secret = "0f1de942-0571-4f22-a4b2-e00451a76daa"
	user, pass := hop(secret)
	if _, again := hop(secret); again != pass {
		t.Error("each build has another password, so Xray restarts for nothing")
	}
	if _, other := hop("5384f6ac-ea19-4cfa-907c-bc2be8cb31e8"); other == pass {
		t.Error("every VPS has the same password")
	}
	if user == "" || len(pass) < 32 || strings.Contains(pass, secret[:8]) {
		t.Errorf("user %q has the password %q", user, pass)
	}
}

func TestTheHopStaysOffPortsInUse(t *testing.T) {
	const first = HomeVPNHopPort
	other := func(port int, ports string) func(*FullConfigBuilder) {
		return func(b *FullConfigBuilder) {
			b.WithInbounds([]*d.Inbound{peopleInbound(), {Tag: "other", Protocol: "vless", Port: port, PortRange: ports, Network: "tcp", Security: "none"}})
		}
	}
	for name, tc := range map[string]struct {
		taken func(*FullConfigBuilder)
		want  interface{}
	}{
		"nothing":                {func(*FullConfigBuilder) {}, first},
		"another connection":     {other(first, ""), first + 1},
		"a range of ports":       {other(21500, "21500-21600"), 21601},
		"the panel's own way in": {func(b *FullConfigBuilder) { b.node.AgentPort = first }, first + 1},
		"Xray's API":             {func(b *FullConfigBuilder) { b.WithAPI(true, first) }, first + 1},
		"an SSH or MTProto link": {func(b *FullConfigBuilder) { b.WithTunnelSocks([]TunnelSocks{{InboundID: 3, Port: first}}) }, first + 1},
		"all of them":            {other(20000, "20000-30000"), nil},
	} {
		b := vps(onVPS())
		tc.taken(b)
		c := b.buildOrderedConfig()
		var got interface{}
		for _, in := range c.Inbounds {
			if in["tag"] == TagHomeVPNHop {
				got = in["port"]
			}
		}
		if got != tc.want {
			t.Errorf("%s: the hop is on port %v, want %v", name, got, tc.want)
		}
		way := TagHomeVPNViaHop
		if tc.want == nil {
			way = "rvs-home"
		}
		if got := udpRoute(t, c, "people", "8.8.8.8"); got != way {
			t.Errorf("%s: UDP goes to %q, want %q", name, got, way)
		}
	}
}

func udpRoute(t *testing.T, c *OrderedConfig, inbound, host string) string {
	t.Helper()
	ctx := &rs.Context{Inbound: &session.Inbound{Tag: inbound}, Outbound: &session.Outbound{Target: net.UDPDestination(net.ParseAddress(host), 443)}}
	for _, rule := range parsedPanelRouting(t, c).Rule {
		condition, err := rule.BuildCondition()
		if err != nil {
			t.Fatal(err)
		}
		if condition.Apply(ctx) {
			return rule.GetTag()
		}
	}
	return ""
}

// The tunnel's rule comes and goes with the tunnel, the codes stay.
func TestNothingForeignLeavesFromTheVPSItself(t *testing.T) {
	rule := uint(1)
	intoTunnel := &d.RoutingRule{ID: rule, Enabled: true, Priority: 9000, InboundTags: jsontype.StringSlice{"people"}, OutboundTag: "rvs-home"}
	everything := &d.RoutingRule{ID: 2, Enabled: true, NetworkRules: jsontype.StringSlice{"tcp,udp"}, OutboundTag: "direct"}
	oneSite := &d.RoutingRule{ID: 3, Enabled: true, InboundTags: jsontype.StringSlice{"people"}, OutboundTag: "rvs-home",
		DomainRules: d.DomainMatcherSlice{{Type: "domain", Value: "example.net"}}}
	portal := []ReversePortal{{InboundTag: "people", UUID: "0f1de942-0571-4f22-a4b2-e00451a76daa", Email: "rvs-1", Tag: "rvs-home", RuleID: &rule}}
	for name, tc := range map[string]struct {
		portals []ReversePortal
		rules   []*d.RoutingRule
		want    string
	}{
		"tunnel":                          {portal, []*d.RoutingRule{intoTunnel}, "rvs-home"},
		"no tunnel":                       {nil, nil, "blocked"},
		"tunnel without its rule":         {portal, nil, "blocked"},
		"no tunnel, a rule for all":       {nil, []*d.RoutingRule{everything}, "blocked"},
		"tunnel, a rule for all":          {portal, []*d.RoutingRule{everything, intoTunnel}, "rvs-home"},
		"only one site into the tunnel":   {portal, []*d.RoutingRule{oneSite, everything}, "blocked"},
		"one site, then the tunnel":       {portal, []*d.RoutingRule{oneSite, intoTunnel}, "rvs-home"},
		"tunnel switched off by its rule": {portal, []*d.RoutingRule{{ID: rule, InboundTags: intoTunnel.InboundTags, OutboundTag: "rvs-home"}, everything}, "blocked"},
	} {
		h := onVPS()
		h.InboundTags = []string{"people", "people-before"} // two while the way changes
		c := vps(h).WithRoutingRules(tc.rules).WithReverseTunnels(tc.portals, nil).buildOrderedConfig()
		for _, host := range []string{"www.example.com", "8.8.8.8", "2001:4860:4860::8888", "10.10.34.35"} {
			if got, _ := firstPanelRoute(t, c, "people", "sara", host); got != tc.want {
				t.Errorf("%s: %s goes to %q, want %q", name, host, got, tc.want)
			}
			if got, _ := firstPanelRoute(t, c, "people-before", "sara", host); got != "blocked" {
				t.Errorf("%s: %s goes to %q on the connection without a tunnel", name, host, got)
			}
			ways := map[string]string{"people": "blocked", "people-before": "blocked"}
			if tc.want == "rvs-home" {
				ways["people"], ways[TagHomeVPNHop] = TagHomeVPNViaHop, "rvs-home"
			}
			for tag, want := range ways {
				if got := udpRoute(t, c, tag, host); got != want {
					t.Errorf("%s: UDP from %s to %s goes to %q, want %q", name, tag, host, got, want)
				}
			}
		}
		if hop := slices.ContainsFunc(c.Inbounds, func(in map[string]interface{}) bool { return in["tag"] == TagHomeVPNHop }); hop != (tc.want == "rvs-home") {
			t.Errorf("%s: there is a hop: %v", name, hop)
		}
		for _, tag := range h.InboundTags {
			if got, _ := firstPanelRoute(t, c, tag, "sara", "192.0.2.102"); got != TagHomeVPNDomestic {
				t.Errorf("%s: a domestic site is behind %q", name, got)
			}
		}
		if got, _ := firstPanelRoute(t, c, TagHomeVPNForeignDNS, "", "1.1.1.1"); got != tc.want {
			t.Errorf("%s: names are asked by way of %q, want %q", name, got, tc.want)
		}
		if got, _ := firstPanelRoute(t, c, "other", "", "8.8.8.8"); got == "blocked" {
			t.Errorf("%s: another connection is blocked", name)
		}
	}
}

func TestNamesAreAskedWithAMark(t *testing.T) {
	c := homeRouter().WithReverseTunnels(nil, tunnelTo(true)).WithHomeVPN(onRouter()).buildOrderedConfig()
	for _, tag := range []string{TagDirectForeign, TagDirectDomestic, TagHomeVPNDomestic, d.ReverseExitTag} {
		if got := panelSockopt(t, c, tag)["domainStrategy"]; got != "ForceIPv4" {
			t.Errorf("%s looks names up with %v, so the router's own resolver may be asked", tag, got)
		}
	}
	servers := c.DNS["servers"].([]interface{})
	if first := servers[0].(map[string]interface{}); first["tag"] != TagHomeVPNForeignDNS || first["domains"] != nil {
		t.Errorf("foreign names go to %v first", first)
	}
	for _, s := range servers[2:] {
		if s := s.(map[string]interface{}); s["skipFallback"] != true || !slices.Equal(s["domains"].([]string), []string{"domain:ir", "full:www.example.org"}) {
			t.Errorf("a domestic resolver may be asked for more: %v", s)
		}
	}
	for _, site := range []string{"shop.example.ir:443", "192.0.2.102:443"} {
		h := onRouter()
		h.Site = site
		c := homeRouter().WithHomeVPN(h).buildOrderedConfig()
		last := c.DNS["servers"].([]interface{})[3].(map[string]interface{})
		if !slices.Equal(last["domains"].([]string), []string{"domain:ir"}) {
			t.Errorf("%s: domains are %v", site, last["domains"])
		}
	}
}

// The mark alone isn't enough: the box's own resolver would ask in the clear.
func TestATunnelMadeByHandAsksThroughTheVPN(t *testing.T) {
	picked := func(mark uint32) *FullConfigBuilder {
		bridges := append(tunnelTo(false), tunnelTo(false)...)
		bridges[0].ExitOutboundTag = "mine"
		return homeRouter().WithOutbounds([]*d.Outbound{{ID: 4, Tag: "mine", Protocol: "freedom", Network: "tcp", SockoptSettings: &d.SockoptSettings{Mark: mark}}}).
			WithReverseTunnels(nil, bridges)
	}
	home := netmark.GroupMark(netmark.GroupDomestic)
	for name, tc := range map[string]struct {
		b    *FullConfigBuilder
		tag  string
		want interface{}
	}{
		"managed exit":              {homeRouter().WithReverseTunnels(nil, tunnelTo(false)), d.ReverseExitTag, "ForceIPv4"},
		"picked exit":               {picked(0), d.ReverseExitCopyTag(4), "ForceIPv4"},
		"picked exit with own line": {picked(home), d.ReverseExitCopyTag(4), nil},
		"exit beside that one":      {picked(home), d.ReverseExitTag, "ForceIPv4"},
	} {
		c := tc.b.buildOrderedConfig()
		if got := panelSockopt(t, c, tc.tag)["domainStrategy"]; got != tc.want {
			t.Errorf("%s: names are looked up with %v, want %v", name, got, tc.want)
		}
		if servers := c.DNS["servers"].([]interface{}); len(servers) != 4 {
			t.Errorf("%s: %d resolvers", name, len(servers))
		}
		for tag, want := range map[string]string{TagHomeVPNForeignDNS: TagDirectForeign, TagHomeVPNDomesticDNS: TagDirectDomestic} {
			if got, _ := firstPanelRoute(t, c, tag, "", "192.0.2.53"); got != want {
				t.Errorf("%s: %s leaves by %q", name, tag, got)
			}
		}
	}

	if c := homeRouter().buildOrderedConfig(); c.DNS != nil {
		t.Errorf("a router without a tunnel got a DNS section: %v", c.DNS)
	}
	node := &d.Node{DNSSettings: &d.DNSSettings{Servers: []d.DNSServer{{Address: "10.20.0.1"}}}}
	c := NewFullConfigBuilder(node).WithRouterMode(true).WithReverseTunnels(nil, tunnelTo(false)).buildOrderedConfig()
	if servers := c.DNS["servers"].([]interface{}); len(servers) != 1 || panelSockopt(t, c, d.ReverseExitTag)["domainStrategy"] != nil {
		t.Errorf("resolvers set by hand became %v, and the exit depends on them", servers)
	}
}

func TestResolversSetByHandStay(t *testing.T) {
	node := &d.Node{DNSSettings: &d.DNSSettings{QueryStrategy: "UseIP", Servers: []d.DNSServer{{Address: "9.9.9.9"}}}}
	c := NewFullConfigBuilder(node).WithRouterMode(true).WithInbounds([]*d.Inbound{peopleInbound()}).WithHomeVPN(onRouter()).buildOrderedConfig()
	servers := c.DNS["servers"].([]interface{})
	if servers[0] != "9.9.9.9" || len(servers) != 3 || c.DNS["queryStrategy"] != "UseIP" {
		t.Errorf("the DNS section became %v", c.DNS)
	}
}

func dnsAddresses(c *OrderedConfig) []string {
	servers, _ := c.DNS["servers"].([]interface{})
	var out []string
	for _, s := range servers {
		if set, ok := s.(map[string]interface{}); ok {
			s = set["address"]
		}
		out = append(out, s.(string))
	}
	return out
}

func TestAResolverThatAsksInTheClearIsLeftOut(t *testing.T) {
	ours := append(slices.Clone(homeVPNForeignDNS), homeVPNDomesticDNS...)
	router := func(servers []d.DNSServer) *FullConfigBuilder {
		return NewFullConfigBuilder(&d.Node{DNSSettings: &d.DNSSettings{Servers: servers}}).WithRouterMode(true).WithInbounds([]*d.Inbound{peopleInbound()})
	}
	ways := map[string]struct {
		build func([]d.DNSServer) *FullConfigBuilder
		exit  string
	}{
		"VPN server": {func(s []d.DNSServer) *FullConfigBuilder { return router(s).WithHomeVPN(onRouter()) }, TagDirectForeign},
		"two tunnels": {func(s []d.DNSServer) *FullConfigBuilder {
			return router(s).WithReverseTunnels(nil, append(tunnelTo(true), tunnelTo(false)...))
		}, d.ReverseExitTag},
	}
	for _, clear := range []string{
		"localhost", "LocalHost", "127.0.0.1", "::1", "tcp://127.0.0.1:5353", "https://localhost/dns-query",
		"quic+local://dns.example.org", "https+local://9.9.9.9/dns-query", "tcp+local://9.9.9.9", "h2c+local://9.9.9.9/dns-query",
	} {
		for name, way := range ways {
			for _, tc := range []struct {
				byHand []d.DNSServer
				want   []string
			}{
				{[]d.DNSServer{{Address: clear}}, ours},
				{[]d.DNSServer{{Address: clear, Domains: []string{"domain:example.com"}, SkipFallback: true}, {Address: "9.9.9.9"}}, append([]string{"9.9.9.9"}, ours...)},
			} {
				c := way.build(tc.byHand).buildOrderedConfig()
				if got := dnsAddresses(c); !slices.Equal(got, tc.want) {
					t.Errorf("%s, %s: the resolvers are %v, want %v", name, clear, got, tc.want)
				}
				if got := panelSockopt(t, c, way.exit)["domainStrategy"]; got != "ForceIPv4" {
					t.Errorf("%s, %s: %s looks names up with %v", name, clear, way.exit, got)
				}
				asked := 0
				for _, rule := range c.Routing["rules"].([]map[string]interface{}) {
					if tags, _ := rule["inboundTag"].([]string); slices.Contains(tags, TagHomeVPNForeignDNS) {
						asked++
					}
				}
				if asked != 1 {
					t.Errorf("%s, %s: %d rules for our foreign resolvers", name, clear, asked)
				}
			}
		}
	}

	for name, b := range map[string]*FullConfigBuilder{
		"a router without both": router([]d.DNSServer{{Address: "localhost"}}),
		"a server with a bridge": NewFullConfigBuilder(&d.Node{DNSSettings: &d.DNSSettings{Servers: []d.DNSServer{{Address: "localhost"}}}}).
			WithReverseTunnels(nil, tunnelTo(false)),
	} {
		if got := dnsAddresses(b.buildOrderedConfig()); !slices.Equal(got, []string{"localhost"}) {
			t.Errorf("%s asks %v", name, got)
		}
	}
	for _, marked := range []string{"9.9.9.9", "10.20.0.1", "2620:fe::fe", "tcp://9.9.9.9", "https://dns.example.org/dns-query", "dns.example.org", "fakedns"} {
		if asksPastTheRules(marked) {
			t.Errorf("%s was left out", marked)
		}
	}
}

// Its own final rules come first, and the router's address before those.
func TestARoutersOwnAddressIsClosedOnEveryWayOut(t *testing.T) {
	c := homeRouter().WithReverseTunnels(nil, tunnelTo(true)).WithHomeVPN(onRouter()).buildOrderedConfig()
	for _, tag := range []string{TagDirectForeign, TagDirectDomestic, TagHomeVPNDomestic, d.ReverseExitTag} {
		rules := panelOutbound(t, c, tag)["settings"].(map[string]interface{})["finalRules"].([]map[string]interface{})
		if rules[0]["action"] != "block" || !slices.Contains(rules[0]["ip"].([]string), "203.0.113.57") {
			t.Errorf("%s starts with %v", tag, rules[0])
		}
	}
}

func TestOneUDPSessionStaysDomestic(t *testing.T) {
	home := onRouter()
	home.DomesticCIDRs = append(home.DomesticCIDRs, "217.218.127.0/24")
	for name, tc := range map[string]struct {
		b         *FullConfigBuilder
		own, site string
	}{
		"router": {homeRouter().WithHomeVPN(home), "203.0.113.57", "217.218.127.127"},
		"VPS":    {vps(onVPS()), "192.0.2.45", "192.0.2.102"},
	} {
		c := tc.b.buildOrderedConfig()
		tag, _ := firstPanelRoute(t, c, "people", "sara", tc.site)
		rules, _ := panelOutbound(t, c, tag)["settings"].(map[string]interface{})["finalRules"].([]map[string]interface{})
		if len(rules) != 3 || rules[0]["action"] != "block" || rules[0]["network"] != nil ||
			rules[1]["network"] != "udp" || rules[1]["action"] != "allow" || !slices.Contains(rules[1]["ip"].([]string), "192.0.2.0/24") ||
			!reflect.DeepEqual(rules[2], map[string]interface{}{"action": "block", "network": "udp"}) {
			t.Errorf("%s: the domestic way out %s has %v", name, tag, rules)
			continue
		}
		for _, closed := range []string{"192.168.0.0/16", tc.own} {
			if !slices.Contains(rules[0]["ip"].([]string), closed) {
				t.Errorf("%s: %s is open", name, closed)
			}
		}
		if c.Outbounds[0]["tag"] == TagHomeVPNDomestic {
			t.Errorf("%s: everything without a rule leaves by it too", name)
		}
	}
}

// Without a word from the other end, both have to let go of a dead connection.
func TestADeadTunnelConnectionEndsAtBothEnds(t *testing.T) {
	xmux := func(bridges []ReverseBridge, tags ...string) interface{} {
		h := onRouter()
		h.TunnelTags = tags
		c := homeRouter().WithReverseTunnels(nil, bridges).WithHomeVPN(h).buildOrderedConfig()
		stream := panelOutbound(t, c, "rvs-link")["streamSettings"].(map[string]interface{})
		settings, _ := stream["xhttpSettings"].(map[string]interface{})
		return settings["xmux"]
	}
	want := map[string]interface{}{"maxConnections": 3, "hMaxRequestTimes": "600-900", "hMaxReusableSecs": "1800-3000", "hKeepAlivePeriod": 10}
	bridges := tunnelOverXHTTP()
	if got := xmux(bridges, "rvs-in"); !reflect.DeepEqual(got, want) {
		t.Errorf("the link has %v", got)
	}
	if got := bridges[0].Outbound["streamSettings"].(map[string]interface{})["xhttpSettings"].(map[string]interface{})["xmux"]; got != nil {
		t.Errorf("the caller's link changed: %v", got)
	}
	if got := xmux(tunnelOverXHTTP()); got != nil {
		t.Errorf("a tunnel made by hand has %v", got)
	}
	if got := xmux(tunnelTo(true), "rvs-in"); got != nil {
		t.Errorf("a link without XHTTP has %v", got)
	}
	readBack := tunnelOverXHTTP()
	readBack[0].Outbound["streamSettings"].(map[string]interface{})["xhttpSettings"].(map[string]interface{})["xmux"] = map[string]interface{}{"maxConcurrency": "0", "hKeepAlivePeriod": float64(0)}
	if got := xmux(readBack, "rvs-in"); !reflect.DeepEqual(got, want) {
		t.Errorf("a link read back has %v", got)
	}
	own := tunnelOverXHTTP()
	own[0].Outbound["streamSettings"].(map[string]interface{})["xhttpSettings"].(map[string]interface{})["xmux"] = map[string]interface{}{"maxConcurrency": "1-1"}
	if got := xmux(own, "rvs-in"); !reflect.DeepEqual(got, map[string]interface{}{"maxConcurrency": "1-1", "hKeepAlivePeriod": 10}) {
		t.Errorf("values set by hand became %v", got)
	}

	timeout := func(bridges []ReverseBridge, tags ...string) interface{} {
		h := onRouter()
		h.TunnelTags = tags
		return panelSockopt(t, homeRouter().WithReverseTunnels(nil, bridges).WithHomeVPN(h).buildOrderedConfig(), "rvs-link")["tcpUserTimeout"]
	}
	ownTimeout := tunnelTo(true)
	ownTimeout[0].Outbound["streamSettings"].(map[string]interface{})["sockopt"] = map[string]interface{}{"tcpUserTimeout": 9000}
	for name, tc := range map[string]struct{ got, want interface{} }{
		"the link":              {timeout(tunnelOverXHTTP(), "rvs-in"), 30000},
		"a link without XHTTP":  {timeout(tunnelTo(true), "rvs-in"), 30000},
		"a link set by hand":    {timeout(ownTimeout, "rvs-in"), 9000},
		"a tunnel made by hand": {timeout(tunnelOverXHTTP()), nil},
	} {
		if tc.got != tc.want {
			t.Errorf("%s lets go after %v ms, want %v", name, tc.got, tc.want)
		}
	}

	people := homeInbound(t, vps(onVPS()).buildOrderedConfig(), "people")["streamSettings"].(map[string]interface{})
	if got := people["sockopt"]; !reflect.DeepEqual(got, map[string]interface{}{"tcpUserTimeout": 30000}) {
		t.Errorf("the VPS's connection has %v", got)
	}
	in := peopleInbound()
	in.SockoptSettings = &d.SockoptSettings{TcpUserTimeout: 9000}
	c := vps(onVPS()).WithInbounds([]*d.Inbound{in}).buildOrderedConfig()
	if got := homeInbound(t, c, "people")["streamSettings"].(map[string]interface{})["sockopt"].(map[string]interface{})["tcpUserTimeout"]; got != 9000 {
		t.Errorf("a timeout set by hand became %v", got)
	}
}

func TestAPlainServerIgnoresTheRoutersPart(t *testing.T) {
	b := func() *FullConfigBuilder {
		return NewFullConfigBuilder(&d.Node{}).WithInbounds([]*d.Inbound{peopleInbound()})
	}
	plain, _ := b().Build()
	got, err := b().WithHomeVPN(onRouter()).Build()
	if err != nil || got != plain {
		t.Errorf("a node that is no router changed: %v\n%s", err, got)
	}
}

func homeInbound(t *testing.T, c *OrderedConfig, tag string) map[string]interface{} {
	t.Helper()
	for _, in := range c.Inbounds {
		if in["tag"] == tag {
			return in
		}
	}
	raw, _ := json.Marshal(c.Inbounds)
	t.Fatalf("no inbound %s in %s", tag, raw)
	return nil
}
