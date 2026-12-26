package nft

// Package nft owns `table inet nasnet` — the entire firewall and mangle surface this panel installs.

import (
	"fmt"
	"strconv"
	"strings"

	"github.com/nasnet-community/nasnet-panel-linux/pkg/netmark"
)

const (
	TableFamily = "inet"
	TableName   = "nasnet"
)

// Pin records that flows arriving on IfName belong to uplink Index, so their
// replies leave by the same uplink. Index is an uplink index.
type Pin struct {
	IfName string
	Index  uint32
}

// Set is a named nftables set. Interval sets hold geoip CIDRs
type Set struct {
	Name     string
	Family   string // "ipv4_addr" | "ipv6_addr"
	Interval bool
	Timeout  string // nftables duration
	Elements []string
}

// LANClassify marks forwarded LAN traffic by destination
type LANClassify struct {
	BridgeName    string
	DomesticV4Set string
	DomesticV6Set string
	// DishSubnet and VPNNets are the private ranges that aren't behind a home line.
	DishSubnet string
	VPNNets    []string
}

// Private addresses beyond the home's own networks belong to the provider or to
// the national network. Not 100.64.0.0/10: Starlink uses that one.
const homeLineRanges = "10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16"

// HomeDNS answers every question from the home right here, whatever server a
// device was told to use: one in the country would get foreign names over the
// home line, in plain text.
type HomeDNS struct {
	BridgeName string
}

// FilterForward is LAN isolation
type FilterForward struct {
	BridgeName  string
	UplinkNames []string
}

// PortForward is one rendered DNAT rule
type PortForward struct {
	IfName  string
	Proto   string
	DPort   int
	ToAddr  string
	ToPort  int
	Comment string
}

// InputAccept is one rendered accept
type InputAccept struct {
	IfNames []string
	Proto   string
	Port    int
	Comment string
}

// FilterInput is the box's own exposure. Policy drop.
type FilterInput struct {
	LocalIfNames []string
	Accepts      []InputAccept
	// PortMapReplyIfNames are the uplinks the upstream port mapper is asking
	// on. Some routers answer a discovery from a port conntrack cannot tie
	// back to the request, so the client's own port is named here. Empty
	// unless the feature is on.
	PortMapReplyIfNames []string
	PortMapReplyPort    int
}

// PanelGuard keeps the panel's login off the internet, and off the VPN server's
// people. IfNames are the lines and VPN interfaces it is closed on, never a way in
// from home.
type PanelGuard struct {
	Ports   []int
	IfNames []string
}

// HomeVPNTarget is where Xray waits for its own connection to the VPN server's
// site. Nothing else on a router may listen there.
const HomeVPNTarget = "127.0.0.2"

// Resolvers the kill switch lets through, so an endpoint hostname can be
// resolved before the tunnel exists.
const SetDoHBootstrap = "doh_bootstrap"

// The NasNet API, while a claim is asking it for the VPN this box lacks.
const SetNasNetAPI = "nasnet_api"

// Targets the health probe may reach past the kill switch.
// One set per secondary leg, so a line with its own checks cannot reach
// another line's. Suffixed by uplink index, which is unique per slot.
const SetProbePrefix = "probe_v4"

func ProbeSetName(uplinkIndex uint32) string {
	return fmt.Sprintf("%s_%d", SetProbePrefix, uplinkIndex)
}

// Named counters the flow page reads. Declared as a block so a chain
// referencing one can never abort the transaction.
const (
	CounterDomestic   = "cnt_domestic"
	CounterForeign    = "cnt_foreign"
	CounterKillSwitch = "cnt_killswitch"
)

// KillSwitchLeg is one secondary uplink's exemptions. Its own pin and nothing
// else, so a tunnel on one WAN cannot leave by another.
type KillSwitchLeg struct {
	IfName string
	// The health probe has to reach the gateway or the uplink reads as down
	// forever. Empty before the first lease.
	GatewayIP string
	PinValue  uint32
	// This leg's own probe destinations, and the set holding them. Both empty
	// renders no exemption for it. Name it with ProbeSetName.
	ProbeSet string
	ProbeIPs []string
}

