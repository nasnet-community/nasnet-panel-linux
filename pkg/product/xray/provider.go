package xray

import (
	"cmp"
	"context"
	"encoding/base64"
	"fmt"
	"maps"
	"net/url"
	"slices"
	"sort"
	"strings"
	"time"

	nodeDomain "github.com/nasnet-community/nasnet-panel-linux/internal/node/domain"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/agent"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/bandwidth"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/logger"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/product"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/xray"
)

// NodeClientFunc resolves a node ID to an agent.NodeClient.
// This callback is injected at startup so the provider can reach both
// direct-mode and reverse-mode nodes without depending on the node usecase directly.
type NodeClientFunc func(ctx context.Context, nodeID uint) (agent.NodeClient, error)

// WGDeviceProvisioner suspends/resumes a subscription's WireGuard peers when its
// (mixed) xray sub is deactivated/reactivated. Implemented by the wireguard usecase.
type WGDeviceProvisioner interface {
	ActivateSubscription(ctx context.Context, subID uint) error
	DeactivateSubscription(ctx context.Context, subID uint) error
}

// Provider implements the product.Provider interface for Xray
type Provider struct {
	grpcClient    *xray.GRPCClient
	getNodeClient NodeClientFunc
	wgProvisioner WGDeviceProvisioner
	shapingPush   func(nodeIDs ...uint)
}

// NewProvider creates a new Xray provider
func NewProvider(grpcClient *xray.GRPCClient) *Provider {
	return &Provider{
		grpcClient: grpcClient,
	}
}

// SetNodeClientFunc injects the callback used to obtain an agent client for a given node.
// Must be called before the provider handles any provisioning requests.
func (p *Provider) SetNodeClientFunc(fn NodeClientFunc) {
	p.getNodeClient = fn
}

// SetWGProvisioner injects WireGuard per-device provisioning (optional, mixed plans).
func (p *Provider) SetWGProvisioner(w WGDeviceProvisioner) { p.wgProvisioner = w }

// SetShapingPushFunc injects the request for a prompt config push (optional).
// A user added through the API carries its tier level, but the tier routing
// that limits it arrives with the next full config.
func (p *Provider) SetShapingPushFunc(fn func(nodeIDs ...uint)) { p.shapingPush = fn }

func (p *Provider) requestShaping(level uint32, nodeID uint) {
	if level > 0 && p.shapingPush != nil {
		p.shapingPush(nodeID)
	}
}

// GetType returns the product type
func (p *Provider) GetType() product.ProductType {
	return product.ProductTypeXray
}

