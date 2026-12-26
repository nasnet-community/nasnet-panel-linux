package xray

import (
	"crypto/sha256"
	"fmt"
	"net"
	"net/netip"
	"net/url"
	"slices"
	"strconv"
	"strings"

	nodeDomain "github.com/nasnet-community/nasnet-panel-linux/internal/node/domain"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/netmark"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/nft"
)

// Tags of what the VPN server adds to a built config. Never stored or shown.
// The DNS ones also serve a tunnel's exit on a router without it.
const (
	TagHomeVPNTarget      = "hv-target"
	TagHomeVPNDomestic    = "hv-domestic"
	TagHomeVPNForeignDNS  = "hv-dns-foreign"
	TagHomeVPNDomesticDNS = "hv-dns-domestic"
	TagHomeVPNHop         = "hv-udp-hop"
	TagHomeVPNViaHop      = "hv-udp-via-hop"
)

// Asked in turn, each over the line its answers are used on.
var (
	homeVPNForeignDNS  = []string{"1.1.1.1", "8.8.8.8"}
	homeVPNDomesticDNS = []string{"217.218.127.127", "217.218.155.155"}
)

// Asked at the domestic resolvers. It says nothing about the way a site takes.
const homeVPNDomesticNames = "domain:ir"

// An address of its own, so a firewall rule can name it without the port.
const homeVPNTargetAddr = nft.HomeVPNTarget

// Both ends have to notice a tunnel connection that died without a word, after
// a new address for example, or the VPS goes on sending into it.
const (
	homeVPNLinkPing = 10 // seconds
	// Counts for phones too: one without a signal for longer starts its download again.
	homeVPNDeadAfter = 30_000 // milliseconds
)

// The hop has an address of its own and a port Linux doesn't hand out by itself,
// so only a program that takes this port on every address gets in its way.
const (
	homeVPNHopAddr = "127.0.0.3"
	// HomeVPNHopPort is the first one tried, see hopPort.
	HomeVPNHopPort = 21543
	// A level without a policy counts nothing: the people's connection did already.
	homeVPNHopLevel = 1000
)

type HomeVPNRole string

const (
	HomeVPNRouter HomeVPNRole = "router"
	HomeVPNVPS    HomeVPNRole = "vps"
)

// HomeVPNConfig is the VPN server's part in one node's config.
type HomeVPNConfig struct {
	Role          HomeVPNRole
	InboundTags   []string // the people's, also while the server is off
	TunnelTags    []string // its own tunnel, not the ones made by hand
	Site          string   // host:port, the REALITY dest as it is stored
	TargetPort    int      // loopback port that leads to Site, router only
	DomesticCIDRs []string
	OwnAddrs      []netip.Addr // closed to people
}

// WithHomeVPN adds the VPN server's part. Nil adds nothing.
func (b *FullConfigBuilder) WithHomeVPN(h *HomeVPNConfig) *FullConfigBuilder {
	b.homeVPN = h
	return b
}

// homeVPNRouter is the VPN server's part when this node is the router's own.
func (b *FullConfigBuilder) homeVPNRouter() *HomeVPNConfig {
	if b.homeVPN == nil || b.homeVPN.Role != HomeVPNRouter || !b.routerMode {
		return nil
	}
	return b.homeVPN
}

func (b *FullConfigBuilder) applyHomeVPN(c *OrderedConfig) {
	if h := b.homeVPNRouter(); h != nil {
		b.applyHomeVPNRouter(c, h)
	} else if b.homeVPN != nil && b.homeVPN.Role == HomeVPNVPS {
		b.applyHomeVPNVPS(c, b.homeVPN)
	}
}