// Drops everything leaving a secondary uplink in the clear. Rendered whenever
// one exists, tunnel or not, and unlike the input firewall it is not a setting.
type KillSwitch struct {
	Legs []KillSwitchLeg
	// Keeps the Starlink dish's own API reachable. Empty omits it.
	DishSubnet string
	// Match the tunnel's transport, the one thing allowed out in the clear.
	MarkMask uint32
	// The DoH resolvers. Empty renders no exemption at all.
	BootstrapIPs []string
	// The NasNet API's addresses. Empty, which is nearly always, renders no
	// exemption.
	APIIPs []string
	// The health probe's own traffic. Zero renders no exemption; the
	// destinations live per leg.
	ProbeMark uint32
	// The port mapper's own chatter: SSDP and NAT-PMP/PCP. Mark-gated, so it is
	// inert unless our own sockets stamp it. TCP to the IGD rides the per-leg
	// gateway exemption — control URLs are always repointed there.
	PortmapMark uint32
	// ForeignGuard names domestic lines that foreign traffic must not leave by:
	// the VPN rides them, so only its own pinned packets may.
	ForeignGuard []string
}

// Ruleset is the complete desired state of the owned table. Zero value renders
// an empty table, which is a valid "everything off" state
type Ruleset struct {
	// Connmark enables the masked save/restore pair that download shaping,
	// forwarded reply-path pinning and the DNAT ingress pin all depend on.
	Connmark bool

	// Counters enables the named traffic counters the flow page reads.
	Counters bool

	// IngressPins stamp the arrival uplink into ct mark. Requires Connmark.
	IngressPins []Pin

	// Sets are the named sets the classification rules reference
	Sets []Set
	// LANClassify marks forwarded LAN traffic by destination.
	LANClassify *LANClassify
	// WifiRoutes are the Wi-Fi networks that don't follow it.
	WifiRoutes *WifiRoutes
	// Guest shuts the guest networks in.
	Guest *GuestNet
	// Names are the resolvers beside the home's own.
	Names []NamesView
	// HomeDNS keeps the home's questions away from other servers.
	HomeDNS *HomeDNS
	// Masquerade lists the uplink kernel names to source-NAT on egress.
	Masquerade []string
	// PortForwards render the nat_pre chain.
	PortForwards []PortForward
	// FilterForward is LAN isolation.
	FilterForward *FilterForward
	// PanelGuard opens the panel only from home.
	PanelGuard *PanelGuard
	// TargetWaits keeps HomeVPNTarget from refusing what comes too early.
	TargetWaits bool
	// FilterInput is the box's own exposure.
	FilterInput *FilterInput
	// KillSwitch stops anything leaving the secondary uplink in the clear.
	KillSwitch *KillSwitch
}

// IsZero reports whether this renders an empty table
func (r Ruleset) IsZero() bool {
	return !r.Connmark && !r.Counters && len(r.IngressPins) == 0 && len(r.Sets) == 0 &&
		r.LANClassify == nil && !r.WifiRoutes.on() && !r.Guest.on() && r.HomeDNS == nil && len(r.Masquerade) == 0 && len(r.PortForwards) == 0 &&
		r.FilterForward == nil && r.PanelGuard == nil && !r.TargetWaits && r.FilterInput == nil && r.KillSwitch == nil
}

// Render returns a complete `nft -f -` script that atomically replaces the owned
// table, chains in the order a forwarded packet meets them.
func (r Ruleset) Render() string {
	var b strings.Builder

	fmt.Fprintf(&b, "table %s %s\n", TableFamily, TableName)
	fmt.Fprintf(&b, "delete table %s %s\n", TableFamily, TableName)
	fmt.Fprintf(&b, "table %s %s {\n", TableFamily, TableName)

	sections := []string{
		r.renderSets(),
		r.renderCountersDecl(),
		r.renderManglePre(),
		r.renderNatPre(),
		r.renderGuest(),
		r.renderPanelGuard(),
		r.renderFilterInput(),
		r.renderFilterForward(),
		r.renderHomeLineOut(),
		r.renderMangleOut(),
		r.renderTargetWaits(),
		r.renderKillSwitch(),
		r.renderManglePostSection(),
		r.renderNatPost(),
	}
	first := true
	for _, s := range sections {
		if s == "" {
			continue
		}
		if !first {
			b.WriteString("\n")
		}
		b.WriteString(s)
		first = false
	}

	b.WriteString("}\n")
	b.WriteString(r.renderBridge())
	return b.String()
}

// Pins stamp the ct mark, so they imply the save/restore pair
func (r Ruleset) connmark() bool { return r.Connmark || len(r.IngressPins) > 0 }