// GenerateConfig creates new credentials and generates links for ALL assigned inbounds
func (p *Provider) GenerateConfig(ctx context.Context, sub *product.SubscriptionInfo, planName string) (*product.ConfigResult, error) {
	log := logger.GetLogger()
	log.WithFields(map[string]interface{}{
		"user_id":       sub.UserID,
		"inbound_count": len(sub.Inbounds),
	}).Info("[XrayProvider] Generating config and provisioning user")

	uuid := xray.GenerateUUID()

	identifier := int64(sub.UserID)
	if sub.TelegramID != 0 {
		identifier = sub.TelegramID
	}

	shortUUID := ""
	if len(uuid) >= 8 {
		shortUUID = uuid[:8]
	} else {
		shortUUID = uuid
	}

	// Unique email identifier for Xray stats
	prefix := "user"
	if identifier == 0 {
		prefix = "manual"
	}
	email := fmt.Sprintf("%s_%d_%s", prefix, identifier, shortUUID)

	// Build client config with generated credentials
	tempSub := *sub
	tempSub.ConfigID = uuid
	tempSub.Email = email

	configData, err := p.GenerateClientConfig(ctx, &tempSub)
	if err != nil {
		log.WithError(err).Error("[XrayProvider] Failed to generate client config")
		return nil, err
	}

	// Provision user on all assigned nodes via gRPC
	var lastErr error
	var failedInbounds []product.ProvisionResult
	successCount := 0
	for _, inbound := range sub.Inbounds {
		// Skip info-only hosts — they don't have real servers to provision on
		if inbound.IsInfoOnly {
			continue
		}
		// Determine protocol enum
		var protocol xray.Protocol
		switch strings.ToLower(inbound.Protocol) {
		case "vmess":
			protocol = xray.ProtocolVMess
		case "vless":
			protocol = xray.ProtocolVLESS
		case "trojan":
			protocol = xray.ProtocolTrojan
		default:
			continue // Skip unknown protocols
		}

		// Determine bandwidth tier level from plan
		bwTier := bandwidth.GetTier(sub.BandwidthLimit)

		user := &xray.User{
			Email:    email,
			UUID:     uuid,
			Protocol: protocol,
			Level:    bwTier.Level,
			Flow:     "",
		}

		// Handle VLESS Vision specific flow from dedicated field
		if protocol == xray.ProtocolVLESS {
			if inbound.VLESSFlow != "" {
				user.Flow = inbound.VLESSFlow
			}
			user.Encryption = inbound.VLESSEncryption
		}

		// Use Agent to provision
		client, err := p.getNodeClient(ctx, inbound.NodeID)
		if err != nil {
			log.WithError(err).WithField("node_id", inbound.NodeID).Warn("[XrayProvider] Failed to get agent client")
			lastErr = err
			failedInbounds = append(failedInbounds, product.ProvisionResult{
				InboundTag: inbound.Tag, NodeID: inbound.NodeID, Success: false, Error: err.Error(),
			})
			continue
		}
		err = client.AddUser(ctx, inbound.Tag, user.Email, user.UUID, string(user.Protocol), user.Flow, user.Encryption, int32(user.Level))
		client.Close()
		if err != nil {
			log.WithError(err).Warn("[XrayProvider] Failed to add user via agent")
			lastErr = err
			failedInbounds = append(failedInbounds, product.ProvisionResult{
				InboundTag: inbound.Tag, NodeID: inbound.NodeID, Success: false, Error: err.Error(),
			})
		} else {
			successCount++
			p.requestShaping(user.Level, inbound.NodeID)
		}
	}

	// At least one node must succeed (or all inbounds were info-only/skipped)
	if successCount == 0 && lastErr != nil {
		log.WithError(lastErr).Error("[XrayProvider] Failed to provision user on any server")
		return nil, fmt.Errorf("failed to provision user on any server: %w", lastErr)
	}

	log.WithFields(map[string]interface{}{
		"email":         email,
		"success_count": successCount,
		"failed_count":  len(failedInbounds),
		"total_nodes":   len(sub.Inbounds),
	}).Info("[XrayProvider] User provisioned successfully")

	subLink := base64.StdEncoding.EncodeToString([]byte(configData))

	return &product.ConfigResult{
		ConfigData:     configData, // Raw text (line separated links)
		ConfigID:       uuid,
		ConfigEmail:    email,
		SubLink:        subLink, // Base64 encoded string
		FileExtension:  ".txt",
		FailedInbounds: failedInbounds,
	}, nil
}