func (b *FullConfigBuilder) applyHomeVPNRouter(c *OrderedConfig, h *HomeVPNConfig) {
	rules := addHomeVPNTarget(c, h)

	addRouterDNS(c, h.Site)
	rules = append(rules, routerDNSRules()...)
	for _, o := range RouterOutbounds(b.routerWANs) {
		closeHomeVPNExit(outboundByTag(c, o.Tag), h.OwnAddrs)
	}

	if len(h.InboundTags) > 0 {
		c.Outbounds = append(c.Outbounds, b.cloneOutboundWithMark(homeVPNDomesticExit(h), TagHomeVPNDomestic, netmark.GroupMark(netmark.GroupDomestic)))
		closed := inboundRule(h.InboundTags, "blocked")
		closed["ip"] = append(slices.Clone(privateRanges), addrStrings(h.OwnAddrs)...)
		rules = append(rules, closed)
		rules = append(rules, domesticRules(h, TagHomeVPNDomestic)...)
	}
	insertAfterAPIRule(c, rules)
}

// applyHomeVPNVPS lets domestic sites out right there. The way out refuses
// private addresses, so they need no rule.
func (b *FullConfigBuilder) applyHomeVPNVPS(c *OrderedConfig, h *HomeVPNConfig) {
	if len(h.InboundTags) == 0 {
		return
	}
	for _, in := range c.Inbounds {
		if tag, _ := in["tag"].(string); slices.Contains(h.InboundTags, tag) {
			dropDeadConnections(in)
		}
	}
	// The rule into the tunnel takes everything, so an address rule needs the
	// name looked up before it.
	c.Routing["domainStrategy"] = "IPOnDemand"
	c.Outbounds = append(c.Outbounds, homeVPNDomesticExit(h))
	insertAfterAPIRule(c, domesticRules(h, TagHomeVPNDomestic))
	tunnel := b.blockTheRest(c, h.InboundTags)
	b.hopUDP(c, h.InboundTags, tunnel)
	setVPSDNS(c)
	first := []map[string]interface{}{inboundRule([]string{TagHomeVPNForeignDNS}, tunnel)}
	if len(h.OwnAddrs) > 0 {
		closed := inboundRule(append(slices.Clone(h.InboundTags), TagHomeVPNHop), "blocked")
		closed["ip"] = addrStrings(h.OwnAddrs)
		first = append(first, closed)
	}
	insertAfterAPIRule(c, first)
}

// blockTheRest ends the people's rules on a VPS. The tunnel's rule comes and
// goes with the tunnel, and without it they would leave from the VPS itself.
// It returns the tunnel they take, "blocked" for none.
func (b *FullConfigBuilder) blockTheRest(c *OrderedConfig, people []string) string {
	tunnel := "blocked"
	rules, _ := c.Routing["rules"].([]map[string]interface{})
	for _, tag := range people {
		end := 0
		for i, rule := range rules {
			from, _ := rule["inboundTag"].([]string)
			if !slices.Contains(from, tag) {
				continue
			}
			if rule["outboundTag"] == TagHomeVPNDomestic {
				end = i + 1
			} else if b.intoTunnel(rule) {
				end, tunnel = i+1, rule["outboundTag"].(string)
				break
			}
		}
		rules = slices.Insert(rules, end, inboundRule([]string{tag}, "blocked"))
	}
	c.Routing["rules"] = rules
	return tunnel
}