func (r Ruleset) renderSets() string {
	sets := r.Sets
	// Carries its own set: a chain referencing a missing one aborts the whole
	// transaction.
	if k := r.KillSwitch; k != nil && len(k.BootstrapIPs) > 0 {
		sets = append(append([]Set(nil), sets...), Set{
			Name:     SetDoHBootstrap,
			Family:   "ipv4_addr",
			Elements: k.BootstrapIPs,
		})
	}
	if k := r.KillSwitch; k != nil && len(k.APIIPs) > 0 {
		sets = append(append([]Set(nil), sets...), Set{
			Name:     SetNasNetAPI,
			Family:   "ipv4_addr",
			Elements: k.APIIPs,
		})
	}
	if k := r.KillSwitch; k != nil && k.ProbeMark != 0 {
		for _, leg := range k.Legs {
			if leg.ProbeSet == "" || len(leg.ProbeIPs) == 0 {
				continue
			}
			sets = append(append([]Set(nil), sets...), Set{
				Name:     leg.ProbeSet,
				Family:   "ipv4_addr",
				Elements: leg.ProbeIPs,
			})
		}
	}
	if len(sets) == 0 {
		return ""
	}
	var b strings.Builder
	for _, s := range sets {
		// Declared even when empty, so a rule referencing it cannot abort the
		// whole transaction.
		fmt.Fprintf(&b, "\tset %s {\n", s.Name)
		fmt.Fprintf(&b, "\t\ttype %s\n", s.Family)
		if s.Interval {
			b.WriteString("\t\tflags interval\n")
			// One overlapping prefix upstream would abort the whole load.
			b.WriteString("\t\tauto-merge\n")
		}
		if s.Timeout != "" {
			b.WriteString("\t\tflags timeout\n")
			fmt.Fprintf(&b, "\t\ttimeout %s\n", s.Timeout)
		}
		if len(s.Elements) > 0 {
			fmt.Fprintf(&b, "\t\telements = { %s }\n", strings.Join(s.Elements, ", "))
		}
		b.WriteString("\t}\n")
	}
	return b.String()
}

func (r Ruleset) renderCountersDecl() string {
	if !r.Counters {
		return ""
	}
	var b strings.Builder
	for _, n := range []string{CounterDomestic, CounterForeign, CounterKillSwitch} {
		fmt.Fprintf(&b, "\tcounter %s {\n\t}\n", n)
	}
	return b.String()
}

// priority -150: after conntrack, before dstnat, so iifname is still the real one
func (r Ruleset) renderManglePre() string {
	if !r.connmark() && r.LANClassify == nil && !r.WifiRoutes.on() {
		return ""
	}
	all := netmark.Hex(netmark.MaskAll)
	keep := netmark.Hex(^netmark.MaskPin) // clear the pin field, keep the rest

	var b strings.Builder
	b.WriteString("\tchain mangle_pre {\n")
	b.WriteString("\t\ttype filter hook prerouting priority mangle; policy accept;\n")

	if w := r.WifiRoutes; w.on() {
		b.WriteString(w.renderMangle(r.homeIfs(w.BridgeName)))
	}
	for _, p := range r.IngressPins {
		fmt.Fprintf(&b, "\t\tiifname %q ct state new ct mark set ct mark and %s or %s\n",
			p.IfName, keep, netmark.Hex(netmark.PinMark(p.Index)))
		// Of a connection older than the rules the kernel may see our side first,
		// and then nothing that comes in counts as new.
		fmt.Fprintf(&b, "\t\tiifname %q meta l4proto tcp ct mark and %s == 0x0 ct mark set ct mark and %s or %s\n",
			p.IfName, netmark.Hex(netmark.MaskGroup|netmark.MaskPin), keep, netmark.Hex(netmark.PinMark(p.Index)))
	}
	if r.connmark() {
		fmt.Fprintf(&b, "\t\tct mark != 0x0 meta mark set ct mark and %s\n", all)
	}
	b.WriteString(r.renderLANClassify())

	b.WriteString("\t}\n")
	return b.String()
}

// renderMangleOut gives our answers the mark of the line they were asked on. A
// socket opened before the rules has none, and its answers went into the VPN.
func (r Ruleset) renderMangleOut() string {
	if len(r.IngressPins) == 0 {
		return ""
	}
	all := netmark.Hex(netmark.MaskAll)
	var b strings.Builder
	b.WriteString("\tchain mangle_out {\n")
	b.WriteString("\t\ttype route hook output priority mangle; policy accept;\n")
	fmt.Fprintf(&b, "\t\tmeta mark and %s == 0x0 ct mark and %s != 0x0 meta mark set ct mark and %s\n",
		all, netmark.Hex(netmark.MaskPin), all)
	b.WriteString("\t}\n")
	return b.String()
}