// GenerateClientConfig generates dynamic links with usage stats and flags
func (p *Provider) GenerateClientConfig(ctx context.Context, sub *product.SubscriptionInfo) (string, error) {
	var links []string

	// Sort inbounds by Priority (lower = first) — copy to avoid mutating caller's slice
	sortedInbounds := make([]product.InboundDetail, len(sub.Inbounds))
	copy(sortedInbounds, sub.Inbounds)
	sort.SliceStable(sortedInbounds, func(i, j int) bool {
		return sortedInbounds[i].Priority < sortedInbounds[j].Priority
	})

	// Generate the stats string once (same for all links)
	// e.g., "5.2 GB Left" or "∞"
	statsStr := p.generateStatsString(sub.DataUsed, sub.DataLimit)

	// Pre-compute remark template context data
	dataLeftStr := statsStr
	dataLimitStr := "♾️"
	dataUsedStr := func() string {
		const GB = 1024 * 1024 * 1024
		const MB = 1024 * 1024
		usedGB := float64(sub.DataUsed) / float64(GB)
		if usedGB >= 1.0 {
			return fmt.Sprintf("%.1f GB", usedGB)
		}
		usedMB := float64(sub.DataUsed) / float64(MB)
		if usedMB >= 1.0 {
			return fmt.Sprintf("%.0f MB", usedMB)
		}
		return "0 MB"
	}()
	usagePercentStr := "0%"
	if sub.DataLimit > 0 {
		const GB = 1024 * 1024 * 1024
		const MB = 1024 * 1024
		limitGB := float64(sub.DataLimit) / float64(GB)
		if limitGB >= 1.0 {
			dataLimitStr = fmt.Sprintf("%.1f GB", limitGB)
		} else {
			dataLimitStr = fmt.Sprintf("%.0f MB", float64(sub.DataLimit)/float64(MB))
		}
		pct := float64(sub.DataUsed) / float64(sub.DataLimit) * 100
		usagePercentStr = fmt.Sprintf("%.0f%%", pct)
	}

	// Compute days left if expiry info is available
	daysLeftStr := "∞"
	timeLeftStr := "∞"
	if !sub.ExpiresAt.IsZero() {
		daysLeft := int(time.Until(sub.ExpiresAt).Hours() / 24)
		if daysLeft < 0 {
			daysLeft = 0
		}
		daysLeftStr = fmt.Sprintf("%d", daysLeft)
		timeLeftStr = fmt.Sprintf("%dd", daysLeft)
	}

	statusEmojiStr := product.StatusEmoji(sub.Status)

	names := make([]string, len(sortedInbounds))
	for i, inbound := range sortedInbounds {
		names[i] = product.LinkName(inbound, sub.PlanName)
	}
	names = product.TellApart(sortedInbounds, names)

	for i, inbound := range sortedInbounds {
		// Info-only hosts: generate placeholder VLESS link with rendered remark
		if inbound.IsInfoOnly {
			finalRemark := product.RenderRemark(inbound.Remark, product.RemarkContext{
				DataUsed:     dataUsedStr,
				DataLeft:     dataLeftStr,
				DaysLeft:     daysLeftStr,
				TimeLeft:     timeLeftStr,
				DataLimit:    dataLimitStr,
				UsagePercent: usagePercentStr,
				StatusEmoji:  statusEmojiStr,
			})
			link := fmt.Sprintf("vless://00000000-0000-0000-0000-000000000000@127.0.0.1:0?security=none&encryption=none&type=tcp#%s",
				url.PathEscape(finalRemark))
			links = append(links, link)
			continue
		}

		flag := getFlagEmoji(inbound.CountryCode)

		var finalRemark string
		if names[i] == "" {
			// Render the host's remark template with available context
			finalRemark = product.RenderRemark(inbound.Remark, product.RemarkContext{
				Flag:         flag,
				Country:      inbound.CountryCode,
				CountryCode:  inbound.CountryCode,
				Node:         inbound.NodeName,
				Port:         inbound.PublicPort,
				Protocol:     inbound.Protocol,
				Network:      inbound.Network,
				Security:     inbound.Security,
				DataUsed:     dataUsedStr,
				DataLeft:     dataLeftStr,
				DaysLeft:     daysLeftStr,
				TimeLeft:     timeLeftStr,
				DataLimit:    dataLimitStr,
				UsagePercent: usagePercentStr,
				StatusEmoji:  statusEmojiStr,
			})
		} else {
			// Default template for connections and hosts nobody gave one.
			// Uses the same rendering system for consistency and v2rayNG compatibility.
			finalRemark = product.RenderRemark(product.DefaultRemarkTemplate, product.RemarkContext{
				Flag:         flag,
				Country:      inbound.CountryCode,
				CountryCode:  inbound.CountryCode,
				Node:         names[i],
				Port:         inbound.PublicPort,
				Protocol:     inbound.Protocol,
				Network:      inbound.Network,
				Security:     inbound.Security,
				DataUsed:     dataUsedStr,
				DataLeft:     dataLeftStr,
				DaysLeft:     daysLeftStr,
				TimeLeft:     timeLeftStr,
				DataLimit:    dataLimitStr,
				UsagePercent: usagePercentStr,
				StatusEmoji:  statusEmojiStr,
			})
		}

		if inbound.ConfigID == "" {
			inbound.ConfigID = sub.ConfigID
		}
		if link, err := Link(inbound, finalRemark); err == nil && link != "" {
			links = append(links, link)
		}
	}

	return strings.Join(links, "\n"), nil
}