// hopUDP takes the people's UDP into the tunnel by way of a loopback inbound. A
// stream that began without a tunnel would hang for good, the hop drops it after
// a minute without an answer.
func (b *FullConfigBuilder) hopUDP(c *OrderedConfig, people []string, tunnel string) {
	at := slices.IndexFunc(b.reversePortals, func(p ReversePortal) bool { return p.Tag == tunnel })
	port := b.hopPort()
	if at < 0 || port == 0 {
		return
	}
	// Every program on the VPS can reach the port. The password comes from the
	// tunnel's secret, so it is the same in each build and isn't stored.
	account := map[string]interface{}{
		"user": TagHomeVPNHop,
		"pass": fmt.Sprintf("%x", sha256.Sum256([]byte(TagHomeVPNHop+" "+b.reversePortals[at].UUID))),
	}
	c.Inbounds = append(c.Inbounds, map[string]interface{}{
		"tag": TagHomeVPNHop, "listen": homeVPNHopAddr, "port": port, "protocol": "socks",
		"settings": map[string]interface{}{
			"auth": "password", "accounts": []interface{}{account}, "udp": true, "userLevel": homeVPNHopLevel,
		},
	})
	c.Outbounds = append(c.Outbounds, map[string]interface{}{
		"tag": TagHomeVPNViaHop, "protocol": "socks",
		"settings": map[string]interface{}{"servers": []interface{}{
			map[string]interface{}{"address": homeVPNHopAddr, "port": port, "users": []interface{}{account}},
		}},
	})

	udp := func(from []string, to string) map[string]interface{} {
		rule := inboundRule(from, to)
		rule["network"] = "udp"
		return rule
	}
	var rules []map[string]interface{}
	existing, _ := c.Routing["rules"].([]map[string]interface{})
	for _, rule := range existing {
		if rule["outboundTag"] == tunnel && b.intoTunnel(rule) {
			from, _ := rule["inboundTag"].([]string)
			from = slices.DeleteFunc(slices.Clone(from), func(tag string) bool { return !slices.Contains(people, tag) })
			if len(from) > 0 {
				rules = append(rules, udp(from, TagHomeVPNViaHop))
			}
		}
		rules = append(rules, rule)
	}
	c.Routing["rules"] = rules
	// ahead of the rules made by hand, they had their say about the people's connection
	hop := []string{TagHomeVPNHop}
	insertAfterAPIRule(c, []map[string]interface{}{udp(hop, tunnel), inboundRule(hop, "blocked")})
}

// hopPort is the first port nothing in this config listens on, 0 for none: UDP
// then goes into the tunnel without the hop.
func (b *FullConfigBuilder) hopPort() int {
	for port := HomeVPNHopPort; port < HomeVPNHopPort+100; port++ {
		if port != b.apiPort && port != b.node.AgentPort &&
			!slices.ContainsFunc(b.inbounds, func(in *nodeDomain.Inbound) bool { return in != nil && in.ListensOn(port) }) &&
			!slices.ContainsFunc(b.tunnelSocks, func(t TunnelSocks) bool { return t.Port == port }) {
			return port
		}
	}
	return 0
}

// intoTunnel reports whether a rule sends all of a connection into a tunnel.
func (b *FullConfigBuilder) intoTunnel(rule map[string]interface{}) bool {
	for key := range rule {
		if !slices.Contains([]string{"type", "ruleTag", "inboundTag", "outboundTag"}, key) {
			return false
		}
	}
	return slices.ContainsFunc(b.reversePortals, func(p ReversePortal) bool { return p.Tag == rule["outboundTag"] })
}

// setVPSDNS asks for domestic names right there and for all others through the
// tunnel: the VPS's own resolver would see them, and may lie about them. It
// replaces what was set by hand, since a fallback alone would undo that. Only
// fixed addresses stay. By TCP, as UDP can hang when a tunnel comes back.
func setVPSDNS(c *OrderedConfig) {
	hosts := c.DNS["hosts"]
	c.DNS = map[string]interface{}{
		"queryStrategy": "UseIPv4",
		// last, because a name that no server wants goes to the first one
		"servers": append(foreignDNS("tcp://"), map[string]interface{}{
			"address": "localhost", "domains": []string{homeVPNDomesticNames}, "skipFallback": true, "finalQuery": true,
		}),
	}
	if hosts != nil {
		c.DNS["hosts"] = hosts
	}
}

func foreignDNS(scheme string) []interface{} {
	var servers []interface{}
	for _, addr := range homeVPNForeignDNS {
		servers = append(servers, map[string]interface{}{"address": scheme + addr, "tag": TagHomeVPNForeignDNS})
	}
	return servers
}

