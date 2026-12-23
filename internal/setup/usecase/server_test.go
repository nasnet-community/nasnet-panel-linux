package usecase

import (
	"context"
	"errors"
	"fmt"
	"net/netip"
	"net/url"
	"os"
	"path/filepath"
	"reflect"
	"runtime"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	accountDomain "github.com/nasnet-community/nasnet-panel-linux/internal/account/domain"
	auditDomain "github.com/nasnet-community/nasnet-panel-linux/internal/audit/domain"
	coreDomain "github.com/nasnet-community/nasnet-panel-linux/internal/core/domain"
	nodeDomain "github.com/nasnet-community/nasnet-panel-linux/internal/node/domain"
	settingDomain "github.com/nasnet-community/nasnet-panel-linux/internal/setting/domain"
	settingRepo "github.com/nasnet-community/nasnet-panel-linux/internal/setting/repository"
	settingUC "github.com/nasnet-community/nasnet-panel-linux/internal/setting/usecase"
	"github.com/nasnet-community/nasnet-panel-linux/internal/setup/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/setup/system"
	sniDomain "github.com/nasnet-community/nasnet-panel-linux/internal/sni/domain"
	subDomain "github.com/nasnet-community/nasnet-panel-linux/internal/subscription/domain"
	subUsecase "github.com/nasnet-community/nasnet-panel-linux/internal/subscription/usecase"
	wgDomain "github.com/nasnet-community/nasnet-panel-linux/internal/wireguard/domain"
	wgUsecase "github.com/nasnet-community/nasnet-panel-linux/internal/wireguard/usecase"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/acme"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/product"
	productXray "github.com/nasnet-community/nasnet-panel-linux/pkg/product/xray"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/wgkey"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/xray/realitydest"
	"gorm.io/gorm"
)

var testNow = time.Date(2026, 12, 22, 20, 0, 0, 0, time.UTC)

// fakePanel is every part of the panel the setup touches, with one place to
// see what is left behind.
type fakePanel struct {
	mu       sync.Mutex
	inbounds map[uint]*nodeDomain.Inbound
	people   map[uint]*subDomain.Subscription
	reqs     []*subUsecase.ManualSubscriptionRequest
	devices  map[uint]*wgDomain.WGPeer
	accounts []*accountDomain.Account
	certs    map[string]*sniDomain.SNI
	tunnels  fakeTunnels
	tool     system.Tool
	open     []string
	denied   []string          // the owner's own rules
	held     map[string]string // "443/tcp" -> program
	sites    map[string]*realitydest.Report
	probes   int
	answered []string
	tried    []string
	refuse   int    // how many tries of a link fail
	closed   string // a site that hangs up
	offline  bool   // no site can be reached at all
	noCover  bool   // REALITY has no handshake to hand on
	queued   int    // how many times the queue says it's busy
	badLink  func(string) string
	phoneKey string
	settings settingDomain.SettingUsecase
	online   bool
	packets  int64
	counting bool
	log      []string

	nodeIP string
	on     map[uint][]uint // person -> connections

	failInbound, failPerson, failCert, failOpen, failClose, failAnswer, failDevice, failUndo error

	failAdd      string        // the port the firewall takes no rule for
	leaveInbound bool          // a failed start leaves its row behind
	onAdd        func()        // while a connection is being added
	onCert       func()        // while a certificate is being made
	hang         chan struct{} // the answer check, or an undo, that doesn't end
	hangUndo     bool
	asked        chan struct{}

	ops, cutAt int
	cutAfter   bool
}

// op is one change to the server. A power cut there ends the run on the spot,
// right before the change or right after it.
func (f *fakePanel) op(change func()) {
	f.ops++
	if f.ops == f.cutAt && !f.cutAfter {
		runtime.Goexit()
	}
	change()
	if f.ops == f.cutAt {
		runtime.Goexit()
	}
}

// cutRepo counts what is written to the database as well.
type cutRepo struct {
	settingDomain.SettingRepository
	f *fakePanel
}

func (r cutRepo) UpdateMany(ctx context.Context, rows []*settingDomain.Setting) (err error) {
	r.f.op(func() { err = r.SettingRepository.UpdateMany(ctx, rows) })
	return err
}

func (f *fakePanel) did(s string) { f.log = append(f.log, s) }