// BuildInboundInfo: InboundDetail → InboundInfo for the URI generators.
// Single mapping point; new fields on either side must be wired here.
func BuildInboundInfo(detail *product.InboundDetail) *xray.InboundInfo {
	info := &xray.InboundInfo{
		Tag:      detail.Tag,
		Protocol: detail.Protocol,
		Port:     uint32(detail.PublicPort),
		Network:  detail.Network,
		Security: detail.Security,
	}

	// TLS Settings — only populate when the inbound actually negotiates TLS.
	// This prevents leaking SNI/ALPN/fp into a "none" or "reality" link.
	// Hysteria2 always does, whatever was saved.
	if strings.EqualFold(detail.Security, "tls") || strings.EqualFold(detail.Protocol, "hysteria2") {
		if detail.TLSSni != "" || detail.TLSFingerprint != "" || len(detail.TLSALPN) > 0 || detail.AllowInsecure != nil {
			info.TLSConfig = &xray.TLSInfoConfig{
				SNI:         detail.TLSSni,
				ALPN:        detail.TLSALPN,
				Fingerprint: detail.TLSFingerprint,
			}
			if detail.AllowInsecure != nil {
				info.TLSConfig.AllowInsecure = *detail.AllowInsecure
			}
		}
	}

	// Reality Settings — only populate when security == reality.
	if strings.EqualFold(detail.Security, "reality") {
		if detail.RealityPublicKey != "" || detail.RealitySNI != "" {
			info.RealityConfig = &xray.RealityInfoConfig{
				PublicKey:   detail.RealityPublicKey,
				ShortID:     detail.RealityShortID,
				ServerName:  detail.RealitySNI,
				Fingerprint: detail.RealityFingerprint,
				SpiderX:     detail.RealitySpiderX,
			}
		}
	}

	// Transport-specific settings based on network
	switch strings.ToLower(detail.Network) {
	case "ws", "websocket":
		info.WSPath = detail.TransportPath
		info.WSHost = detail.TransportHost
	case "grpc":
		info.GRPCServiceName = detail.TransportServiceName
	case "xhttp", "splithttp":
		info.XHTTPPath = detail.TransportPath
		info.XHTTPHost = detail.TransportHost
		info.XHTTPMode = detail.TransportMode
	case "httpupgrade":
		info.HTTPUpgradePath = detail.TransportPath
		info.HTTPUpgradeHost = detail.TransportHost
	case "tcp":
		info.HeaderType = detail.TransportHeaderType
		info.HTTPPath = detail.TransportPath
	case "http", "h2":
		info.HTTPPath = detail.TransportPath
	}

	// VLESS settings
	if strings.ToLower(detail.Protocol) == "vless" {
		info.Flow = detail.VLESSFlow
		info.VLESSEncryption = detail.VLESSEncryption
		info.VLESSDecryption = detail.VLESSDecryption
	}

	// VMess settings
	if strings.ToLower(detail.Protocol) == "vmess" {
		info.VMessAlterId = detail.VMessAlterId
		info.VMessSecurity = detail.VMessSecurity
	}

	// Fragment (anti-censorship) — surfaced into the URI as fragment=...
	info.HysteriaObfsPassword = detail.HysteriaObfsPassword
	info.PortRange = detail.PortRange
	info.SSMethod = detail.SSMethod
	info.SSPassword = detail.SSPassword
	info.WGPrivateKey = detail.WGPrivateKey
	info.WGServerPublicKey = detail.WGServerPublicKey
	info.WGAddress = detail.WGAddress
	info.WGPresharedKey = detail.WGPresharedKey
	info.WGMTU = detail.WGMTU
	info.WGReserved = detail.WGReserved
	if detail.Fragment != nil {
		info.Fragment = &xray.FragmentInfoConfig{
			Packets:  detail.Fragment.Packets,
			Length:   detail.Fragment.Length,
			Interval: detail.Fragment.Interval,
		}
	}

	return info
}

