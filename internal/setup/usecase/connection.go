package usecase

import (
	"context"
	"crypto/rand"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"strings"
	"sync"
	"time"

	nodeDomain "github.com/nasnet-community/nasnet-panel-linux/internal/node/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/setup/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/setup/system"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/wgkey"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/xray"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/xray/realitydest"
)

// connection is what differs between the types the setup can make.
type connection struct {
	title  string
	ports  []int    // in order of preference
	protos []string // the first one is what the packet counter watches
}

var connections = map[domain.ConnectionType]connection{
	domain.TypeVLESSReality: {"VLESS with REALITY", []int{443, 8443, 9443, 2053, 2083, 2087, 2096}, []string{"tcp"}},
	domain.TypeWireGuard:    {"WireGuard", []int{51820, 51821, 51830, 41820}, []string{"udp"}},
	domain.TypeShadowsocks:  {"Shadowsocks 2022", []int{8388, 8389, 8488, 9388}, []string{"tcp", "udp"}},
	domain.TypeHysteria2:    {"Hysteria2", []int{443, 8443, 9443, 4433}, []string{"udp"}},
}

func (c connection) on(port int) []system.Port {
	out := make([]system.Port, 0, len(c.protos))
	for _, p := range c.protos {
		out = append(out, system.Port{Number: port, Proto: p})
	}
	return out
}

// coverSites are big foreign sites Xray accepts as a target. Which of them
// works depends on where the server is, so each is checked from here first.
var coverSites = []string{
	"www.python.org", "addons.mozilla.org", "www.debian.org", "www.wikipedia.org",
	"dl.google.com", "www.samsung.com", "www.cloudflare.com",
}

const (
	coverWait = 10 * time.Second
	coverKeep = 10 * time.Minute
	// REALITY reads at most this much of the site's handshake; a longer one
	// breaks the link when a phone reconnects.
	maxHandshake = 8192
)

var errNoCover = errors.New("none of the cover sites passed the checks from this server")

type coverPicker struct {
	check func(ctx context.Context, site string) (*realitydest.Report, error)

	mu    sync.Mutex
	sites []string // those that passed
	at    time.Time
}

// pick returns the first site that passes, and remembers it for the apply.
func (c *coverPicker) pick(ctx context.Context) (string, error) { return c.other(ctx, "") }

// other is pick without one of the sites.
func (c *coverPicker) other(ctx context.Context, than string) (string, error) {
	for _, site := range c.passed(ctx) {
		if site != than {
			return site, nil
		}
	}
	return "", errNoCover
}

func (c *coverPicker) passed(ctx context.Context) []string {
	c.mu.Lock()
	defer c.mu.Unlock()
	if len(c.sites) > 0 && time.Since(c.at) < coverKeep {
		return c.sites
	}
	ctx, cancel := context.WithTimeout(ctx, coverWait)
	defer cancel()
	ok := make([]bool, len(coverSites))
	var wg sync.WaitGroup
	for i, site := range coverSites {
		wg.Go(func() {
			report, err := c.check(ctx, site)
			ok[i] = err == nil && coverPasses(report)
		})
	}
	wg.Wait()
	c.sites, c.at = nil, time.Now()
	for i, site := range coverSites {
		if ok[i] {
			c.sites = append(c.sites, site)
		}
	}
	return c.sites
}

func (c *coverPicker) forget() {
	c.mu.Lock()
	c.sites = nil
	c.mu.Unlock()
}

func coverPasses(r *realitydest.Report) bool {
	if r == nil || !r.OK || len(r.Checks) == 0 {
		return false
	}
	for _, c := range r.Checks {
		if !c.OK || c.ALPN != "h2" || c.CertError != "" || c.FlightBytes > maxHandshake {
			return false
		}
	}
	return true
}

// buildInbound fills in the same settings as the panel's own presets.
func buildInbound(nodeID uint, plan *domain.ServerPlan, certID uint) (*nodeDomain.Inbound, error) {
	suffix := make([]byte, 3)
	if _, err := rand.Read(suffix); err != nil {
		return nil, err
	}
	kind := plan.Connection.Type
	in := &nodeDomain.Inbound{
		NodeID:           nodeID,
		Tag:              fmt.Sprintf("%s-%d-%s", strings.ReplaceAll(string(kind), "_", "-"), plan.Connection.Port, hex.EncodeToString(suffix)),
		Port:             plan.Connection.Port,
		Listen:           "0.0.0.0",
		Remark:           connections[kind].title,
		Network:          "tcp",
		Security:         "none",
		SniffingSettings: &nodeDomain.SniffingSettings{Enabled: true, DestOverride: []string{"http", "tls"}},
	}
	switch kind {
	case domain.TypeVLESSReality:
		keys, err := xray.GenerateX25519Keys()
		if err != nil {
			return nil, err
		}
		shortID, err := xray.GenerateShortID(8)
		if err != nil {
			return nil, err
		}
		in.Protocol, in.Security = "vless", "reality"
		in.VLESSSettings = &nodeDomain.VLESSSettings{Flow: "xtls-rprx-vision"}
		in.RealitySettings = &nodeDomain.RealitySettings{
			Dest:        plan.Connection.Target + ":443",
			ServerNames: []string{plan.Connection.Target},
			PrivateKey:  keys.PrivateKey,
			PublicKey:   keys.PublicKey,
			ShortID:     shortID,
			Fingerprint: "chrome",
		}
	case domain.TypeWireGuard:
		key, err := wgkey.GeneratePrivateKey()
		if err != nil {
			return nil, err
		}
		in.Protocol = "wireguard"
		in.WireGuardSettings = &nodeDomain.WireGuardSettings{
			SecretKey: key, MTU: 1420, Endpoint: []string{"10.66.0.1/32"},
			PeerPoolCIDR: "10.66.0.0/16", ClientDNS: "1.1.1.1, 8.8.8.8",
		}
	case domain.TypeShadowsocks:
		key := make([]byte, 16)
		if _, err := rand.Read(key); err != nil {
			return nil, err
		}
		in.Protocol = "shadowsocks"
		in.ShadowsocksSettings = &nodeDomain.ShadowsocksSettings{
			Method: "2022-blake3-aes-128-gcm", Password: base64.StdEncoding.EncodeToString(key), Network: "tcp,udp",
		}
	case domain.TypeHysteria2:
		in.Protocol, in.Network, in.Security = "hysteria2", "", "tls"
		in.HysteriaSettings = &nodeDomain.HysteriaSettings{}
		in.TLSSettings = &nodeDomain.TLSSettings{
			ServerName: plan.Address.Value, ALPN: []string{"h3"},
			Certificates: []nodeDomain.Certificate{{SNIId: certID}},
		}
	default:
		return nil, fmt.Errorf("unknown connection type %q", kind)
	}
	return in, nil
}

// inboundProtos is which protocols an existing connection holds its port on.
func inboundProtos(in *nodeDomain.Inbound) []string {
	switch strings.ToLower(in.Protocol) {
	case "wireguard", "hysteria2", "hysteria":
		return []string{"udp"}
	case "shadowsocks", "dokodemo-door", "socks", "mixed":
		return []string{"tcp", "udp"}
	}
	switch strings.ToLower(in.Network) {
	case "kcp", "mkcp", "quic":
		return []string{"udp"}
	}
	return []string{"tcp"}
}