func (f *fakePanel) LocalNodeID() uint { return 1 }
func (f *fakePanel) GetNode(_ context.Context, id uint) (*nodeDomain.Node, error) {
	return &nodeDomain.Node{ID: id, IP: f.nodeIP, ConnectMode: nodeDomain.ConnectModeLocal}, nil
}
func (f *fakePanel) AddInbound(_ context.Context, in *nodeDomain.Inbound) error {
	f.did("start")
	if f.onAdd != nil {
		f.onAdd()
	}
	if f.failInbound != nil && !f.leaveInbound {
		return f.failInbound
	}
	f.op(func() {
		in.ID = 7
		for id := range f.inbounds {
			in.ID = max(in.ID, id+1)
		}
		f.inbounds[in.ID] = in
	})
	return f.failInbound
}
func (f *fakePanel) DeleteInbound(_ context.Context, id uint) error {
	f.did("undo start")
	if f.hangUndo {
		f.hangUndo = false
		close(f.asked)
		<-f.hang
		runtime.Goexit()
	}
	if f.failUndo != nil {
		return f.failUndo
	}
	for _, on := range f.on {
		if slices.Contains(on, id) {
			return errors.New("people still use it")
		}
	}
	f.op(func() { delete(f.inbounds, id) })
	return nil
}
func (f *fakePanel) GetInbound(_ context.Context, id uint) (*nodeDomain.Inbound, error) {
	if in := f.inbounds[id]; in != nil {
		return in, nil
	}
	return nil, gorm.ErrRecordNotFound
}
func (f *fakePanel) ListInbounds(_ context.Context, node uint) ([]*nodeDomain.Inbound, error) {
	var out []*nodeDomain.Inbound
	for _, in := range f.inbounds {
		if in.NodeID == node {
			out = append(out, in)
		}
	}
	return out, nil
}
func (f *fakePanel) CheckRealityDest(_ context.Context, _ uint, s *nodeDomain.RealitySettings) (*realitydest.Report, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.probes++
	if r := f.sites[s.ServerNames[0]]; r != nil && s.Dest == s.ServerNames[0]+":443" {
		return r, nil
	}
	return nil, errors.New("timeout")
}
func (f *fakePanel) CreateManual(_ context.Context, r *subUsecase.ManualSubscriptionRequest) (*subDomain.Subscription, []string, error) {
	f.did("person")
	if f.failPerson != nil {
		return nil, nil, f.failPerson
	}
	f.reqs = append(f.reqs, r)
	s := &subDomain.Subscription{ID: 21, Label: r.Label, LinkKey: "link-key", IsManual: true, CreatedAt: testNow}
	for id := range f.people {
		s.ID = max(s.ID, id+1)
	}
	f.op(func() { f.people[s.ID] = s })
	f.op(func() { f.on[s.ID] = r.InboundIDs })
	return s, nil, nil
}
func (f *fakePanel) ListAllSubscriptions(_ context.Context, _ string, _, limit int) ([]*subDomain.Subscription, error) {
	var out []*subDomain.Subscription
	for _, s := range f.people {
		out = append(out, s)
	}
	slices.SortFunc(out, func(a, b *subDomain.Subscription) int { return int(b.ID) - int(a.ID) })
	return out[:min(limit, len(out))], nil
}
func (f *fakePanel) GetByID(_ context.Context, id uint) (*subDomain.Subscription, error) {
	if s := f.people[id]; s != nil {
		return s, nil
	}
	return nil, gorm.ErrRecordNotFound
}

// GetSubscriptionConfig links to the saved address, or to this server's own.
func (f *fakePanel) GetSubscriptionConfig(ctx context.Context, key string) (*subUsecase.SubscriptionConfigResult, error) {
	host, _ := f.settings.GetByKey(ctx, settingDomain.PublicAddressKey)
	if host == "" {
		host = "203.0.113.24"
	}
	link := ""
	for _, on := range f.on {
		in := f.inbounds[on[0]]
		d := product.LinkDetail(in, &nodeDomain.Node{Name: "a@b", IP: host})
		d.ConfigID = key
		link, _ = productXray.Link(d, "a@b")
		if in.Protocol == "wireguard" {
			server, _ := wgkey.PublicKey(in.WireGuardSettings.SecretKey)
			q := url.Values{"publickey": {server}, "address": {"10.66.0.2/32"}, "presharedkey": {"psk="}}
			link = fmt.Sprintf("wireguard://%s@%s:%d?%s#a", url.User(f.phoneKey), host, in.Port, q.Encode())
		}
	}
	if f.badLink != nil {
		link = f.badLink(link)
	}
	return &subUsecase.SubscriptionConfigResult{Config: "\n" + link + "\nvless://second"}, nil
}
func (f *fakePanel) TryLink(ctx context.Context, link, site string) error {
	f.tried = append(f.tried, link+" "+site)
	if f.refuse > 0 {
		f.refuse--
		return fmt.Errorf("%s: the server hung up", link)
	}
	return f.Waits(ctx, site)
}
func (f *fakePanel) Waits(_ context.Context, site string) error {
	if f.offline || f.closed == strings.TrimSuffix(site, ":443") {
		return errors.New("connection refused")
	}
	return nil
}
func (f *fakePanel) Queued(context.Context, uint) (bool, error) {
	f.queued--
	return f.queued >= 0, nil
}
func (f *fakePanel) DeleteSubscription(_ context.Context, id uint) error {
	f.did("undo person")
	f.op(func() { delete(f.on, id) })
	f.op(func() { delete(f.people, id) })
	return nil
}
func (f *fakePanel) ListAccountsBySubscription(_ context.Context, id uint) ([]*accountDomain.Account, error) {
	if f.accounts != nil {
		return f.accounts, nil
	}
	var out []*accountDomain.Account
	for _, in := range f.on[id] {
		out = append(out, &accountDomain.Account{InboundID: in, Inbound: f.inbounds[in]})
	}
	return out, nil
}
func (f *fakePanel) CreateDevice(_ context.Context, subID uint, in wgUsecase.CreateDeviceInput) (*wgUsecase.DeviceConfig, error) {
	f.did("device")
	if f.failDevice != nil {
		return nil, f.failDevice
	}
	f.op(func() {
		pub, _ := wgkey.PublicKey(f.phoneKey)
		f.devices[3] = &wgDomain.WGPeer{ID: 3, SubscriptionID: subID, InboundID: in.InboundID, Label: in.Label, PublicKey: pub, PresharedKey: "psk=", AssignedIP: "10.66.0.2"}
	})
	return &wgUsecase.DeviceConfig{Peer: f.devices[3]}, nil
}
func (f *fakePanel) RemoveDevice(_ context.Context, _, id uint) error {
	f.op(func() { delete(f.devices, id) })
	return errors.New("xray can't be told right now")
}
func (f *fakePanel) ListDevices(context.Context, uint) ([]*wgDomain.WGPeer, error) {
	var out []*wgDomain.WGPeer
	for _, d := range f.devices {
		out = append(out, d)
	}
	return out, nil
}
func (f *fakePanel) Detect(context.Context) system.Tool { return f.tool }
func (f *fakePanel) Missing(_ context.Context, tool system.Tool, p system.Port) ([]system.Rule, error) {
	if f.failOpen != nil {
		return nil, f.failOpen
	}
	if tool != system.ToolNone && slices.Contains(f.denied, p.String()) {
		return nil, fmt.Errorf("%s: %w", p, system.ErrDenied)
	}
	if tool == system.ToolNone || slices.Contains(f.open, p.String()) {
		return nil, nil
	}
	return []system.Rule{{Tool: tool, Port: p}}, nil
}
func (f *fakePanel) Add(_ context.Context, r system.Rule) error {
	f.did("open " + r.Port.String())
	if f.failAdd == r.Port.String() {
		return errors.New("/usr/sbin/ufw: iptables-restore failed")
	}
	f.op(func() { f.open = append(f.open, r.Port.String()) })
	return nil
}
func (f *fakePanel) Remove(_ context.Context, r system.Rule) error {
	f.did("undo open " + r.Port.String())
	if f.failClose != nil {
		return f.failClose
	}
	f.op(func() {
		f.open = slices.DeleteFunc(f.open, func(s string) bool { return s == r.Port.String() })
	})
	return nil
}
func (f *fakePanel) Holder(p system.Port) (string, bool) {
	name, ok := f.held[p.String()]
	return name, ok
}
func (f *fakePanel) Answers(ctx context.Context, p system.Port, sni string) error {
	f.answered = append(f.answered, p.String()+" "+sni)
	if f.asked != nil && !f.hangUndo {
		close(f.asked)
		<-ctx.Done()
		return ctx.Err()
	}
	if f.noCover && sni != "" {
		return errors.New("handshake: EOF")
	}
	return f.failAnswer
}
func (f *fakePanel) Packets(context.Context, system.Port) int64 {
	f.counting = true
	return f.packets
}
func (f *fakePanel) Stop()  { f.counting = false }
func (f *fakePanel) Clean() { f.did("clean") }