// ActivateUser adds the user to Xray-core on ALL nodes (Idempotent)
func (p *Provider) ActivateUser(ctx context.Context, sub *product.SubscriptionInfo) error {
	log := logger.GetLogger()
	log.WithField("email", sub.Email).Debug("[XrayProvider] Activating user on nodes")

	for _, inbound := range sub.Inbounds {
		if inbound.IsInfoOnly {
			continue
		}
		var protocol xray.Protocol
		switch strings.ToLower(inbound.Protocol) {
		case "vmess":
			protocol = xray.ProtocolVMess
		case "vless":
			protocol = xray.ProtocolVLESS
		case "trojan":
			protocol = xray.ProtocolTrojan
		case "hysteria2", "hysteria":
			protocol = xray.ProtocolHysteria2
		default:
			continue
		}

		bwTier := bandwidth.GetTier(sub.BandwidthLimit)

		user := &xray.User{
			Email:    sub.Email,
			UUID:     sub.ConfigID,
			Protocol: protocol,
			Level:    bwTier.Level,
		}
		if protocol == xray.ProtocolVLESS {
			if inbound.VLESSFlow != "" {
				user.Flow = inbound.VLESSFlow
			}
			user.Encryption = inbound.VLESSEncryption
		}

		client, err := p.getNodeClient(ctx, inbound.NodeID)
		if err != nil {
			log.WithError(err).WithField("node_id", inbound.NodeID).Warn("[XrayProvider] Failed to get agent client for ActivateUser, skipping")
			continue
		}
		if client.AddUser(ctx, inbound.Tag, sub.Email, sub.ConfigID, string(protocol), user.Flow, user.Encryption, int32(user.Level)) == nil {
			p.requestShaping(user.Level, inbound.NodeID)
		}
		client.Close()
	}
	// Keyed by sub ID and a no-op when the sub has no peers, so don't gate on
	// hasWireGuard — that misses WG inbounds attached directly to the sub
	// (manual accounts), not just plan inbounds.
	if p.wgProvisioner != nil && sub.ID != 0 {
		_ = p.wgProvisioner.ActivateSubscription(ctx, sub.ID)
	}
	return nil
}

// DeactivateUser removes the user from Xray-core on ALL nodes
func (p *Provider) DeactivateUser(ctx context.Context, sub *product.SubscriptionInfo) error {
	log := logger.GetLogger()
	log.WithField("email", sub.Email).Info("[XrayProvider] Deactivating user on nodes")

	for _, inbound := range sub.Inbounds {
		if inbound.IsInfoOnly {
			continue
		}
		client, err := p.getNodeClient(ctx, inbound.NodeID)
		if err != nil {
			log.WithError(err).WithField("node_id", inbound.NodeID).Warn("[XrayProvider] Failed to get agent client for DeactivateUser, skipping")
			continue
		}
		_ = client.RemoveUser(ctx, inbound.Tag, sub.Email)
		client.Close()
	}
	// See ActivateUser: keyed by sub ID, no-op without peers, so no hasWireGuard gate.
	if p.wgProvisioner != nil && sub.ID != 0 {
		_ = p.wgProvisioner.DeactivateSubscription(ctx, sub.ID)
	}
	return nil
}

// GetUsageStats retrieves usage statistics (Aggregate from ALL nodes)
func (p *Provider) GetUsageStats(ctx context.Context, sub *product.SubscriptionInfo) (*product.UsageStats, error) {
	log := logger.GetLogger()
	totalStats := &product.UsageStats{}

	for _, inbound := range sub.Inbounds {
		if inbound.IsInfoOnly {
			continue
		}
		client, err := p.getNodeClient(ctx, inbound.NodeID)
		if err != nil {
			log.WithError(err).WithField("node_id", inbound.NodeID).Debug("[XrayProvider] GetUsageStats: failed to get agent client")
			continue
		}
		stats, err := client.GetXrayStats(ctx, true)
		client.Close()
		if err != nil {
			log.WithError(err).WithField("node_id", inbound.NodeID).Debug("[XrayProvider] GetUsageStats: failed to get stats from agent")
			continue
		}
		if up, ok := stats.UserUplink[sub.Email]; ok {
			totalStats.Uplink += up
		}
		if down, ok := stats.UserDownlink[sub.Email]; ok {
			totalStats.Downlink += down
		}
		totalStats.Total = totalStats.Uplink + totalStats.Downlink
	}

	return totalStats, nil
}

// ValidateConfig validates Xray-specific configuration
func (p *Provider) ValidateConfig(config string) error {
	return nil
}

// Helper: Generate usage summary string
func (p *Provider) generateStatsString(used, limit int64) string {
	if limit == 0 {
		return "♾️"
	}

	remaining := limit - used
	if remaining < 0 {
		remaining = 0
	}

	// Calculate percentage for a bar (Optional visual)
	// percent := float64(used) / float64(limit) * 100

	// Readable Format
	const (
		GB = 1024 * 1024 * 1024
		MB = 1024 * 1024
	)

	remGB := float64(remaining) / float64(GB)
	if remGB >= 1.0 {
		return fmt.Sprintf("%.1f GB Left", remGB)
	}

	remMB := float64(remaining) / float64(MB)
	return fmt.Sprintf("%.0f MB Left", remMB)
}