// addHomeVPNTarget sends REALITY's own connection through a loopback inbound:
// its dialer can't be marked, an outbound can. Returns the rule for it, by the
// way out that closes the home: the site's name may turn to an address there.
func addHomeVPNTarget(c *OrderedConfig, h *HomeVPNConfig) []map[string]interface{} {
	host, port, err := net.SplitHostPort(h.Site)
	sitePort, perr := strconv.Atoi(port)
	if err != nil || perr != nil || h.TargetPort == 0 {
		return nil
	}
	used := false
	for _, in := range c.Inbounds {
		tag, _ := in["tag"].(string)
		stream, _ := in["streamSettings"].(map[string]interface{})
		reality, _ := stream["realitySettings"].(map[string]interface{})
		if reality == nil || !slices.Contains(h.InboundTags, tag) {
			continue
		}
		reality["dest"] = net.JoinHostPort(homeVPNTargetAddr, strconv.Itoa(h.TargetPort))
		used = true
	}
	if !used {
		return nil
	}
	c.Inbounds = append(c.Inbounds, map[string]interface{}{
		"tag":      TagHomeVPNTarget,
		"listen":   homeVPNTargetAddr,
		"port":     h.TargetPort,
		"protocol": "dokodemo-door",
		"settings": map[string]interface{}{"address": host, "port": sitePort, "network": "tcp"},
	})
	return []map[string]interface{}{inboundRule([]string{TagHomeVPNTarget}, TagHomeVPNDomestic)}
}

// homeVPNDomesticExit is the people's way to domestic sites, with everything
// private closed. One UDP session can send anywhere, so each packet has to go
// to a domestic address. Names are Xray's to look up, not the system's.
func homeVPNDomesticExit(h *HomeVPNConfig) map[string]interface{} {
	rules := []map[string]interface{}{
		{"action": "block", "ip": append(slices.Clone(privateRanges), addrStrings(h.OwnAddrs)...)},
	}
	if len(h.DomesticCIDRs) > 0 {
		rules = append(rules, map[string]interface{}{"action": "allow", "network": "udp", "ip": h.DomesticCIDRs})
	}
	rules = append(rules, map[string]interface{}{"action": "block", "network": "udp"})
	return map[string]interface{}{
		"tag": TagHomeVPNDomestic, "protocol": "freedom",
		"settings":       map[string]interface{}{"finalRules": rules},
		"streamSettings": map[string]interface{}{"sockopt": map[string]interface{}{"domainStrategy": "ForceIPv4"}},
	}
}

// closeHomeVPNExit makes a way out look names up with Xray's own DNS, whose
// questions carry a mark, and refuses the router's own address: the routing
// rule only sees the first answer for a name.
func closeHomeVPNExit(out map[string]interface{}, own []netip.Addr) {
	if out == nil {
		return
	}
	outboundSockopt(out)["domainStrategy"] = "ForceIPv4"
	if len(own) == 0 {
		return
	}
	settings, _ := out["settings"].(map[string]interface{})
	if settings == nil {
		settings = map[string]interface{}{}
		out["settings"] = settings
	}
	rules, _ := settings["finalRules"].([]map[string]interface{})
	settings["finalRules"] = append([]map[string]interface{}{{"action": "block", "ip": addrStrings(own)}}, rules...)
}

// addRouterDNS asks for foreign names through the VPN and for domestic ones,
// and the site's, over the home line. The router's own resolver has no mark, so
// it would ask in the clear while the VPN is down: set by hand it is left out.
func addRouterDNS(c *OrderedConfig, site string) {
	if c.DNS == nil {
		c.DNS = map[string]interface{}{}
	}
	byHand, _ := c.DNS["servers"].([]interface{})
	servers := slices.DeleteFunc(slices.Clone(byHand), asksPastTheRules)
	if len(servers) == 0 || len(servers) < len(byHand) { // somebody has to answer instead
		servers = append(servers, foreignDNS("")...)
	}
	domains := []string{homeVPNDomesticNames}
	if host, _, err := net.SplitHostPort(site); err == nil && host != "" {
		if _, err := netip.ParseAddr(host); err != nil && !strings.HasSuffix(strings.ToLower(host), ".ir") {
			domains = append(domains, "full:"+host)
		}
	}
	for _, addr := range homeVPNDomesticDNS {
		servers = append(servers, map[string]interface{}{
			"address": addr, "tag": TagHomeVPNDomesticDNS, "domains": domains, "skipFallback": true,
		})
	}
	c.DNS["servers"] = servers
	if c.DNS["queryStrategy"] == nil {
		c.DNS["queryStrategy"] = "UseIPv4" // router mode has no IPv6
	}
}