// fakeTunnels is apart for the same reason as fakeCerts.
type fakeTunnels map[uint]*coreDomain.CoreInbound

func (f fakeTunnels) GetInbound(_ context.Context, id uint) (*coreDomain.CoreInbound, error) {
	if t := f[id]; t != nil {
		return t, nil
	}
	return nil, gorm.ErrRecordNotFound
}
func (f fakeTunnels) ListInbounds(_ context.Context, node uint) ([]*coreDomain.CoreInbound, error) {
	var out []*coreDomain.CoreInbound
	for _, t := range f {
		if t.NodeID == node {
			out = append(out, t)
		}
	}
	return out, nil
}

// fakeCerts is apart: its Delete would clash with the others.
type fakeCerts struct{ f *fakePanel }

func (c fakeCerts) IssueCertHTTP01(_ context.Context, name, domainName string) (*sniDomain.SNI, error) {
	c.f.did("certificate")
	if c.f.onCert != nil {
		c.f.onCert()
	}
	if c.f.failCert != nil {
		return nil, c.f.failCert
	}
	s := &sniDomain.SNI{
		ID: 5, Name: name, Domain: domainName, ExpiresAt: testNow.Add(90 * 24 * time.Hour),
		IsAutoIssued: true, AutoRenew: true, ChallengeType: acme.ChallengeHTTP01,
	}
	c.f.op(func() { c.f.certs[domainName] = s })
	return s, nil
}
func (c fakeCerts) GetByDomain(_ context.Context, d string) (*sniDomain.SNI, error) {
	if s := c.f.certs[d]; s != nil {
		return s, nil
	}
	return nil, gorm.ErrRecordNotFound
}
func (c fakeCerts) List(context.Context) ([]*sniDomain.SNI, error) {
	var out []*sniDomain.SNI
	for _, s := range c.f.certs {
		out = append(out, s)
	}
	return out, nil
}
func (c fakeCerts) RenewCertificate(_ context.Context, id uint) error {
	c.f.did("renew")
	if c.f.failCert != nil {
		return c.f.failCert
	}
	c.f.op(func() {
		for _, s := range c.f.certs {
			if s.ID == id {
				s.ExpiresAt = testNow.Add(90 * 24 * time.Hour)
			}
		}
	})
	return nil
}
func (c fakeCerts) Delete(_ context.Context, id uint) error {
	c.f.did("undo certificate")
	c.f.op(func() {
		for d, s := range c.f.certs {
			if s.ID == id {
				delete(c.f.certs, d)
			}
		}
	})
	return nil
}

func goodSite(name string, bytes int) *realitydest.Report {
	return &realitydest.Report{OK: true, Checks: []realitydest.Check{{ServerName: name, OK: true, ALPN: "h2", FlightBytes: bytes}}}
}

var seeded struct {
	sync.Once
	db []byte
}

