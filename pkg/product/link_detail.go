package product

import (
	"encoding/json"
	"strings"

	nodeDomain "github.com/nasnet-community/nasnet-panel-linux/internal/node/domain"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/publicaddr"
)

// NodeAddress is where links for node point. The built-in node is stored as
// 127.0.0.1, which no phone can dial, so publicaddr finds a better one.
func NodeAddress(node *nodeDomain.Node) string {
	if node == nil {
		return ""
	}
	if node.IsLocal() || publicaddr.IsLoopback(node.IP) {
		return publicaddr.For(node.IP)
	}
	return node.IP
}

// LinkAddress is where links for in point: its own address, else its node's.
func LinkAddress(in *nodeDomain.Inbound, node *nodeDomain.Node) string {
	if in.Address != "" && !(node.IsLocal() && publicaddr.IsLoopback(in.Address)) {
		return in.Address
	}
	return NodeAddress(node)
}

// LinkDetail maps an inbound on node to the settings its client links carry.
// Every link starts here; reverse tunnels derive the bridge's outbound from it,
// so the bridge dials exactly like a customer.
func LinkDetail(in *nodeDomain.Inbound, node *nodeDomain.Node) InboundDetail {
	detail := InboundDetail{
		NodeID:      node.ID,
		Tag:         in.Tag,
		Protocol:    in.Protocol,
		LinkFormat:  in.LinkFormat,
		NodeIP:      LinkAddress(in, node),
		ProvisionIP: node.IP, // Always the real node IP for provisioning
		APIPort:     node.APIPort,
		PublicPort:  in.Port,
		Remark:      ServerName(in, node),
		NodeName:    node.Name,
		CountryCode: node.CountryCode,
		Network:     in.Network,
		Security:    in.Security,
		PortRange:   in.PortRange,
		AgentPort:   node.AgentPort,
	}

	if tlsSettings := in.GetTLSSettingsOrDefault(); tlsSettings != nil {
		detail.TLSSni = tlsSettings.ServerName
		detail.TLSALPN = tlsSettings.ALPN
		detail.TLSFingerprint = tlsSettings.Fingerprint
	}

	if realitySettings := in.GetRealitySettingsOrDefault(); realitySettings != nil {
		detail.RealityPublicKey = realitySettings.PublicKey
		detail.RealityShortID = realitySettings.ShortID
		if len(realitySettings.ServerNames) > 0 {
			detail.RealitySNI = realitySettings.ServerNames[0]
		}
		detail.RealityFingerprint = realitySettings.Fingerprint
		detail.RealitySpiderX = realitySettings.SpiderX
	}

	if transportSettings := in.GetTransportSettingsOrDefault(); transportSettings != nil {
		detail.TransportPath = transportSettings.Path
		detail.TransportHost = transportSettings.Host
		detail.TransportServiceName = transportSettings.ServiceName
		detail.TransportHeaderType = transportSettings.HeaderType
		detail.TransportMode = transportSettings.Mode
	}

	// VLESS settings (for MLKEM encryption)
	if strings.ToLower(in.Protocol) == "vless" {
		if vlessSettings := in.GetVLESSSettingsOrDefault(); vlessSettings != nil {
			detail.VLESSFlow = in.UserFlow()
			detail.VLESSEncryption = vlessSettings.Encryption
			detail.VLESSDecryption = vlessSettings.Decryption
		}
	}

	// VMess settings (for AlterId / scy in URI)
	if strings.ToLower(in.Protocol) == "vmess" {
		if vmessSettings := in.GetVMessSettingsOrDefault(); vmessSettings != nil {
			if vmessSettings.AlterId > 0 {
				detail.VMessAlterId = uint32(vmessSettings.AlterId)
			}
			detail.VMessSecurity = vmessSettings.Security
		}
	}

	if strings.EqualFold(in.Protocol, "shadowsocks") {
		ss := in.GetShadowsocksSettingsOrDefault()
		detail.SSMethod = ss.Method
		detail.SSPassword = ss.Password
	}

	if strings.EqualFold(in.Protocol, "hysteria2") {
		detail.HysteriaObfsPassword = salamanderPassword(in.FinalMask)
	}

	return detail
}

// salamanderPassword reads the salamander obfs password from the
// finalmask UDP masks (array, or a lone object for legacy rows). "" if unset.
func salamanderPassword(fm *nodeDomain.FinalMask) string {
	if fm == nil || len(fm.UDP) == 0 {
		return ""
	}
	type mask struct {
		Type     string          `json:"type"`
		Settings json.RawMessage `json:"settings"`
	}
	var masks []mask
	if err := json.Unmarshal(fm.UDP, &masks); err != nil {
		var one mask
		if json.Unmarshal(fm.UDP, &one) != nil {
			return ""
		}
		masks = []mask{one}
	}
	for _, m := range masks {
		if strings.EqualFold(m.Type, "salamander") && len(m.Settings) > 0 {
			var s struct {
				Password string `json:"password"`
			}
			if json.Unmarshal(m.Settings, &s) == nil && s.Password != "" {
				return s.Password
			}
		}
	}
	return ""
}
