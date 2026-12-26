package nft

import (
	"fmt"
	"net/netip"
	"strings"
)

// GuestNet shuts the guest networks in. They have a bridge and addresses of their
// own, get DHCP and DNS from this router, and may leave the way the home does.
type GuestNet struct {
	BridgeName string
	Addr       netip.Prefix // this router's address there
}

func (g *GuestNet) CIDR() string { return g.Addr.String() }

// Other people's homes and offices, and whatever stands in front of this router.
const privateRanges = "10.0.0.0/8, 100.64.0.0/10, 169.254.0.0/16, 172.16.0.0/12, 192.168.0.0/16"

func (g *GuestNet) on() bool { return g != nil && g.BridgeName != "" }

// homeIfs matches the home's bridge, and the guests' where they are treated alike.
func (r Ruleset) homeIfs(bridge string) string {
	if !r.Guest.on() {
		return fmt.Sprintf("%q", bridge)
	}
	return fmt.Sprintf("{ %s }", quoteList([]string{bridge, r.Guest.BridgeName}))
}

// renderGuest writes the chains ahead of the others. An accept here only passes a
// packet on to those, a drop is final.
func (r Ruleset) renderGuest() string {
	g := r.Guest
	if !g.on() {
		return ""
	}
	name := fmt.Sprintf("%q", g.BridgeName)
	var b strings.Builder
	chain := func(chain, hook, priority string, rules ...string) {
		if b.Len() > 0 {
			b.WriteString("\n")
		}
		fmt.Fprintf(&b, "\tchain %s {\n\t\ttype filter hook %s priority %s; policy accept;\n", chain, hook, priority)
		for _, r := range rules {
			b.WriteString("\t\t" + r + "\n")
		}
		b.WriteString("\t}\n")
	}
	// Before conntrack: with a borrowed address a guest could speak for a device at home
	chain("guest_pre", "prerouting", "raw",
		"iifname != "+name+" accept",
		"ip saddr 0.0.0.0 udp sport 68 udp dport 67 accept",
		"ip saddr "+g.Addr.Masked().String()+" accept",
		"drop")
	chain("guest_in", "input", "filter - 5",
		"iifname != "+name+" accept",
		"udp dport 67 accept",
		"ip daddr "+g.Addr.Addr().String()+" meta l4proto { tcp, udp } th dport 53 accept",
		"drop")
	var out, back []string
	if f := r.FilterForward; f != nil && len(f.UplinkNames) > 0 {
		exits := "{ " + quoteList(f.UplinkNames) + " }"
		out = []string{
			"# The resolver a network is sent to can be the modem",
			"iifname " + name + " oifname " + exits + " ct status dnat accept",
			"iifname " + name + " ip daddr { " + privateRanges + " } drop",
			"iifname " + name + " oifname " + exits + " accept",
		}
		back = []string{"oifname " + name + " iifname " + exits + " ct state established,related accept"}
	}
	rules := append(out, "iifname "+name+" drop")
	chain("guest_fwd", "forward", "filter - 5", append(append(rules, back...), "oifname "+name+" drop")...)
	// People on the VPN server come out of this router itself
	chain("guest_out", "output", "filter - 5",
		"oifname != "+name+" accept",
		"udp sport 67 accept",
		"ct state established,related accept",
		"drop")
	return b.String()
}

// renderBridge keeps guests on different cards apart: between two ports of a bridge
// no other hook sees a frame. On one card hostapd does it.
func (g *GuestNet) renderBridge() string {
	if !g.on() {
		return ""
	}
	return fmt.Sprintf("\tchain guest_apart {\n\t\ttype filter hook forward priority filter; policy accept;\n\t\tmeta ibrname %q drop\n\t}\n", g.BridgeName)
}