// renderLANClassify runs after the restore rule, so it wins over whatever
// conntrack carried.
func (r Ruleset) renderLANClassify() string {
	c := r.LANClassify
	if c == nil {
		return ""
	}
	keep := netmark.Hex(^netmark.MaskGroup)
	domestic := netmark.Hex(netmark.GroupMark(netmark.GroupDomestic))
	foreign := netmark.Hex(netmark.GroupMark(netmark.GroupForeign))

	var b strings.Builder
	b.WriteString("\n\t\t# LAN classification — kernel-only, so it survives an xray\n")
	b.WriteString("\t\t# restart. Only the address decides, never the name: a .ir site on a\n")
	b.WriteString("\t\t# foreign network would take everything else there along.\n")
	for _, m := range []struct{ set, match string }{
		{c.DomesticV4Set, "ip daddr"},
		{c.DomesticV6Set, "ip6 daddr"},
	} {
		if m.set == "" {
			continue
		}
		fmt.Fprintf(&b, "\t\tiifname %s %s @%s meta mark set mark and %s or %s\n",
			r.homeIfs(c.BridgeName), m.match, m.set, keep, domestic)
	}
	dish := ""
	if c.DishSubnet != "" {
		dish = " ip daddr != " + c.DishSubnet
	}
	if len(c.VPNNets) > 0 {
		dish += " ip daddr != { " + strings.Join(c.VPNNets, ", ") + " }"
	}
	fmt.Fprintf(&b, "\t\tiifname %s ip daddr { %s }%s meta mark set mark and %s or %s\n",
		r.homeIfs(c.BridgeName), homeLineRanges, dish, keep, domestic)
	// Foreign-by-default is the fail-safe direction: an unmatched destination
	// must not leave via the domestic ISP.
	fmt.Fprintf(&b, "\t\tiifname %s meta mark and %s == 0x0 meta mark set mark and %s or %s\n",
		r.homeIfs(c.BridgeName), netmark.Hex(netmark.MaskGroup), keep, foreign)
	if r.HomeDNS != nil {
		b.WriteString("\t\t# Encrypted DNS can't be answered here, so it goes through the VPN,\n")
		b.WriteString("\t\t# to a domestic server too: nobody knows what is asked inside.\n")
		fmt.Fprintf(&b, "\t\tiifname %s meta l4proto { tcp, udp } th dport 853 meta mark set mark and %s or %s\n",
			r.homeIfs(r.HomeDNS.BridgeName), keep, foreign)
	}
	return b.String()
}

// A line break in a comment would end it, and nft would refuse the whole file.
func oneLine(s string) string { return strings.Join(strings.Fields(s), " ") }

func (r Ruleset) renderNatPre() string {
	dns := r.renderNames()
	if len(r.PortForwards) == 0 && dns == "" && r.HomeDNS == nil {
		return ""
	}
	var b strings.Builder
	b.WriteString("\tchain nat_pre {\n")
	b.WriteString("\t\ttype nat hook prerouting priority dstnat; policy accept;\n")
	b.WriteString(dns)
	if r.HomeDNS != nil {
		b.WriteString("\n\t\t# A device with a DNS server of its own is answered here all the same.\n")
		fmt.Fprintf(&b, "\t\tiifname %q fib daddr type != local meta l4proto { tcp, udp } th dport 53 redirect\n",
			r.HomeDNS.BridgeName)
	}
	if len(r.PortForwards) == 0 {
		b.WriteString("\t}\n")
		return b.String()
	}
	b.WriteString("\n\t\t# `fib daddr type local` means \"addressed to this box\", which is\n")
	b.WriteString("\t\t# exactly what a port forward is, and it survives a DHCP renewal.\n")
	b.WriteString("\t\t# Paired with iifname it also refuses to fire on transit traffic.\n")
	for _, pf := range r.PortForwards {
		if pf.Comment != "" {
			fmt.Fprintf(&b, "\t\t# %s\n", oneLine(pf.Comment))
		}
		fmt.Fprintf(&b, "\t\tfib daddr type local iifname %q %s dport %d dnat ip to %s:%d\n",
			pf.IfName, pf.Proto, pf.DPort, pf.ToAddr, pf.ToPort)
	}
	b.WriteString("\t}\n")
	return b.String()
}