// newPanel is the database of a new panel. Seeding it takes long, so it is done
// once and copied.
func newPanel(t *testing.T) []byte {
	t.Helper()
	seeded.Do(func() {
		path := filepath.Join(t.TempDir(), "new.db")
		db := openDB(t, path)
		boot(t, db, nil)
		if s, err := db.DB(); err == nil {
			s.Close()
		}
		var err error
		if seeded.db, err = os.ReadFile(path); err != nil {
			t.Fatal(err)
		}
	})
	return seeded.db
}

func newServer(t *testing.T, role domain.Role) (*ServerSetup, *fakePanel, *auditLog) {
	t.Helper()
	f := &fakePanel{
		inbounds: map[uint]*nodeDomain.Inbound{}, people: map[uint]*subDomain.Subscription{},
		devices: map[uint]*wgDomain.WGPeer{}, certs: map[string]*sniDomain.SNI{}, held: map[string]string{}, tunnels: fakeTunnels{},
		sites: map[string]*realitydest.Report{coverSites[1]: goodSite(coverSites[1], 4000)},
		tool:  system.ToolUFW, nodeIP: "127.0.0.1", on: map[uint][]uint{},
	}
	path := filepath.Join(t.TempDir(), "panel.db")
	if err := os.WriteFile(path, newPanel(t), 0o600); err != nil {
		t.Fatal(err)
	}
	repo := cutRepo{settingRepo.NewSettingRepository(openDB(t, path)), f}
	settings := settingUC.NewSettingUsecase(repo, &settingUC.InitialConfig{})
	key, err := wgkey.GeneratePrivateKey()
	if err != nil {
		t.Fatal(err)
	}
	f.settings, f.phoneKey = settings, key
	log := &auditLog{}
	now := func() time.Time { return testNow }
	state := NewStateService(StateDeps{Repo: repo, Role: role, Audit: log, Now: now})
	addr := NewAddressService(AddressDeps{
		Settings: repo,
		Local:    localIs("203.0.113.24", ""),
		Addrs:    func() []netip.Addr { return []netip.Addr{ip("203.0.113.24")} },
		Proxied:  func(a netip.Addr) bool { return a == ip("104.16.1.1") },
		Resolve: func(_ context.Context, host string) ([]netip.Addr, error) {
			switch host {
			case "vpn.example.com":
				return []netip.Addr{ip("203.0.113.24")}, nil
			case "old.example.com":
				return []netip.Addr{ip("198.51.100.7")}, nil
			case "cdn.example.com":
				return []netip.Addr{ip("104.16.1.1")}, nil
			}
			return nil, errors.New("no such host")
		},
	})
	addr.urls = nil
	s := NewServerSetup(ServerDeps{
		Role: role, State: state, Address: addr, Settings: settings, Repo: repo, BaseURL: "http://127.0.0.1:9761",
		Nodes: f, Tunnels: f.tunnels, Subs: f, Remove: f, Accounts: f, Devices: f, Certs: fakeCerts{f}, Firewall: f, Ports: f, Counter: f,
		TryLink: f.TryLink, Waits: f.Waits, Queued: f.Queued,
		Online: func(string, uint) bool { return f.online }, Now: now,
	})
	s.linkEvery = time.Millisecond
	return s, f, log
}

func request(kind domain.ConnectionType, port int) domain.ServerSetupRequest {
	return domain.ServerSetupRequest{
		Address:    domain.AddressChoice{Kind: "ip", Value: "203.0.113.24"},
		Connection: domain.ConnectionChoice{Type: kind, Port: port},
	}
}

func withDomain(r domain.ServerSetupRequest, name string) domain.ServerSetupRequest {
	r.Address = domain.AddressChoice{Kind: "domain", Value: name}
	return r
}

func apply(t *testing.T, s *ServerSetup, req domain.ServerSetupRequest) domain.ServerRun {
	t.Helper()
	first, _, err := s.Apply(context.Background(), req, admin, "https://192.0.2.9:9761")
	if err != nil {
		t.Fatal(err)
	}
	if first.ID == "" || len(first.Steps) == 0 {
		t.Fatalf("first answer: %+v", first)
	}
	for range 500 {
		if r := s.Run(); r.Phase != domain.PhaseApplying {
			if r.ID != first.ID {
				t.Fatalf("another run answered: %+v", r)
			}
			return r
		}
		time.Sleep(5 * time.Millisecond)
	}
	t.Fatal("the run never ended")
	return domain.ServerRun{}
}

func states(r domain.ServerRun) string {
	var out []string
	for _, s := range r.Steps {
		out = append(out, s.ID+":"+string(s.State))
	}
	return strings.Join(out, " ")
}

func rules(p *domain.ServerPlan) string {
	var out []string
	for _, v := range p.Verdicts {
		if v.Field == "" || v.Message == "" {
			out = append(out, "empty")
		}
		out = append(out, v.Level+" "+v.Field)
	}
	return strings.Join(out, ", ")
}

func TestPlanRecommendsByItself(t *testing.T) {
	s, f, _ := newServer(t, domain.RoleServer)
	p, err := s.Plan(context.Background(), request(domain.TypeVLESSReality, 0))
	if err != nil {
		t.Fatal(err)
	}
	want := &domain.ServerPlan{
		Address:    domain.AddressChoice{Kind: "ip", Value: "203.0.113.24"},
		Person:     domain.Person{Name: "My phone"},
		Connection: domain.PlannedConnection{Type: domain.TypeVLESSReality, Port: 443, Target: coverSites[1], Chosen: true},
		Firewall:   domain.PlannedFirewall{Tool: "ufw", Opens: []string{"443/tcp"}},
		Verdicts:   []domain.Verdict{},
	}
	if !reflect.DeepEqual(p, want) {
		t.Fatalf("%+v\nwant %+v", p, want)
	}
	if len(f.log) != 0 {
		t.Fatalf("planning changed something: %v", f.log)
	}
	// The next question doesn't ask every site again.
	asked := f.probes
	if _, err := s.Plan(context.Background(), request(domain.TypeVLESSReality, 0)); err != nil || f.probes != asked {
		t.Fatalf("asked %d more sites, %v", f.probes-asked, err)
	}
}

