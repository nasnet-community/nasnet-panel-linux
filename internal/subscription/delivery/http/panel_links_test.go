package http

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"net/url"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/glebarez/sqlite"
	accountDomain "github.com/nasnet-community/nasnet-panel-linux/internal/account/domain"
	accountRepo "github.com/nasnet-community/nasnet-panel-linux/internal/account/repository"
	accountUsecase "github.com/nasnet-community/nasnet-panel-linux/internal/account/usecase"
	nodeDomain "github.com/nasnet-community/nasnet-panel-linux/internal/node/domain"
	nodeRepo "github.com/nasnet-community/nasnet-panel-linux/internal/node/repository"
	"github.com/nasnet-community/nasnet-panel-linux/internal/subscription/domain"
	subRepo "github.com/nasnet-community/nasnet-panel-linux/internal/subscription/repository"
	subUsecase "github.com/nasnet-community/nasnet-panel-linux/internal/subscription/usecase"
	wgDomain "github.com/nasnet-community/nasnet-panel-linux/internal/wireguard/domain"
	wgRepo "github.com/nasnet-community/nasnet-panel-linux/internal/wireguard/repository"
	wireguardUC "github.com/nasnet-community/nasnet-panel-linux/internal/wireguard/usecase"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/product"
	productXray "github.com/nasnet-community/nasnet-panel-linux/pkg/product/xray"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/wgkey"
	"gorm.io/gorm"
)

const personID = "0e4bd1a9-3c0c-4f5a-9d55-0a1c1b3f7f10"

// linkPlaces is one person and everything that hands out their links.
type linkPlaces struct {
	db       *gorm.DB
	sub      *domain.Subscription
	node     *nodeDomain.Node
	subs     subUsecase.SubscriptionUsecase
	accounts accountUsecase.AccountUsecase
	devices  wireguardUC.DeviceUsecase
}

func newLinkPlaces(t *testing.T) *linkPlaces {
	t.Helper()
	db, err := gorm.Open(sqlite.Open(filepath.Join(t.TempDir(), "panel.db")), &gorm.Config{DisableForeignKeyConstraintWhenMigrating: true})
	if err != nil {
		t.Fatal(err)
	}
	if err := db.AutoMigrate(&nodeDomain.Node{}, &nodeDomain.Inbound{}, &nodeDomain.Host{}, &domain.Subscription{}, &accountDomain.Account{}, &wgDomain.WGPeer{}); err != nil {
		t.Fatal(err)
	}
	accounts, nodes, subs, peers := accountRepo.NewAccountRepository(db), nodeRepo.NewNodeRepository(db), subRepo.NewSubscriptionRepository(db), wgRepo.NewWGPeerRepository(db)
	providers := product.NewProviderFactory()
	providers.Register(productXray.NewProvider(nil))
	p := &linkPlaces{db: db, accounts: accountUsecase.NewAccountUsecase(accounts, nodes, nil, nil), devices: wireguardUC.NewDeviceUsecase(peers, nodes, subs, accounts, nil)}
	p.subs = subUsecase.NewSubscriptionUsecase(subs, nil, nodes, providers, nil, nil, nil, p.accounts, p.accounts, nil, nil)
	p.subs.(interface{ SetWGPeerReader(subUsecase.WGPeerReader) }).SetWGPeerReader(peers)

	p.node = &nodeDomain.Node{Name: "vps", UUID: "a", IP: "203.0.113.24", IsActive: true}
	p.sub = &domain.Subscription{ProductType: "xray", Status: domain.SubscriptionStatusActive, Label: "Sara", LinkKey: "key", ConfigID: personID, ConfigEmail: "manual_1"}
	p.add(t, p.node)
	p.add(t, p.sub)
	return p
}

func (p *linkPlaces) add(t *testing.T, row any) {
	t.Helper()
	if err := p.db.Create(row).Error; err != nil {
		t.Fatal(err)
	}
}