func (r Ruleset) renderFilterForward() string {
	f := r.FilterForward
	if f == nil {
		return ""
	}
	var b strings.Builder
	b.WriteString("\tchain filter_fwd {\n")
	b.WriteString("\t\ttype filter hook forward priority filter; policy drop;\n")
	b.WriteString("\n\t\t# LAN isolation. Closes the hole where any host on the domestic\n")
	b.WriteString("\t\t# segment can add a route and reach the LAN directly — DNAT is not\n")
	b.WriteString("\t\t# the only way in.\n")
	b.WriteString(r.renderHomeLine())
	b.WriteString("\t\tct state established,related accept\n")
	if len(f.UplinkNames) > 0 { // nft refuses an empty set
		fmt.Fprintf(&b, "\t\tiifname %s oifname { %s } accept\n", r.homeIfs(f.BridgeName), quoteList(f.UplinkNames))
	}
	b.WriteString("\t\tct status dnat accept\n")
	b.WriteString("\t}\n")
	return b.String()
}

// Nothing to close renders no chain: nft refuses an empty set.
func (r Ruleset) panelGuard() bool {
	g := r.PanelGuard
	return g != nil && len(g.Ports) > 0 && len(g.IfNames) > 0
}

func (r Ruleset) renderPanelGuard() string {
	if !r.panelGuard() {
		return ""
	}
	ports := make([]string, 0, len(r.PanelGuard.Ports))
	for _, p := range r.PanelGuard.Ports {
		ports = append(ports, strconv.Itoa(p))
	}
	var b strings.Builder
	b.WriteString("\tchain panel_guard {\n")
	b.WriteString("\t\ttype filter hook input priority filter - 10; policy accept;\n")
	b.WriteString("\n\t\t# Only a first packet, so a page that is already open doesn't hang.\n")
	fmt.Fprintf(&b, "\t\tiifname { %s } tcp dport { %s } tcp flags & (fin | syn | rst | ack) == syn drop\n",
		quoteList(r.PanelGuard.IfNames), strings.Join(ports, ", "))
	b.WriteString("\t\t# People on the VPN server come out of this router itself, and Xray marks all it sends for them.\n")
	fmt.Fprintf(&b, "\t\tiifname \"lo\" meta mark and %s != 0x0 tcp dport { %s } tcp flags & (fin | syn | rst | ack) == syn drop\n",
		netmark.Hex(netmark.MaskGroup), strings.Join(ports, ", "))
	b.WriteString("\t}\n")
	return b.String()
}

func (r Ruleset) renderTargetWaits() string {
	if !r.TargetWaits {
		return ""
	}
	var b strings.Builder
	b.WriteString("\tchain target_out {\n")
	b.WriteString("\t\ttype filter hook output priority filter; policy accept;\n")
	b.WriteString("\n\t\t# Xray opens its ports in any order. Without a refusal the kernel asks again.\n")
	fmt.Fprintf(&b, "\t\toifname \"lo\" ip saddr %s tcp flags & (rst | ack) == (rst | ack) tcp sequence 0 drop\n", HomeVPNTarget)
	b.WriteString("\t}\n")
	return b.String()
}

func (r Ruleset) renderFilterInput() string {
	f := r.FilterInput
	if f == nil {
		return ""
	}
	var b strings.Builder
	b.WriteString("\tchain filter_in {\n")
	b.WriteString("\t\ttype filter hook input priority filter; policy drop;\n")
	b.WriteString("\n\t\tct state established,related accept\n")
	local := f.LocalIfNames
	if r.Guest.on() {
		local = append(append([]string(nil), local...), r.Guest.BridgeName) // guest_in let in what may come
	}
	if len(local) > 0 {
		fmt.Fprintf(&b, "\t\tiifname { %s } accept\n", quoteList(local))
	}
	b.WriteString("\t\ticmp type { echo-request, destination-unreachable, time-exceeded } \\\n")
	b.WriteString("\t\t\tlimit rate 10/second accept\n")
	b.WriteString("\n\t\t# Every accept below is RENDERED from the same rows that generate\n")
	b.WriteString("\t\t# the xray config and the port forwards. A hand-maintained port list\n")
	b.WriteString("\t\t# would silently kill somebody's VPN.\n")
	if len(f.PortMapReplyIfNames) > 0 && f.PortMapReplyPort > 0 {
		b.WriteString("\n\t\t# The upstream router's answers to our own port-mapping requests.\n")
		b.WriteString("\t\t# Only this one port, and only while the mapper is asking: some\n")
		b.WriteString("\t\t# routers reply from a port conntrack cannot match to the search.\n")
		fmt.Fprintf(&b, "\t\tiifname { %s } udp dport %d accept\n",
			quoteList(f.PortMapReplyIfNames), f.PortMapReplyPort)
	}
	for _, a := range f.Accepts {
		if a.Comment != "" {
			fmt.Fprintf(&b, "\t\t# %s\n", oneLine(a.Comment))
		}
		if len(a.IfNames) == 1 {
			fmt.Fprintf(&b, "\t\tiifname %q %s dport %d accept\n", a.IfNames[0], a.Proto, a.Port)
			continue
		}
		fmt.Fprintf(&b, "\t\tiifname { %s } %s dport %d accept\n",
			quoteList(a.IfNames), a.Proto, a.Port)
	}
	b.WriteString("\t}\n")
	return b.String()
}