func TestPlanPortAndFirewall(t *testing.T) {
	cases := []struct {
		kind  domain.ConnectionType
		held  string
		port  int
		want  int
		opens []string
	}{
		{domain.TypeVLESSReality, "443/tcp", 0, 8443, []string{"8443/tcp"}},
		{domain.TypeVLESSReality, "443/udp", 0, 443, []string{"443/tcp"}},
		{domain.TypeVLESSReality, "", 7443, 7443, []string{"7443/tcp"}},
		{domain.TypeWireGuard, "", 0, 51820, []string{"51820/udp"}},
		{domain.TypeShadowsocks, "8388/udp", 0, 8389, []string{"8389/tcp", "8389/udp"}},
	}
	for _, c := range cases {
		s, f, _ := newServer(t, domain.RoleServer)
		if c.held != "" {
			f.held[c.held] = "nginx"
		}
		p, err := s.Plan(context.Background(), request(c.kind, c.port))
		if err != nil {
			t.Fatal(err)
		}
		if p.Connection.Port != c.want || p.Connection.Chosen != (c.port == 0) || !slices.Equal(p.Firewall.Opens, c.opens) || len(p.Verdicts) > 0 {
			t.Errorf("%s, %q held: %+v", c.kind, c.held, p)
		}
	}

	// A router opens the ports of its connections by itself.
	s, _, _ := newServer(t, domain.RoleRouter)
	p, _ := s.Plan(context.Background(), request(domain.TypeWireGuard, 0))
	if p.Firewall.Tool != "none" || p.Firewall.Opens == nil || len(p.Firewall.Opens) != 0 {
		t.Errorf("router firewall: %+v", p.Firewall)
	}
}

func TestPlanVerdicts(t *testing.T) {
	ipReq := func(v string) domain.ServerSetupRequest {
		r := request(domain.TypeWireGuard, 0)
		r.Address.Value = v
		return r
	}
	person := func(p domain.Person) domain.ServerSetupRequest {
		r := request(domain.TypeWireGuard, 0)
		r.Person = p
		return r
	}
	cases := []struct {
		name string
		req  domain.ServerSetupRequest
		want string
	}{
		{"loopback", ipReq("127.0.0.1"), "reject address.value"},
		{"IPv6", ipReq("2001:db8::1"), "reject address.value"},
		{"private", ipReq("192.168.1.5"), "warn address.value"},
		{"no address", domain.ServerSetupRequest{Connection: domain.ConnectionChoice{Type: domain.TypeWireGuard}}, "reject address.kind"},
		{"domain elsewhere", withDomain(request(domain.TypeWireGuard, 0), "old.example.com"), "reject address.value"},
		{"domain behind a proxy", withDomain(request(domain.TypeWireGuard, 0), "cdn.example.com"), "reject address.value"},
		{"domain not found", withDomain(request(domain.TypeWireGuard, 0), "new.example.com"), "reject address.value"},
		{"not a domain", withDomain(request(domain.TypeWireGuard, 0), "my server"), "reject address.value"},
		{"Hysteria2 without a domain", request(domain.TypeHysteria2, 0), "reject connection.type"},
		{"unknown type", request("ssh", 0), "reject connection.type"},
		{"bad port", request(domain.TypeWireGuard, 70000), "reject connection.port"},
		{"below zero", person(domain.Person{DataLimitBytes: -1, Days: -1}), "reject person.data_limit_bytes, reject person.days"},
		{"long name", person(domain.Person{Name: strings.Repeat("x", 101)}), "reject person.name"},
	}
	for _, c := range cases {
		s, _, _ := newServer(t, domain.RoleServer)
		p, err := s.Plan(context.Background(), c.req)
		if err != nil {
			t.Fatal(err)
		}
		if got := rules(p); got != c.want {
			t.Errorf("%s: %q, want %q", c.name, got, c.want)
		}
	}
}

// A site that breaks the link on reconnect is worse than none.
func TestPlanCoverSites(t *testing.T) {
	s, f, _ := newServer(t, domain.RoleServer)
	noH2, badCert := goodSite("x", 4000), goodSite("x", 4000)
	noH2.Checks[0].ALPN, badCert.Checks[0].CertError = "http/1.1", "expired"
	f.sites = map[string]*realitydest.Report{coverSites[0]: goodSite("x", 8193), coverSites[1]: noH2, coverSites[2]: badCert}
	p, err := s.Plan(context.Background(), request(domain.TypeVLESSReality, 0))
	if err != nil || rules(p) != "reject connection.type" || p.Connection.Target != "" {
		t.Fatalf("%+v, %v", p, err)
	}
	f.sites[coverSites[3]] = goodSite("x", 8192)
	if p, _ = s.Plan(context.Background(), request(domain.TypeVLESSReality, 0)); p.Connection.Target != coverSites[3] || p.Rejected() {
		t.Fatalf("%+v", p)
	}
}