// join puts the person on a connection, with an id of their own there.
func (p *linkPlaces) join(t *testing.T, in nodeDomain.Inbound, id string) *accountDomain.Account {
	t.Helper()
	in.NodeID, in.Tag = p.node.ID, in.Protocol+"-in"
	p.add(t, &in)
	acc := &accountDomain.Account{InboundID: in.ID, Email: p.sub.ConfigEmail, UUID: id, SubscriptionID: &p.sub.ID, Source: accountDomain.AccountSourceSubscription, Status: accountDomain.AccountStatusActive}
	p.add(t, acc)
	acc.Inbound = &in
	return acc
}

func (p *linkPlaces) list(t *testing.T) []string {
	t.Helper()
	// The setup's QR code is the first of these.
	got, err := p.subs.GetSubscriptionConfig(context.Background(), p.sub.LinkKey)
	if err != nil {
		t.Fatal(err)
	}
	return strings.Split(got.Config, "\n")
}

func (p *linkPlaces) page() (links []string) {
	h := &Handler{subUsecase: p.subs, accountUsecase: p.accounts}
	servers, _, _ := h.buildPanelServersWithStatus(context.Background(), p.sub)
	for _, s := range servers {
		links = append(links, s.Link)
	}
	return links
}

func (p *linkPlaces) bot(t *testing.T) (links []string) {
	t.Helper()
	servers, err := p.subs.GetSubscriptionServers(context.Background(), p.sub.ID)
	if err != nil {
		t.Fatal(err)
	}
	for _, s := range servers {
		links = append(links, s.Link)
	}
	return links
}

func (p *linkPlaces) owner(t *testing.T, acc *accountDomain.Account) string {
	t.Helper()
	link, err := p.accounts.GenerateAccountLink(context.Background(), acc.ID)
	if err != nil {
		t.Fatal(err)
	}
	return link
}

// unnamed takes the name out of links: each place has its own.
func unnamed(t *testing.T, links ...string) []string {
	t.Helper()
	out := []string{}
	for _, link := range links {
		if data, ok := strings.CutPrefix(link, "vmess://"); ok {
			raw, err := base64.StdEncoding.DecodeString(data)
			var got map[string]any
			if err != nil || json.Unmarshal(raw, &got) != nil {
				t.Errorf("no app can read %s", link)
			} else {
				delete(got, "ps")
				raw, _ = json.Marshal(got)
				link = "vmess://" + string(raw)
			}
		}
		link, _, _ = strings.Cut(link, "#")
		out = append(out, link)
	}
	return out
}