// Helper: Convert country code to Flag Emoji
func getFlagEmoji(countryCode string) string {
	if len(countryCode) != 2 {
		return "🌍" // Default Globe
	}
	countryCode = strings.ToUpper(countryCode)
	// Flag calculation: Regional Indicator Symbol A (U+1F1E6) is 127462 decimal.
	// 'A' is 65. So 127462 - 65 = 127397.
	return string(rune(countryCode[0])+127397) + string(rune(countryCode[1])+127397)
}

// enrichLinkWithInboundInfo adds what a template left out (say security=tls)
// from the connection, and corrects what the server would turn away.
func enrichLinkWithInboundInfo(link string, info *xray.InboundInfo) string {
	u, err := url.Parse(link)
	if err != nil {
		return link // Return original if parsing fails
	}
	q := query(u.RawQuery)

	switch strings.ToLower(u.Scheme) {
	case "vmess": // all of it is in the payload, and a query breaks that
		return link
	case "hysteria2", "hysteria": // a different query (insecure, obfs, …)
		made, err := xray.GenerateConfigLink(info, "", "", "")
		if err != nil {
			return link
		}
		own, err := url.Parse(made)
		if err != nil {
			return link
		}
		values := own.Query()
		for _, key := range slices.Sorted(maps.Keys(values)) {
			q.fill(key, values.Get(key))
		}
	case "vless":
		// The server knows one flow per person, and turns a link with another away.
		plain := func(flow string) string { return strings.TrimSuffix(flow, nodeDomain.VisionQUIC) }
		if plain(q.get("flow")) != plain(info.Flow) {
			q.set("flow", info.Flow)
		}
		if e := q.get("encryption"); e == "" || e == "none" {
			q.set("encryption", cmp.Or(info.VLESSEncryption, "none"))
		}
		q.fill("type", xray.NetworkType(info.Network))
		enrichQuery(&q, info)
	case "trojan":
		q.fill("type", xray.NetworkType(info.Network))
		enrichQuery(&q, info)
	default:
		enrichQuery(&q, info)
	}

	if string(q) == u.RawQuery {
		return link
	}
	u.RawQuery = string(q)
	return u.String()
}

func enrichQuery(q *query, info *xray.InboundInfo) {
	// Enforce critical security params.
	switch info.Security {
	case "tls":
		if q.get("security") != "tls" {
			q.set("security", "tls")
		}
		if tls := info.TLSConfig; tls != nil {
			q.fill("sni", tls.SNI)
			q.fill("alpn", strings.Join(tls.ALPN, ","))
			q.fill("fp", tls.Fingerprint)
			if tls.AllowInsecure {
				q.fill("allowInsecure", "1")
			}
		}
	case "reality":
		if q.get("security") != "reality" {
			q.set("security", "reality")
		}
		if r := info.RealityConfig; r != nil {
			q.fill("sni", r.ServerName)
			q.fill("pbk", r.PublicKey)
			q.fill("sid", r.ShortID)
			if r.Fingerprint != "" {
				q.fill("fp", xray.RealityFingerprint(r.Fingerprint))
			}
			if fp := q.get("fp"); fp != "" && !xray.RealityFingerprintOK(fp) {
				q.set("fp", "chrome")
			}
			q.fill("spx", r.SpiderX)
		}
	}

	// Fragment (anti-censorship)
	if f := info.Fragment; f != nil && *f != (xray.FragmentInfoConfig{}) {
		q.fill("fragment", strings.Join([]string{f.Packets, f.Length, f.Interval}, ","))
	}

	// Transport (Path/Host for WS/XHTTP/HTTP Upgrade)
	// We only inject if missing to allow overrides in template
	switch xray.NetworkType(info.Network) {
	case "tcp":
		if info.HeaderType != "" && info.HeaderType != "none" && q.get("headerType") == "" {
			q.set("headerType", info.HeaderType)
			q.fill("path", info.HTTPPath)
		}
	case "ws":
		q.fill("path", info.WSPath)
		q.fill("host", info.WSHost)
	case "xhttp", "splithttp":
		q.fill("path", info.XHTTPPath)
		q.fill("host", info.XHTTPHost)
		q.fill("mode", info.XHTTPMode)
	case "httpupgrade":
		q.fill("path", info.HTTPUpgradePath)
		q.fill("host", info.HTTPUpgradeHost)
	case "grpc":
		q.fill("serviceName", info.GRPCServiceName)
	}
}
