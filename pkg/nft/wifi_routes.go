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
	// DomesticLines are all DomesticPorts may leave by. Their routing tables lead
	// into the VPN while no home line works.
	DomesticLines []string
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
	}{{w.VPNPorts, netmark.GroupForeign}, {w.DomesticPorts, netmark.GroupHomeLine}} {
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

// renderHomeLine drops what is held to the home lines and would leave another way,
// open connections too. The bridges are for the answers.
func (r Ruleset) renderHomeLine() string {
	w := r.WifiRoutes
	if !w.on() || len(w.DomesticPorts) == 0 {
		return ""
	}
	ways := []string{"lo", w.BridgeName}
	if r.Guest.on() {
		ways = append(ways, r.Guest.BridgeName)
	}
	return fmt.Sprintf("\t\tmeta mark and %s == %s oifname != { %s } drop\n", netmark.Hex(netmark.MaskGroup),
		netmark.Hex(netmark.GroupMark(netmark.GroupHomeLine)), quoteList(append(ways, w.DomesticLines...)))
}

// renderHomeLineOut is the same for what the router sends, such as the names it asks for them.
func (r Ruleset) renderHomeLineOut() string {
	rule := r.renderHomeLine()
	if rule == "" {
		return ""
	}
	return "\tchain homeline_out {\n\t\ttype filter hook output priority filter; policy accept;\n" + rule + "\t}\n"
}

// NamesView is a resolver on a port of its own. The home's one tells the names of
// its devices, and it sorts names over both ways out.
type NamesView struct {
	BridgeName string
	// Group is the way out its devices are held to. Zero takes the rest of the bridge.
	Group uint32
	Port  int
}

// renderNames sends every question to the resolver of the device's network, also one
// for a server somebody typed in. With nobody on that port there is no answer at all.
// Only renderMangle has put a group on a new connection by now.
func (r Ruleset) renderNames() string {
	var b strings.Builder
	for _, rest := range []bool{false, true} {
		for _, v := range r.Names {
			if (v.Group == 0) != rest {
				continue
			}
			held := ""
			if !rest {
				held = fmt.Sprintf(" ct mark and %s == %s", netmark.Hex(netmark.MaskGroup), netmark.Hex(netmark.GroupMark(v.Group)))
			}
			fmt.Fprintf(&b, "\t\tiifname %q%s meta l4proto { tcp, udp } th dport 53 redirect to :%d\n", v.BridgeName, held, v.Port)
		}
	}
	return b.String()
}