// A person can get a link from their list, their page, the bot or the owner,
// and all of them have to open the same connection.
func TestEveryPlaceGivesTheSameLink(t *testing.T) {
	const vision = "xtls-rprx-vision"
	yes, port := true, 8443
	tls := &nodeDomain.TLSSettings{ServerName: "vpn.example.com", ALPN: []string{"h2", "http/1.1"}, Fingerprint: "firefox"}
	reality := &nodeDomain.RealitySettings{PublicKey: "pub", ShortID: "ab12", ServerNames: []string{"www.example.org"}, Fingerprint: "chrome", SpiderX: "/x"}
	web := &nodeDomain.TransportSettings{Path: "/way", Host: "cdn.example.com", Mode: "auto", ServiceName: "svc", HeaderType: "http"}
	salamander := &nodeDomain.FinalMask{UDP: json.RawMessage(`[{"type":"salamander","settings":{"password":"hush"}}]`)}
	const own = `ech=AEX+DQBB%2F&pqv=a%20b&extra={"xmux":{"a;b":1}}&allowInsecure=1&flag` // what the panel doesn't know
	vmessTemplate := "vmess://" + base64.StdEncoding.EncodeToString([]byte(`{"v":"2","ps":"x","add":"vpn.example.com","port":"443","id":"`+personID+`","aid":"0","net":"ws","path":"/way","tls":"tls"}`))

	for _, c := range []struct {
		name string
		in   nodeDomain.Inbound
		id   string
		want []string // in every link
	}{
		{name: "VLESS REALITY", want: []string{"flow=" + vision, "pbk=pub", "sid=ab12", "sni=www.example.org"},
			in: nodeDomain.Inbound{Protocol: "vless", Network: "tcp", Security: "reality", RealitySettings: reality, VLESSSettings: &nodeDomain.VLESSSettings{Flow: vision}}},
		{name: "VLESS XHTTP REALITY", want: []string{"mode=auto", "host=cdn.example.com", "encryption=mlkem"},
			in: nodeDomain.Inbound{Protocol: "vless", Network: "xhttp", Security: "reality", RealitySettings: reality, TransportSettings: web, VLESSSettings: &nodeDomain.VLESSSettings{Encryption: "mlkem"}}},
		{name: "VLESS WS TLS", want: []string{"path=%2Fway", "fp=firefox", "alpn=h2"},
			in: nodeDomain.Inbound{Protocol: "vless", Network: "ws", Security: "tls", TLSSettings: tls, TransportSettings: web}},
		{name: "VLESS gRPC TLS", want: []string{"serviceName=svc"},
			in: nodeDomain.Inbound{Protocol: "vless", Network: "grpc", Security: "tls", TLSSettings: tls, TransportSettings: web}},
		{name: "VLESS HTTPUpgrade TLS", want: []string{"path=%2Fway", "host=cdn.example.com"},
			in: nodeDomain.Inbound{Protocol: "vless", Network: "httpupgrade", Security: "tls", TLSSettings: tls, TransportSettings: web}},
		{name: "VLESS TLS without a name", want: []string{"fp=firefox"},
			in: nodeDomain.Inbound{Protocol: "vless", Network: "tcp", Security: "tls", TLSSettings: &nodeDomain.TLSSettings{Fingerprint: "firefox"}}},
		{name: "VLESS with an HTTP header", want: []string{"headerType=http", "path=%2Fway"},
			in: nodeDomain.Inbound{Protocol: "vless", Network: "tcp", Security: "none", TransportSettings: web}},
		{name: "VMess WS TLS", want: []string{`"aid":"4"`, `"scy":"zero"`, `"sni":"vpn.example.com"`},
			in: nodeDomain.Inbound{Protocol: "vmess", Network: "ws", Security: "tls", TLSSettings: tls, TransportSettings: web, VMessSettings: &nodeDomain.VMessSettings{AlterId: 4, Security: "zero"}}},
		{name: "VMess", want: []string{`"net":"tcp"`},
			in: nodeDomain.Inbound{Protocol: "vmess", Network: "tcp", Security: "none"}},
		{name: "Trojan TLS", want: []string{"trojan://" + personID + "@", "sni=vpn.example.com"},
			in: nodeDomain.Inbound{Protocol: "trojan", Network: "tcp", Security: "tls", TLSSettings: tls}},
		{name: "Trojan gRPC REALITY", want: []string{"pbk=pub", "serviceName=svc"},
			in: nodeDomain.Inbound{Protocol: "trojan", Network: "grpc", Security: "reality", RealitySettings: reality, TransportSettings: web}},
		{name: "Shadowsocks 2022", want: []string{"ss://"},
			in: nodeDomain.Inbound{Protocol: "shadowsocks", Network: "tcp", Security: "none", ShadowsocksSettings: &nodeDomain.ShadowsocksSettings{Method: "2022-blake3-aes-128-gcm", Password: "c2VydmVyLWtleS0xMjM0NQ=="}}},
		{name: "Shadowsocks", want: []string{"ss://"},
			in: nodeDomain.Inbound{Protocol: "shadowsocks", Network: "tcp", Security: "none", ShadowsocksSettings: &nodeDomain.ShadowsocksSettings{Method: "chacha20-ietf-poly1305"}}},
		{name: "Hysteria2", want: []string{"obfs=salamander", "obfs-password=hush", "mport=2000-3000", "sni=vpn.example.com"},
			in: nodeDomain.Inbound{Protocol: "hysteria2", Security: "tls", TLSSettings: tls, FinalMask: salamander, PortRange: "2000-3000"}},
		{name: "Hysteria2 saved without its TLS", want: []string{"sni=vpn.example.com"}, // the server has it on anyway
			in: nodeDomain.Inbound{Protocol: "hysteria2", TLSSettings: tls}},
		{name: "VLESS from a template", want: []string{"sni=vpn.example.com", "path=%2Fway"},
			in: nodeDomain.Inbound{Protocol: "vless", Network: "ws", Security: "tls", TLSSettings: tls, TransportSettings: web, LinkFormat: "vless://{uuid}@{host}:{port}?type=ws#{name}"}},
		{name: "a template with a flow XHTTP can't have", want: []string{"type=xhttp"},
			in: nodeDomain.Inbound{Protocol: "vless", Network: "xhttp", Security: "reality", RealitySettings: reality, LinkFormat: "vless://{uuid}@{host}:{port}?type=xhttp&flow=" + vision + "#{name}"}},
		{name: "VMess from a template", want: []string{`"tls":"tls"`, `"path":"/way"`},
			in: nodeDomain.Inbound{Protocol: "vmess", Network: "ws", Security: "tls", TLSSettings: tls, TransportSettings: web, LinkFormat: vmessTemplate}},
		{name: "Trojan from a template", want: []string{"sni=vpn.example.com"},
			in: nodeDomain.Inbound{Protocol: "trojan", Network: "tcp", Security: "tls", TLSSettings: tls, LinkFormat: "trojan://{uuid}@{host}:{port}#{name}"}},
		{name: "Shadowsocks from a template", want: []string{"@203.0.113.24:"},
			in: nodeDomain.Inbound{Protocol: "shadowsocks", Network: "tcp", Security: "none", LinkFormat: "ss://{uuid}@{host}:{port}#{name}"}},
		{name: "Hysteria2 from a template", want: []string{"for=&", "sni=own.example.com", "obfs=salamander", "obfs-password=hush", "mport=2000-3000"},
			in: nodeDomain.Inbound{Protocol: "hysteria2", Security: "tls", TLSSettings: tls, FinalMask: salamander, PortRange: "2000-3000", LinkFormat: "hysteria2://{uuid}@{host}:{port}?for={email}&sni=own.example.com#{name}"}},
		{name: "a VLESS template with settings of its own", want: []string{own, "sni=vpn.example.com"},
			in: nodeDomain.Inbound{Protocol: "vless", Network: "ws", Security: "tls", TLSSettings: tls, TransportSettings: web, LinkFormat: "vless://{uuid}@{host}:{port}?type=ws&for={email}&" + own + "#{name}"}},
		{name: "a Trojan template with settings of its own", want: []string{own, "sni=vpn.example.com"},
			in: nodeDomain.Inbound{Protocol: "trojan", Network: "tcp", Security: "tls", TLSSettings: tls, LinkFormat: "trojan://{uuid}@{host}:{port}?for={email}&" + own + "#{name}"}},
		{name: "a template without the encryption", want: []string{"encryption=mlkem", "headerType=http"},
			in: nodeDomain.Inbound{Protocol: "vless", Network: "tcp", Security: "none", TransportSettings: web, VLESSSettings: &nodeDomain.VLESSSettings{Encryption: "mlkem"}, LinkFormat: "vless://{uuid}@{host}:{port}?type=tcp#{name}"}},
		{name: "two hosts", want: []string{"allowInsecure=1"},
			in: nodeDomain.Inbound{Protocol: "vless", Network: "ws", Security: "tls", TLSSettings: tls, TransportSettings: web, Hosts: []nodeDomain.Host{
				{Address: "a.example.com", SNI: "a.example.com", Path: "/a", AllowInsecure: &yes},
				{Address: "b.example.com", Port: &port, Fingerprint: "safari", AllowInsecure: &yes}, {Address: "off.example.com", IsDisabled: true}}}},
		{name: "a Hysteria2 host", want: []string{"obfs-password=other", "mport=5000-6000", "@a.example.com:"},
			in: nodeDomain.Inbound{Protocol: "hysteria2", Security: "tls", TLSSettings: tls, FinalMask: salamander, PortRange: "2000-3000", Hosts: []nodeDomain.Host{
				{Address: "a.example.com", ObfsPassword: "other", PortRange: "5000-6000"}}}},
		{name: "an id of their own on this one", id: "7f3c2b1a-0000-4f5a-9d55-0a1c1b3f7f10", want: []string{"7f3c2b1a-0000"},
			in: nodeDomain.Inbound{Protocol: "vless", Network: "tcp", Security: "none"}},
	} {
		t.Run(c.name, func(t *testing.T) {
			p := newLinkPlaces(t)
			first := p.join(t, nodeDomain.Inbound{Protocol: "vless", Network: "tcp", Security: "none", Port: 80}, personID)
			if c.in.Port = 443; c.id == "" {
				c.id = personID
			}
			acc := p.join(t, c.in, c.id)

			list := unnamed(t, p.list(t)...)
			mine, other := list[:len(list)-1], list[len(list)-1] // newest first
			for _, link := range mine {
				for _, want := range c.want {
					if !strings.Contains(link, want) {
						t.Errorf("the list has no %s in %s", want, link)
					}
				}
				if strings.Contains(link, p.sub.ConfigEmail) {
					t.Errorf("the name the panel has for them is in %s", link)
				}
				if strings.Contains(link, vision) != (c.name == "VLESS REALITY") {
					t.Errorf("the server doesn't know this flow: %s", link)
				}
			}
			if hosts := len(acc.Inbound.GetActiveHosts()); len(mine) != max(1, hosts) {
				t.Errorf("the list is %q", list)
			}
			if page := unnamed(t, p.page()...); !slices.Equal(page, list) {
				t.Errorf("their page has\n%q, the list\n%q", page, list)
			}
			if bot := unnamed(t, p.bot(t)...); !slices.Equal(bot, list) {
				t.Errorf("the bot has\n%q, the list\n%q", bot, list)
			}
			// The owner gets one per connection, so the first host's.
			want := []string{mine[0], other}
			if owner := unnamed(t, p.owner(t, acc), p.owner(t, first)); !slices.Equal(owner, want) {
				t.Errorf("the owner has\n%q, the list\n%q", owner, want)
			}
		})
	}
}

