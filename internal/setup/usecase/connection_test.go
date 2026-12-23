package usecase

import (
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/json"
	"encoding/pem"
	"math/big"
	"net"
	"os"
	"path/filepath"
	"testing"
	"time"

	nodeDomain "github.com/nasnet-community/nasnet-panel-linux/internal/node/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/setup/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/setup/system"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/xray"
	_ "github.com/xtls/xray-core/app/dispatcher"
	_ "github.com/xtls/xray-core/app/proxyman/inbound"
	_ "github.com/xtls/xray-core/app/proxyman/outbound"
	"github.com/xtls/xray-core/core"
	"github.com/xtls/xray-core/infra/conf"
	_ "github.com/xtls/xray-core/proxy/freedom"
	_ "github.com/xtls/xray-core/proxy/hysteria"
	_ "github.com/xtls/xray-core/proxy/shadowsocks_2022"
	_ "github.com/xtls/xray-core/proxy/vless/inbound"
	_ "github.com/xtls/xray-core/proxy/wireguard"
	_ "github.com/xtls/xray-core/transport/internet/hysteria"
	_ "github.com/xtls/xray-core/transport/internet/reality"
	_ "github.com/xtls/xray-core/transport/internet/tcp"
	_ "github.com/xtls/xray-core/transport/internet/tls"
	_ "github.com/xtls/xray-core/transport/internet/udp"
)

func freePort(t *testing.T, proto string) int {
	t.Helper()
	if proto == "udp" {
		c, err := net.ListenPacket("udp", "127.0.0.1:0")
		if err != nil {
			t.Fatal(err)
		}
		defer c.Close()
		return c.LocalAddr().(*net.UDPAddr).Port
	}
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer l.Close()
	return l.Addr().(*net.TCPAddr).Port
}

func writeCert(t *testing.T, name string) nodeDomain.Certificate {
	t.Helper()
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	tmpl := &x509.Certificate{SerialNumber: big.NewInt(1), Subject: pkix.Name{CommonName: name}, DNSNames: []string{name}, NotBefore: time.Now().Add(-time.Hour), NotAfter: time.Now().Add(time.Hour)}
	der, err := x509.CreateCertificate(rand.Reader, tmpl, tmpl, &key.PublicKey, key)
	if err != nil {
		t.Fatal(err)
	}
	keyDER, err := x509.MarshalECPrivateKey(key)
	if err != nil {
		t.Fatal(err)
	}
	dir := t.TempDir()
	out := nodeDomain.Certificate{CertificateFile: filepath.Join(dir, "c.pem"), KeyFile: filepath.Join(dir, "k.pem")}
	for path, b := range map[string]*pem.Block{out.CertificateFile: {Type: "CERTIFICATE", Bytes: der}, out.KeyFile: {Type: "EC PRIVATE KEY", Bytes: keyDER}} {
		if err := os.WriteFile(path, pem.EncodeToMemory(b), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	return out
}

func startXray(t *testing.T, in *nodeDomain.Inbound) *core.Instance {
	t.Helper()
	users := map[string][]*xray.User{in.Tag: {{Email: "one@test", UUID: "0e4bd1a9-3c0c-4f5a-9d55-0a1c1b3f7f10"}}}
	raw, err := xray.NewFullConfigBuilder(&nodeDomain.Node{Inbounds: []nodeDomain.Inbound{*in}}).WithUsers(users).WithAPI(false, 0).Build()
	if err != nil {
		t.Fatal(err)
	}
	var full map[string]any
	if err := json.Unmarshal([]byte(raw), &full); err != nil {
		t.Fatal(err)
	}
	small, _ := json.Marshal(map[string]any{
		"inbounds": full["inbounds"],
		// Freedom keeps people off private addresses, where the tests' sites are.
		"outbounds": []any{map[string]any{"protocol": "freedom", "settings": map[string]any{"finalRules": []any{map[string]any{"action": "allow"}}}}},
		"stats":     map[string]any{},
		"policy":    map[string]any{"levels": map[string]any{"0": map[string]any{"statsUserUplink": true, "statsUserDownlink": true, "statsUserOnline": true}}},
	})
	var c conf.Config
	if err := json.Unmarshal(small, &c); err != nil {
		t.Fatal(err)
	}
	pb, err := c.Build()
	if err != nil {
		t.Fatalf("xray refuses it: %v", err)
	}
	x, err := core.New(pb)
	if err != nil {
		t.Fatalf("xray refuses it: %v", err)
	}
	if err := x.Start(); err != nil {
		t.Fatalf("xray doesn't start it: %v", err)
	}
	t.Cleanup(func() { x.Close() })
	return x
}

// coverSite answers a TLS handshake as name.
func coverSite(t *testing.T, name string) net.Listener {
	t.Helper()
	cert := writeCert(t, name)
	pair, err := tls.LoadX509KeyPair(cert.CertificateFile, cert.KeyFile)
	if err != nil {
		t.Fatal(err)
	}
	site, err := tls.Listen("tcp", "127.0.0.1:0", &tls.Config{Certificates: []tls.Certificate{pair}, NextProtos: []string{"h2"}})
	if err != nil {
		t.Fatal(err)
	}
	go func() {
		for {
			c, err := site.Accept()
			if err != nil {
				return
			}
			go func() { _ = c.(*tls.Conn).Handshake() }()
		}
	}()
	t.Cleanup(func() { site.Close() })
	return site
}

// The self-check has to see the cover site's handshake come back, and notice
// when the site is out of reach.
func TestAnswerCheckReachesTheCoverSite(t *testing.T) {
	site := coverSite(t, "www.example.com")
	port := system.Port{Number: freePort(t, "tcp"), Proto: "tcp"}
	in, err := buildInbound(1, &domain.ServerPlan{Connection: domain.PlannedConnection{Type: domain.TypeVLESSReality, Port: port.Number, Target: "www.example.com"}}, 0)
	if err != nil {
		t.Fatal(err)
	}
	in.Listen, in.RealitySettings.Dest = "127.0.0.1", site.Addr().String()
	startXray(t, in)
	if err := system.NewPorts().Answers(t.Context(), port, "www.example.com"); err != nil {
		t.Fatal(err)
	}
	site.Close()
	ctx, cancel := context.WithTimeout(t.Context(), time.Second)
	defer cancel()
	if err := system.NewPorts().Answers(ctx, port, "www.example.com"); err == nil {
		t.Fatal("it answered without the site")
	}
}

// Every type the setup offers has to start in Xray itself, with a person on it.
func TestConnectionsStartInXray(t *testing.T) {
	for kind, conn := range connections {
		t.Run(string(kind), func(t *testing.T) {
			port := system.Port{Number: freePort(t, conn.protos[0]), Proto: conn.protos[0]}
			in, err := buildInbound(1, &domain.ServerPlan{
				Address:    domain.AddressChoice{Kind: "domain", Value: "vpn.example.com"},
				Connection: domain.PlannedConnection{Type: kind, Port: port.Number, Target: "www.python.org"},
			}, 5)
			if err != nil {
				t.Fatal(err)
			}
			in.Listen = "127.0.0.1"
			if in.TLSSettings != nil {
				// The panel puts the saved certificate in when it sends the config.
				in.TLSSettings.Certificates = []nodeDomain.Certificate{writeCert(t, "vpn.example.com")}
			}
			startXray(t, in)
			if err := system.NewPorts().Answers(t.Context(), port, ""); err != nil {
				t.Fatal(err)
			}
		})
	}
}