func TestApplyMakesAWorkingConnection(t *testing.T) {
	s, f, log := newServer(t, domain.RoleServer)
	req := request(domain.TypeVLESSReality, 0)
	req.Person = domain.Person{Name: " Sara ", DataLimitBytes: 5 << 30, Days: 30}
	r := apply(t, s, req)
	if r.Phase != domain.PhaseDone || r.Error != nil || states(r) != "keys:ok port:ok start:ok person:ok answer:ok" {
		t.Fatalf("%+v, %+v", r, r.Error)
	}
	want := domain.RunResult{SubscriptionID: 21, UUID: "link-key", Name: "Sara", Link: r.Result.Link,
		SubURL: r.Result.SubURL, Type: domain.TypeVLESSReality, Port: 443}
	if *r.Result != want || !strings.HasSuffix(r.Result.SubURL, ":9761/sub/link-key") {
		t.Fatalf("%+v", *r.Result)
	}
	in := f.inbounds[7]
	if in == nil || in.Port != 443 || in.RealitySettings.Dest != coverSites[1]+":443" || in.RealitySettings.PrivateKey == "" {
		t.Fatalf("connection %+v", in)
	}
	p := f.reqs[0]
	if p.Label != "Sara" || p.DataLimit != 5<<30 || !slices.Equal(p.InboundIDs, []uint{7}) || !p.EndDate.Equal(testNow.AddDate(0, 0, 30)) {
		t.Fatalf("person %+v", p)
	}
	if !slices.Equal(f.open, []string{"443/tcp"}) || !slices.Equal(f.answered, []string{"443/tcp " + coverSites[1]}) || !f.counting {
		t.Fatalf("open %v, answered %v, counting %v", f.open, f.answered, f.counting)
	}
	// The same link is tried, only dialled from here.
	here := strings.Replace(r.Result.Link, "vless://link-key@203.0.113.24:443?", "vless://link-key@127.0.0.1:443?", 1)
	if want := []string{here + " " + coverSites[1] + ":443"}; here == r.Result.Link || !slices.Equal(f.tried, want) {
		t.Fatalf("tried %q, want %q", f.tried, want)
	}
	v, _ := s.d.State.View(context.Background())
	if v.Wizard != domain.WizardDone || v.FinishedAt == nil || v.Setup != "" {
		t.Fatalf("%+v", v)
	}
	if got := log.actions(); !slices.Equal(got, []string{"setup.applied"}) {
		t.Fatalf("audit %v", got)
	}
	// Its own address isn't pinned, so links follow a change of it.
	if v, _ := s.d.Settings.GetByKey(context.Background(), settingDomain.PublicAddressKey); v != "" {
		t.Fatalf("saved address %q", v)
	}
}

func TestSubURLWithoutABaseURL(t *testing.T) {
	s, _, _ := newServer(t, domain.RoleServer)
	s.d.BaseURL = ""
	if r := apply(t, s, request(domain.TypeWireGuard, 0)); r.Result == nil || r.Result.SubURL != "https://192.0.2.9:9761/sub/link-key" {
		t.Fatalf("%+v", r.Result)
	}
}

func TestApplyWithADomain(t *testing.T) {
	ctx := context.Background()
	s, f, _ := newServer(t, domain.RoleServer)
	req := withDomain(request(domain.TypeHysteria2, 0), "VPN.example.com")
	p, _ := s.Plan(ctx, req)
	if !p.Certificate || !slices.Equal(p.Firewall.Opens, []string{"443/udp", "80/tcp"}) || p.Rejected() {
		t.Fatalf("%+v", p)
	}
	r := apply(t, s, req)
	if r.Phase != domain.PhaseDone || states(r) != "keys:ok port:ok certificate:ok start:ok person:ok answer:ok" {
		t.Fatalf("%+v %+v", r, r.Error)
	}
	if tls := f.inbounds[7].TLSSettings; tls.ServerName != "vpn.example.com" || tls.Certificates[0].SNIId != 5 {
		t.Fatalf("%+v", tls)
	}
	if v, _ := s.d.Settings.GetByKey(ctx, settingDomain.PublicAddressKey); v != "vpn.example.com" {
		t.Fatalf("saved address %q", v)
	}
	// The next connection uses the certificate that is there.
	if p, _ := s.Plan(ctx, withDomain(request(domain.TypeHysteria2, 0), "vpn.example.com")); p.Certificate || p.Connection.Port != 8443 {
		t.Fatalf("%+v", p)
	}

	// Another program on port 80 is in the way of a new one.
	s, f, _ = newServer(t, domain.RoleServer)
	f.held["80/tcp"] = "nginx"
	if p, _ := s.Plan(ctx, req); rules(p) != "reject address.value" || !strings.Contains(p.Verdicts[0].Message, "nginx") {
		t.Fatalf("%+v", p.Verdicts)
	}
}

func TestApplyWireGuardAddsTheDevice(t *testing.T) {
	s, f, _ := newServer(t, domain.RoleServer)
	r := apply(t, s, request(domain.TypeWireGuard, 0))
	if r.Phase != domain.PhaseDone || len(f.devices) != 1 || f.devices[3].InboundID != 7 || f.devices[3].Label != "My phone" {
		t.Fatalf("%+v, devices %v", r, f.devices)
	}
}