// renderKillSwitch writes the two chains. Both are policy accept with an
// explicit drop last — a drop policy would take the box off the network if a
// rule ever failed to render.
func (r Ruleset) renderKillSwitch() string {
	k := r.KillSwitch
	if k == nil || (len(k.Legs) == 0 && len(k.ForeignGuard) == 0) {
		return ""
	}
	if len(k.Legs) == 0 {
		return r.renderForeignGuard()
	}
	names := make([]string, 0, len(k.Legs))
	for _, leg := range k.Legs {
		names = append(names, leg.IfName)
	}

	var b strings.Builder
	b.WriteString("\tchain killswitch_out {\n")
	b.WriteString("\t\ttype filter hook output priority filter + 10; policy accept;\n")
	b.WriteString("\n\t\t# Nothing this box originates may leave a secondary uplink in the\n")
	b.WriteString("\t\t# clear. Everything accepted below is either a tunnel's own crypto\n")
	b.WriteString("\t\t# or link-scoped, so none of it can carry payload to the internet.\n")
	fmt.Fprintf(&b, "\t\toifname != { %s } accept\n", quoteList(names))
	b.WriteString("\n\t\t# Replies to flows that arrived here — an inbound VPN user over the\n")
	b.WriteString("\t\t# dish. An outbound flow's first packet never leaves, so it can\n")
	b.WriteString("\t\t# never become established through this.\n")
	b.WriteString("\t\tct state established,related accept\n")
	b.WriteString(k.exemptions())
	b.WriteString(r.renderDrop())
	b.WriteString("\t}\n")

	b.WriteString("\n\tchain killswitch_fwd {\n")
	b.WriteString("\t\ttype filter hook forward priority filter + 10; policy accept;\n")
	b.WriteString("\n\t\t# The same rule for traffic passing through: a LAN host must not\n")
	b.WriteString("\t\t# reach the internet over a raw uplink either.\n")
	fmt.Fprintf(&b, "\t\toifname != { %s } accept\n", quoteList(names))
	b.WriteString("\t\tct state established,related accept\n")
	if k.DishSubnet != "" {
		fmt.Fprintf(&b, "\t\tip daddr %s accept\n", k.DishSubnet)
	}
	b.WriteString(r.renderDrop())
	b.WriteString("\t}\n")
	return b.String()
}

// renderForeignGuard is the kill switch of a home whose VPN rides the domestic
// line. A pinned packet is the tunnel itself, a request for the VPN or a reply.
func (r Ruleset) renderForeignGuard() string {
	names := quoteList(r.KillSwitch.ForeignGuard)
	pin := fmt.Sprintf("meta mark and %s == 0x0", netmark.Hex(netmark.MaskPin))
	var b strings.Builder
	for i, c := range []struct{ name, hook string }{{"killswitch_out", "output"}, {"killswitch_fwd", "forward"}} {
		if i > 0 {
			b.WriteString("\n")
		}
		fmt.Fprintf(&b, "\tchain %s {\n", c.name)
		fmt.Fprintf(&b, "\t\ttype filter hook %s priority filter + 10; policy accept;\n", c.hook)
		b.WriteString("\n\t\t# Foreign traffic goes through the VPN or nowhere, open flows too.\n")
		fmt.Fprintf(&b, "\t\toifname { %s } meta mark and %s == %s %s", names,
			netmark.Hex(netmark.MaskGroup), netmark.Hex(netmark.GroupMark(netmark.GroupForeign)), pin)
		b.WriteString(" " + strings.TrimSpace(r.renderDrop()) + "\n")
		fmt.Fprintf(&b, "\t\toifname { %s } meta mark and %s == %s %s", names,
			netmark.Hex(netmark.GroupMark(0xF0)), netmark.Hex(netmark.GroupMark(0x10)), pin)
		b.WriteString(" " + strings.TrimSpace(r.renderDrop()) + "\n")
		b.WriteString("\t}\n")
	}
	return b.String()
}