// asksPastTheRules reports whether Xray asks a resolver without a routing rule
// and so without a mark, or asks this machine, whose own questions have none.
func asksPastTheRules(server interface{}) bool {
	if set, ok := server.(map[string]interface{}); ok {
		server = set["address"]
	}
	addr, _ := server.(string)
	host := strings.ToLower(addr)
	if u, err := url.Parse(host); err == nil && u.Host != "" {
		if strings.HasSuffix(u.Scheme, "+local") {
			return true
		}
		host = u.Hostname()
	}
	ip, err := netip.ParseAddr(host)
	return host == "localhost" || err == nil && ip.Unmap().IsLoopback()
}

func routerDNSRules() []map[string]interface{} {
	return []map[string]interface{}{
		inboundRule([]string{TagHomeVPNForeignDNS}, TagDirectForeign),
		inboundRule([]string{TagHomeVPNDomesticDNS}, TagDirectDomestic),
	}
}

func dropDeadConnections(end map[string]interface{}) {
	if sock := outboundSockopt(end); sock["tcpUserTimeout"] == nil {
		sock["tcpUserTimeout"] = homeVPNDeadAfter
	}
}

// pingHomeVPNLink makes the router notice a dead link. One xmux value switches
// Xray's defaults for the others off, so they are written out.
func pingHomeVPNLink(link map[string]interface{}) {
	stream, _ := link["streamSettings"].(map[string]interface{})
	settings, _ := stream["xhttpSettings"].(map[string]interface{})
	if settings == nil {
		return
	}
	xmux := map[string]interface{}{}
	set, _ := settings["xmux"].(map[string]interface{})
	for key, value := range set {
		if s := fmt.Sprint(value); s != "" && s != "0" { // a link read back has a zero for each
			xmux[key] = value
		}
	}
	if len(xmux) == 0 {
		xmux = map[string]interface{}{"maxConnections": 3, "hMaxRequestTimes": "600-900", "hMaxReusableSecs": "1800-3000"}
	}
	if xmux["hKeepAlivePeriod"] == nil {
		xmux["hKeepAlivePeriod"] = homeVPNLinkPing
	}
	settings["xmux"] = xmux
}

// domesticRules goes by address, like the router does for the home: a .ir site
// on a foreign network takes the VPN.
func domesticRules(h *HomeVPNConfig, outboundTag string) []map[string]interface{} {
	if len(h.DomesticCIDRs) == 0 {
		return nil
	}
	rule := inboundRule(h.InboundTags, outboundTag)
	rule["ip"] = h.DomesticCIDRs
	return []map[string]interface{}{rule}
}

func inboundRule(inboundTags []string, outboundTag string) map[string]interface{} {
	return map[string]interface{}{
		"type": "field", "inboundTag": slices.Clone(inboundTags), "outboundTag": outboundTag,
	}
}

func outboundByTag(c *OrderedConfig, tag string) map[string]interface{} {
	for _, out := range c.Outbounds {
		if out["tag"] == tag {
			return out
		}
	}
	return nil
}

func addrStrings(addrs []netip.Addr) []string {
	out := make([]string, 0, len(addrs))
	for _, a := range addrs {
		if a.IsValid() {
			out = append(out, a.Unmap().String())
		}
	}
	return out
}