func TestApplyTakenPortNamesTheProgram(t *testing.T) {
	s, f, _ := newServer(t, domain.RoleServer)
	f.held["443/tcp"] = "nginx"
	r := apply(t, s, request(domain.TypeVLESSReality, 443))
	want := domain.RunError{Step: "port", Message: "Port 443 is already used by another program on this server: nginx.", Holder: "nginx", FreePort: 8443}
	if r.Phase != domain.PhaseFailed || !reflect.DeepEqual(*r.Error, want) || states(r) != "keys:undone port:failed start:next person:next answer:next" {
		t.Fatalf("%+v %+v", r, r.Error)
	}
	// The offered port works at once.
	if r = apply(t, s, request(domain.TypeVLESSReality, r.Error.FreePort)); r.Phase != domain.PhaseDone || r.Result.Port != 8443 {
		t.Fatalf("%+v %+v", r, r.Error)
	}
	// A connection of this panel counts as well, even when it isn't running.
	r = apply(t, s, request(domain.TypeVLESSReality, 8443))
	if r.Error == nil || r.Error.Holder != "VLESS with REALITY" || r.Error.FreePort != 9443 {
		t.Fatalf("%+v", r.Error)
	}
}

// Whatever step fails, the server is as it was.
func TestAFailedStepUndoesTheOnesBefore(t *testing.T) {
	boom := errors.New("secret detail")
	cases := []struct {
		step   string
		break_ func(*fakePanel)
		states string
	}{
		{"port", func(f *fakePanel) { f.failOpen = boom }, "keys:undone port:failed certificate:next start:next person:next answer:next"},
		{"certificate", func(f *fakePanel) { f.failCert = boom }, "keys:undone port:undone certificate:failed start:next person:next answer:next"},
		{"start", func(f *fakePanel) { f.failInbound, f.leaveInbound = boom, true }, "keys:undone port:undone certificate:undone start:failed person:next answer:next"},
		{"start", func(f *fakePanel) { f.failInbound = boom }, "keys:undone port:undone certificate:undone start:failed person:next answer:next"},
		{"person", func(f *fakePanel) { f.failPerson = boom }, "keys:undone port:undone certificate:undone start:undone person:failed answer:next"},
		{"person", func(f *fakePanel) { f.failDevice = boom }, "keys:undone port:undone certificate:undone start:undone person:failed answer:next"},
		{"answer", func(f *fakePanel) { f.failAnswer = boom }, "keys:undone port:undone certificate:undone start:undone person:undone answer:failed"},
	}
	for _, c := range cases {
		s, f, log := newServer(t, domain.RoleServer)
		c.break_(f)
		f.tool = system.ToolNftables
		r := apply(t, s, withDomain(request(domain.TypeWireGuard, 0), "vpn.example.com"))
		if r.Phase != domain.PhaseFailed || r.Error == nil || r.Error.Step != c.step || states(r) != c.states || r.Result != nil {
			t.Errorf("%s: %+v %+v", c.step, r, r.Error)
			continue
		}
		if strings.Contains(r.Error.Message, "secret") || r.Error.Message == "" {
			t.Errorf("%s: message %q", c.step, r.Error.Message)
		}
		if len(f.inbounds)+len(f.people)+len(f.devices)+len(f.certs)+len(f.open) > 0 {
			t.Errorf("%s left behind: %v %v %v %v %v", c.step, f.inbounds, f.people, f.devices, f.certs, f.open)
		}
		ctx := context.Background()
		if v, _ := s.d.Settings.GetByKey(ctx, settingDomain.PublicAddressKey); v != "" {
			t.Errorf("%s left the address %q", c.step, v)
		}
		if l, err := s.readLedger(ctx); err != nil || l.Run != nil || len(l.Ports) > 0 {
			t.Errorf("%s left something on record: %+v, %v", c.step, l, err)
		}
		if v, _ := s.d.State.View(ctx); v.Wizard != domain.WizardNotStarted || len(log.entries) > 0 {
			t.Errorf("%s: wizard %q, audit %v", c.step, v.Wizard, log.actions())
		}
	}
}

func TestApplyKeepsARuleThatWasThere(t *testing.T) {
	s, f, _ := newServer(t, domain.RoleServer)
	f.open, f.failAnswer = []string{"443/tcp"}, errors.New("silence")
	if r := apply(t, s, request(domain.TypeVLESSReality, 0)); r.Phase != domain.PhaseFailed || !slices.Equal(f.open, []string{"443/tcp"}) {
		t.Fatalf("%+v, open %v", r, f.open)
	}
}

func TestApplyRefusals(t *testing.T) {
	s, f, _ := newServer(t, domain.RoleServer)
	_, plan, err := s.Apply(context.Background(), request(domain.TypeHysteria2, 0), admin, "https://192.0.2.9:9761")
	if !errors.Is(err, domain.ErrRejected) || !plan.Rejected() || s.Run().Phase != domain.PhaseIdle || len(f.log) > 0 {
		t.Fatalf("%v, %+v, %v", err, plan, f.log)
	}
	s.run.Phase = domain.PhaseApplying
	if _, _, err := s.Apply(context.Background(), request(domain.TypeWireGuard, 0), admin, "https://192.0.2.9:9761"); !errors.Is(err, domain.ErrRunning) {
		t.Fatalf("a second apply: %v", err)
	}
}

// On a router the wizard is about its lines; a VPN connection doesn't end it.
func TestApplyOnARouterLeavesTheWizard(t *testing.T) {
	s, f, _ := newServer(t, domain.RoleRouter)
	if r := apply(t, s, request(domain.TypeWireGuard, 0)); r.Phase != domain.PhaseDone || len(f.open) > 0 {
		t.Fatalf("%+v, open %v", r, f.open)
	}
	if v, _ := s.d.State.View(context.Background()); v.Wizard != domain.WizardNotStarted {
		t.Fatalf("wizard %q", v.Wizard)
	}
}

