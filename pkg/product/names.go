package product

import (
	"fmt"
	"strings"

	nodeDomain "github.com/nasnet-community/nasnet-panel-linux/internal/node/domain"
)

// NoLabel is what a subscription without a name of its own is called.
const NoLabel = "Manual"

// LinkName is what stands for {node} in the name of a link nobody named: whose
// or which server it is, and the type of connection. "" means somebody did.
func LinkName(d InboundDetail, person string) string {
	if d.IsInfoOnly || (d.RemarkIsTemplate && d.Remark != DefaultRemarkTemplate) {
		return ""
	}
	where := d.NodeName
	if where == "" || where == nodeDomain.LocalNodeName {
		// The built-in server's name says nothing on a phone.
		if where = person; where == "" || where == NoLabel {
			where = "NasNet"
		}
	}
	return where + " · " + ConnectionType(d.Protocol, d.Network, d.Security)
}

// ServerName is a connection in the lists of one person: its server and what
// the owner calls it.
func ServerName(in *nodeDomain.Inbound, node *nodeDomain.Node) string {
	what := in.Remark
	if what == "" {
		what = ConnectionType(in.Protocol, in.Network, in.Security)
	}
	return node.Name + " - " + what
}

// ConnectionType is a short name such as "VLESS XHTTP REALITY".
func ConnectionType(protocol, network, security string) string {
	name, ok := map[string]string{
		"vless": "VLESS", "vmess": "VMess", "trojan": "Trojan", "shadowsocks": "Shadowsocks",
		"hysteria": "Hysteria", "hysteria2": "Hysteria2", "wireguard": "WireGuard",
	}[strings.ToLower(protocol)]
	if !ok {
		name = strings.ToUpper(protocol)
	}
	switch strings.ToLower(protocol) {
	case "hysteria", "hysteria2", "wireguard", "shadowsocks":
		return name
	}
	switch n := strings.ToLower(network); n {
	case "", "tcp", "raw":
	case "ws", "websocket":
		name += " WS"
	case "xhttp", "splithttp":
		name += " XHTTP"
	case "httpupgrade":
		name += " HTTPUpgrade"
	case "grpc":
		name += " gRPC"
	case "kcp", "mkcp":
		name += " mKCP"
	default:
		name += " " + strings.ToUpper(n)
	}
	switch strings.ToLower(security) {
	case "tls":
		name += " TLS"
	case "reality":
		name += " REALITY"
	}
	return name
}

// TellApart adds to names that are the same what differs: the port, else the
// address, else a number. An empty name stays empty.
func TellApart(details []InboundDetail, names []string) []string {
	out := append([]string(nil), names...)
	same := map[string][]int{}
	for i, n := range out {
		if n != "" {
			same[n] = append(same[n], i)
		}
	}
	for _, group := range same {
		if len(group) == 1 {
			continue
		}
		ports, hosts := map[int]bool{}, map[string]bool{}
		for _, i := range group {
			ports[details[i].PublicPort], hosts[details[i].NodeIP] = true, true
		}
		for _, i := range group {
			switch d := details[i]; {
			case len(ports) == len(group):
				out[i] += fmt.Sprintf(" %d", d.PublicPort)
			case len(hosts) == len(group):
				out[i] += " " + d.NodeIP
			case len(ports) > 1 || len(hosts) > 1:
				out[i] += fmt.Sprintf(" %s:%d", d.NodeIP, d.PublicPort)
			}
		}
	}
	used := map[string]bool{}
	for i, n := range out {
		for k := 2; out[i] != "" && used[out[i]]; k++ {
			out[i] = fmt.Sprintf("%s %d", n, k)
		}
		used[out[i]] = true
	}
	return out
}