// renderDrop counts kills when counters are on; the drop itself never changes.
func (r Ruleset) renderDrop() string {
	if r.Counters {
		return fmt.Sprintf("\t\tcounter name %s drop\n", CounterKillSwitch)
	}
	return "\t\tdrop\n"
}

// exemptions is the entire allowlist, in the order a packet meets it.
func (k *KillSwitch) exemptions() string {
	var b strings.Builder
	if k.MarkMask != 0 {
		mask := netmark.Hex(k.MarkMask)
		b.WriteString("\n\t\t# Each leg's own transport, and only its own. This is the point.\n")
		for _, leg := range k.Legs {
			pin := netmark.Hex(leg.PinValue)
			fmt.Fprintf(&b, "\t\toifname %q meta mark and %s == %s meta l4proto udp accept\n",
				leg.IfName, mask, pin)
		}
		if len(k.BootstrapIPs) > 0 {
			b.WriteString("\n\t\t# Resolving the endpoint hostname needs a resolver, and the only\n")
			b.WriteString("\t\t# one reachable before the tunnel is up is out here. Fixed\n")
			b.WriteString("\t\t# addresses over DoH: an editable list would be an editable hole.\n")
			for _, leg := range k.Legs {
				fmt.Fprintf(&b, "\t\toifname %q meta mark and %s == %s tcp dport 443 ip daddr @%s accept\n",
					leg.IfName, mask, netmark.Hex(leg.PinValue), SetDoHBootstrap)
			}
		}
		if len(k.APIIPs) > 0 {
			b.WriteString("\n\t\t# Asking NasNet for a VPN when there is none to ask through.\n")
			for _, leg := range k.Legs {
				fmt.Fprintf(&b, "\t\toifname %q meta mark and %s == %s tcp dport 443 ip daddr @%s accept\n",
					leg.IfName, mask, netmark.Hex(leg.PinValue), SetNasNetAPI)
			}
		}
	}
	if k.ProbeMark != 0 {
		wrote := false
		for _, leg := range k.Legs {
			if leg.ProbeSet == "" || len(leg.ProbeIPs) == 0 {
				continue
			}
			if !wrote {
				b.WriteString("\n\t\t# The health probe measuring this uplink, and only the\n")
				b.WriteString("\t\t# destinations this line is checked against.\n")
				wrote = true
			}
			fmt.Fprintf(&b, "\t\toifname %q meta mark and %s == %s ip daddr @%s accept\n",
				leg.IfName, netmark.Hex(netmark.MaskPin), netmark.Hex(k.ProbeMark), leg.ProbeSet)
		}
	}

	if k.PortmapMark != 0 {
		b.WriteString("\n\t\t# Asking the upstream router to forward ports here.\n")
		fmt.Fprintf(&b, "\t\tmeta mark and %s == %s udp dport { 1900, 5351 } accept\n",
			netmark.Hex(netmark.MaskPin), netmark.Hex(k.PortmapMark))
	}

	b.WriteString("\n\t\t# Link-scoped only: a lease, each gateway the health probe pings,\n")
	b.WriteString("\t\t# and the dish's own management address.\n")
	b.WriteString("\t\tudp sport 68 udp dport 67 accept\n")
	for _, leg := range k.Legs {
		if leg.GatewayIP != "" {
			fmt.Fprintf(&b, "\t\toifname %q ip daddr %s accept\n", leg.IfName, leg.GatewayIP)
		}
	}
	if k.DishSubnet != "" {
		fmt.Fprintf(&b, "\t\tip daddr %s accept\n", k.DishSubnet)
	}
	return b.String()
}

// renderManglePostSection wraps the postrouting mangle chain so Render can treat
// every section uniformly.
func (r Ruleset) renderManglePostSection() string {
	if !r.connmark() && !r.Counters {
		return ""
	}
	return r.renderManglePost()
}