func TestStartOpensNftablesPortsAgain(t *testing.T) {
	s, f, _ := newServer(t, domain.RoleServer)
	f.tool = system.ToolNftables
	apply(t, s, request(domain.TypeWireGuard, 0))
	err := s.changeLedger(context.Background(), func(l *ledger) {
		l.Ports = append(l.Ports, system.Rule{Tool: system.ToolNftables, Port: system.Port{Number: 9999, Proto: "tcp"}})
	})
	if err != nil {
		t.Fatal(err)
	}
	f.open = nil // a reboot
	s.reopenPorts(context.Background())
	if !slices.Equal(f.open, []string{"51820/udp"}) {
		t.Fatalf("open %v; 9999 has no connection any more", f.open)
	}
	// ufw keeps its own rules.
	f.tool, f.open = system.ToolUFW, nil
	if s.reopenPorts(context.Background()); len(f.open) > 0 {
		t.Fatalf("open %v", f.open)
	}
}

func TestFirstPhone(t *testing.T) {
	ctx := context.Background()
	s, f, _ := newServer(t, domain.RoleServer)
	if _, err := s.First(ctx, 21); !errors.Is(err, domain.ErrNoSuchPerson) {
		t.Fatalf("err = %v", err)
	}
	apply(t, s, request(domain.TypeVLESSReality, 0))
	f.accounts = []*accountDomain.Account{{Email: "one@test", Inbound: f.inbounds[7]}}
	now := testNow.Add(40 * time.Second)
	s.d.Now = func() time.Time { return now }
	first := func() domain.FirstPhone {
		t.Helper()
		out, err := s.First(ctx, 21)
		if err != nil {
			t.Fatal(err)
		}
		return out
	}

	if got, want := first(), (domain.FirstPhone{SecondsWaiting: 40}); got != want {
		t.Fatalf("silence: %+v", got)
	}
	f.packets = 12
	if got, want := first(), (domain.FirstPhone{PortReached: true, Packets: 12, SecondsWaiting: 40}); got != want {
		t.Fatalf("a wrong code: %+v", got)
	}
	f.packets = -1
	if got, want := first(), (domain.FirstPhone{Packets: -1, SecondsWaiting: 40}); got != want {
		t.Fatalf("can't count: %+v", got)
	}

	f.packets, f.online = 30, true
	got := first()
	if !got.Connected || !got.PortReached || got.At == nil || *got.At != "2026-12-22T20:00:40Z" || got.Packets != 30 || got.SecondsWaiting != 40 {
		t.Fatalf("connected: %+v", got)
	}
	if f.counting {
		t.Fatal("the counter is still there")
	}
	// Later answers keep the moment and don't start counting again.
	f.online, f.packets, now = false, 0, now.Add(time.Hour)
	f.people[21].DataUsed = 2048
	if got := first(); *got.At != "2026-12-22T20:00:40Z" || got.Packets != 30 || got.Bytes != 2048 || !got.Connected || f.counting {
		t.Fatalf("later: %+v, counting %v", got, f.counting)
	}
}

func TestFirstPhoneOnWireGuard(t *testing.T) {
	s, f, _ := newServer(t, domain.RoleServer)
	apply(t, s, request(domain.TypeWireGuard, 0))
	seen := testNow.Add(5 * time.Second)
	f.accounts = []*accountDomain.Account{{Email: "one@test", Inbound: f.inbounds[7]}}
	s.d.Now = func() time.Time { return testNow.Add(20 * time.Second) }
	if got, _ := s.First(context.Background(), 21); got.Connected {
		t.Fatalf("%+v", got)
	}
	f.devices[3].LastSeen = &seen
	if got, _ := s.First(context.Background(), 21); !got.Connected || *got.At != "2026-12-22T20:00:05Z" || got.SecondsWaiting != 5 {
		t.Fatalf("%+v", got)
	}
}

type whoLog struct {
	auditDomain.AuditLogUsecase
	who []string
}

func (w *whoLog) Log(ctx context.Context, e *auditDomain.AuditLog) {
	w.who = append(w.who, e.Action+" by "+auditDomain.ActorFrom(ctx).Name)
}

func TestWhatTheSetupSavesIsTheirs(t *testing.T) {
	s, f, _ := newServer(t, domain.RoleServer)
	log := &whoLog{}
	s.d.Settings.(interface {
		SetAuditUsecase(auditDomain.AuditLogUsecase)
	}).SetAuditUsecase(log)
	if r := apply(t, s, everything()); r.Phase != domain.PhaseDone {
		t.Fatalf("%+v", r.Error)
	}
	if want := []string{"settings.update by admin"}; !slices.Equal(log.who, want) {
		t.Errorf("%v, want %v", log.who, want)
	}
	// Taking it back is the panel's own doing.
	log.who, f.failAnswer = nil, errors.New("silence")
	req := everything()
	req.Address = domain.AddressChoice{Kind: "ip", Value: "203.0.113.24"}
	if r := apply(t, s, req); r.Phase != domain.PhaseFailed {
		t.Fatalf("%+v", r)
	}
	if want := []string{"settings.update by admin", "settings.update by "}; !slices.Equal(log.who, want) {
		t.Errorf("%v, want %v", log.who, want)
	}
}
