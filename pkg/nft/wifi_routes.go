package nft

import (
	"fmt"
	"strings"

	"github.com/nasnet-community/nasnet-panel-linux/pkg/netmark"
)

// BridgeFamily is where a Wi-Fi network can still be told from the others: above
// the bridge they all arrive on the same interface.
const BridgeFamily = "bridge"

// WifiRoutes gives Wi-Fi networks a way out of their own. A network that isn't
// named here follows LANClassify like the rest of the home.
type WifiRoutes struct {
	BridgeName string
	// VPNPorts may only use the VPN, DomesticPorts only the domestic lines.
	VPNPorts      []string
	DomesticPorts []string
	// Our own resolver sorts by name, so it would ask for some names over the
	// other way out. These two are asked instead.
	VPNDNS      string
	DomesticDNS string
}

func (w *WifiRoutes) on() bool {
	return w != nil && len(w.VPNPorts)+len(w.DomesticPorts) > 0
}

// HasBridgeTable says whether a script brings the bridge table along.
func HasBridgeTable(script string) bool {
	return strings.Contains(script, "table "+BridgeFamily+" "+TableName+" {")
}

// renderBridge is the second table, for what is only known at a bridge's ports.
func (r Ruleset) renderBridge() string {
	body := r.WifiRoutes.renderMarks()
	if guest := r.Guest.renderBridge(); body != "" && guest != "" {
		body += "\n" + guest
	} else {
		body += guest
	}
	if body == "" {
		return ""
	}
	t := BridgeFamily + " " + TableName
	return fmt.Sprintf("table %s\ndelete table %s\ntable %s {\n%s}\n", t, t, t, body)
}

// renderMarks marks at the port, before anything else sees the packet. The mark
// stays on it when the bridge hands it up.
func (w *WifiRoutes) renderMarks() string {
	if !w.on() {
		return ""
	}
	var b strings.Builder
	b.WriteString("\tchain wifi_in {\n")
	b.WriteString("\t\ttype filter hook prerouting priority -300; policy accept;\n")
	for _, p := range []struct {
		names []string
		group uint32
	}{{w.VPNPorts, netmark.GroupForeign}, {w.DomesticPorts, netmark.GroupDomestic}} {
		if len(p.names) > 0 {
			fmt.Fprintf(&b, "\t\tiifname { %s } meta mark set %s\n", quoteList(p.names), netmark.Hex(netmark.GroupMark(p.group)))
		}
	}
	b.WriteString("\t}\n")
	return b.String()
}

// renderMangle keeps the mark from the port, whatever the address is and whatever
// conntrack remembers. Answers to a port forward still go back the way they came.
func (w *WifiRoutes) renderMangle(from string) string {
	if !w.on() {
		return ""
	}
	return fmt.Sprintf("\t\tiifname %s ct direction original meta mark and %s != 0x0 ct mark set meta mark and %s accept\n",
		from, netmark.Hex(netmark.MaskGroup), netmark.Hex(netmark.MaskAll))
}

// renderDNS sends name lookups the network's own way. Only renderMangle has put a
// group on a new connection by now, so the rest of the home isn't touched.
func (w *WifiRoutes) renderDNS(from string) string {
	if !w.on() {
		return ""
	}
	var b strings.Builder
	for _, d := range []struct {
		names  []string
		group  uint32
		server string
	}{{w.VPNPorts, netmark.GroupForeign, w.VPNDNS}, {w.DomesticPorts, netmark.GroupDomestic, w.DomesticDNS}} {
		if len(d.names) == 0 || d.server == "" {
			continue
		}
		fmt.Fprintf(&b, "\t\tfib daddr type local iifname %s ct mark and %s == %s meta l4proto { tcp, udp } th dport 53 dnat ip to %s\n",
			from, netmark.Hex(netmark.MaskGroup), netmark.Hex(netmark.GroupMark(d.group)), d.server)
	}
	return b.String()
}