// WireGuard has a key per device: the page has them as files, the list as links.
func TestTheWireGuardFileAndLinkAreTheSame(t *testing.T) {
	p := newLinkPlaces(t)
	secret, err := wgkey.GeneratePrivateKey()
	if err != nil {
		t.Fatal(err)
	}
	server, err := wgkey.PublicKey(secret)
	if err != nil {
		t.Fatal(err)
	}
	port := 5353
	acc := p.join(t, nodeDomain.Inbound{Protocol: "wireguard", Port: 51820, WireGuardSettings: &nodeDomain.WireGuardSettings{SecretKey: secret, MTU: 1380},
		Hosts: []nodeDomain.Host{{Address: "a.example.com"}, {Address: "b.example.com", Port: &port}}}, personID)
	var hosts []nodeDomain.Host
	if err := p.db.Order("id").Find(&hosts).Error; err != nil {
		t.Fatal(err)
	}
	var files []string
	for i := range hosts {
		n := string(rune('a' + i))
		peer := &wgDomain.WGPeer{SubscriptionID: p.sub.ID, InboundID: acc.InboundID, HostID: &hosts[i].ID, PublicKey: n, PrivateKey: "private-" + n, PresharedKey: "shared-" + n, AssignedIP: "10.8.0." + string(rune('2'+i)), Status: wgDomain.WGPeerStatusActive}
		p.add(t, peer)
		got, err := p.devices.DeviceConfig(context.Background(), p.sub.ID, peer.ID)
		if err != nil {
			t.Fatal(err)
		}
		files = append(files, got.Conf)
	}
	links := p.list(t)
	if len(links) != len(files) {
		t.Fatalf("the list is %q", links)
	}
	for i, link := range links {
		in, err := url.Parse(link)
		if err != nil {
			t.Fatal(err)
		}
		for _, line := range []string{"PrivateKey = " + in.User.Username(), "Endpoint = " + in.Host, "Address = " + in.Query().Get("address"),
			"PublicKey = " + server, "PublicKey = " + in.Query().Get("publickey"), "PresharedKey = " + in.Query().Get("presharedkey"), "MTU = " + in.Query().Get("mtu")} {
			if !strings.Contains(files[i], line+"\n") {
				t.Errorf("%s\nhas %q, its file\n%s", link, line, files[i])
			}
		}
	}
	// No keys where nobody asks for them.
	if page := p.page(); !slices.Equal(page, []string{"", ""}) {
		t.Errorf("their page has %q", page)
	}
}