// renderManglePost writes the working skb mark back to conntrack, and counts
// what left under each group mark.
func (r Ruleset) renderManglePost() string {
	all := netmark.Hex(netmark.MaskAll)
	var b strings.Builder
	b.WriteString("\tchain mangle_post {\n")
	b.WriteString("\t\ttype filter hook postrouting priority mangle; policy accept;\n")
	if r.connmark() {
		fmt.Fprintf(&b, "\t\tmeta mark and %s != 0x0 ct mark set meta mark and %s\n", all, all)
	}
	if r.Counters {
		group := netmark.Hex(netmark.MaskGroup)
		fmt.Fprintf(&b, "\t\tmeta mark and %s == %s counter name %s\n",
			group, netmark.Hex(netmark.GroupMark(netmark.GroupDomestic)), CounterDomestic)
		if w := r.WifiRoutes; w != nil && len(w.DomesticPorts) > 0 {
			fmt.Fprintf(&b, "\t\tmeta mark and %s == %s counter name %s\n",
				group, netmark.Hex(netmark.GroupMark(netmark.GroupHomeLine)), CounterDomestic)
		}
		fmt.Fprintf(&b, "\t\tmeta mark and %s == %s counter name %s\n",
			group, netmark.Hex(netmark.GroupMark(netmark.GroupForeign)), CounterForeign)
	}
	b.WriteString("\t}\n")
	return b.String()
}

func (r Ruleset) renderNatPost() string {
	if len(r.Masquerade) == 0 {
		return ""
	}
	var b strings.Builder
	b.WriteString("\tchain nat_post {\n")
	b.WriteString("\t\ttype nat hook postrouting priority srcnat; policy accept;\n")
	fmt.Fprintf(&b, "\t\toifname { %s } masquerade\n", quoteList(r.Masquerade))
	b.WriteString("\t}\n")
	return b.String()
}

// ChainNames lists the chains Render will emit, for intended-vs-actual checks.
func (r Ruleset) ChainNames() []string {
	var out []string
	if r.connmark() || r.LANClassify != nil || r.WifiRoutes.on() {
		out = append(out, "mangle_pre")
	}
	if len(r.PortForwards) > 0 || r.renderNames() != "" || r.HomeDNS != nil {
		out = append(out, "nat_pre")
	}
	if r.Guest.on() {
		out = append(out, "guest_pre", "guest_in", "guest_fwd", "guest_out")
	}
	if r.panelGuard() {
		out = append(out, "panel_guard")
	}
	if r.FilterInput != nil {
		out = append(out, "filter_in")
	}
	if r.FilterForward != nil {
		out = append(out, "filter_fwd")
	}
	if r.renderHomeLineOut() != "" {
		out = append(out, "homeline_out")
	}
	if len(r.IngressPins) > 0 {
		out = append(out, "mangle_out")
	}
	if r.TargetWaits {
		out = append(out, "target_out")
	}
	if k := r.KillSwitch; k != nil && (len(k.Legs) > 0 || len(k.ForeignGuard) > 0) {
		out = append(out, "killswitch_out", "killswitch_fwd")
	}
	if r.connmark() || r.Counters {
		out = append(out, "mangle_post")
	}
	if len(r.Masquerade) > 0 {
		out = append(out, "nat_post")
	}
	return out
}

// SetNames mirrors renderSets, bootstrap set included.
func (r Ruleset) SetNames() []string {
	var out []string
	for _, s := range r.Sets {
		out = append(out, s.Name)
	}
	if k := r.KillSwitch; k != nil && len(k.BootstrapIPs) > 0 {
		out = append(out, SetDoHBootstrap)
	}
	if k := r.KillSwitch; k != nil && len(k.APIIPs) > 0 {
		out = append(out, SetNasNetAPI)
	}
	if k := r.KillSwitch; k != nil && k.ProbeMark != 0 {
		for _, leg := range k.Legs {
			if leg.ProbeSet != "" && len(leg.ProbeIPs) > 0 {
				out = append(out, leg.ProbeSet)
			}
		}
	}
	return out
}

func (r Ruleset) CounterNames() []string {
	if !r.Counters {
		return nil
	}
	return []string{CounterDomestic, CounterForeign, CounterKillSwitch}
}

// quoteList renders a set of interface names as nftables expects them.
func quoteList(names []string) string {
	out := make([]string, 0, len(names))
	for _, n := range names {
		out = append(out, fmt.Sprintf("%q", n))
	}
	return strings.Join(out, ", ")
}
