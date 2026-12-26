package usecase

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net/netip"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/glebarez/sqlite"
	"github.com/nasnet-community/nasnet-panel-linux/internal/network/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/network/repository"
	"github.com/nasnet-community/nasnet-panel-linux/internal/network/system"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/events"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/logger"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/nft"
	"gorm.io/gorm"
	gormlogger "gorm.io/gorm/logger"
)

const (
	homePSK = "correct horse battery"
	starPSK = "dish password 99"
)

// pickyNft refuses what the real one refuses.
type pickyNft struct{ nft.FakeApplier }

func (p *pickyNft) Apply(ctx context.Context, ruleset string) error {
	if strings.Contains(ruleset, "{  }") {
		return errors.New("nft: syntax error, unexpected '}'")
	}
	return p.FakeApplier.Apply(ctx, ruleset)
}

// setupBox is a router with real storage and fake programs.
type setupBox struct {
	forward *system.DNSForward
	t       *testing.T
	dir     string
	uc      *networkUsecase
	db      *gorm.DB
	deps    Deps
	be      *system.FakeBackend
	wg      *system.FakeWGDevice
	api     *fakeNasNetAPI
	sta     *system.FakeStationClient
	lines   *system.FakeLineKernel
	home    *homeLink
	marks   *fakeMarker
	ids     map[string]uint
	events  events.Subscriber
}

// homeLink is lan0 the way networkd moves it: the new address comes a while
// after the file, and until then the old one stays.
type homeLink struct {
	*system.FakeBackend
	files, kernel string
	mu            sync.Mutex
	takes         time.Duration
	want, have    string
	since         time.Time
}

func (h *homeLink) Addrs(ctx context.Context) ([]system.Addr, error) {
	addrs, err := h.FakeBackend.Addrs(ctx)
	body, _ := os.ReadFile(filepath.Join(h.files, "30-nasnet-lan.network"))
	_, after, ok := strings.Cut(string(body), "\nAddress=")
	if !ok {
		return addrs, err
	}
	cidr, _, _ := strings.Cut(after, "\n")
	h.mu.Lock()
	defer h.mu.Unlock()
	if cidr != h.want {
		h.want, h.since = cidr, time.Now()
	}
	if h.have != h.want && time.Since(h.since) >= h.takes {
		h.have = h.want
		_ = os.WriteFile(h.kernel, []byte(h.have+"\n"), 0o644)
	}
	for i := range addrs {
		if addrs[i].IfName == "lan0" && h.have != "" {
			addrs[i].CIDR = h.have
		}
	}
	return addrs, err
}

type fakeMarker struct {
	mu    sync.Mutex
	kinds []string
	err   error
}

func (m *fakeMarker) MarkApplied(_ context.Context, kind string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.err != nil {
		return m.err
	}
	m.kinds = append(m.kinds, kind)
	return nil
}

func (m *fakeMarker) got() []string {
	m.mu.Lock()
	defer m.mu.Unlock()
	return slices.Clone(m.kinds)
}

// lineProber answers per port.
type lineProber struct {
	mu   sync.Mutex
	dead map[string]bool
}

func (p *lineProber) ProbeTarget(_ context.Context, ifName string, _ uint32, t ProbeTarget) ProbeResult {
	p.mu.Lock()
	defer p.mu.Unlock()
	return ProbeResult{Target: t, OK: !p.dead[ifName], RTT: 23 * time.Millisecond}
}

func (b *setupBox) program(name, body string) {
	b.t.Helper()
	text := "#!/bin/sh\necho \"" + name + " $*\" >> \"" + b.dir + "/calls\"\n" + body + "\n"
	if err := os.WriteFile(filepath.Join(b.dir, "bin", name), []byte(text), 0o755); err != nil {
		b.t.Fatal(err)
	}
}

func (b *setupBox) calls() string {
	c, _ := os.ReadFile(filepath.Join(b.dir, "calls"))
	return string(c)
}

func (b *setupBox) running(unit string) bool {
	_, err := os.Stat(filepath.Join(b.dir, "units", unit))
	return err == nil
}

const systemctlBody = `for last; do :; done
case "$1" in
  is-active) [ -f "$UNITS/$last" ] ;;
  start|restart) [ ! -f "$UNITS/$2.broken" ] && : > "$UNITS/$2" ;;
  stop) /bin/rm -f "$UNITS/$2" ;;
  list-unit-files) echo "dnsmasq.service enabled" ;;
esac`

func newSetupBox(t *testing.T) *setupBox {
	t.Helper()
	b := &setupBox{t: t, dir: t.TempDir(), ids: map[string]uint{}, marks: &fakeMarker{},
		wg: &system.FakeWGDevice{}, api: &fakeNasNetAPI{acc: testAccount("10.9.0.77/32")},
		sta: system.NewFakeStationClient(), be: system.NewFakeBackend(), lines: system.NewFakeLineKernel()}
	for _, d := range []string{"bin", "units", "iwd", "hostapd", "dnsmasq.d", "default"} {
		if err := os.MkdirAll(filepath.Join(b.dir, d), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	t.Setenv("PATH", filepath.Join(b.dir, "bin"))
	b.program("systemctl", "UNITS=\""+b.dir+"/units\"\n"+systemctlBody)
	b.program("iw", `if [ "$2" = set ]; then echo "country $3:" > "`+b.dir+`/reg"; else read l < "`+b.dir+`/reg"; echo "$l"; fi`)
	for _, name := range []string{"networkctl", "hostapd", "iwd", "dnsmasq"} {
		b.program(name, "exit 0")
	}
	if err := os.WriteFile(filepath.Join(b.dir, "reg"), []byte("country 00:\n"), 0o644); err != nil {
		t.Fatal(err)
	}

	db, err := gorm.Open(sqlite.Open(filepath.Join(b.dir, "box.db")+"?_pragma=busy_timeout(5000)&_pragma=journal_mode(WAL)&_pragma=secure_delete(1)"),
		&gorm.Config{Logger: gormlogger.Default.LogMode(gormlogger.Silent)})
	if err != nil {
		t.Fatal(err)
	}
	if err := db.AutoMigrate(&domain.NetworkInterface{}, &domain.WANGroup{}, &domain.WANGroupMember{},
		&domain.LANConfig{}, &domain.WifiConfig{}, &domain.WifiNetwork{}, &domain.VPNProfile{}, &domain.NasNetVPN{},
		&domain.ApplyRecord{}, &domain.PortForward{}); err != nil {
		t.Fatal(err)
	}
	b.db = db
	for _, r := range []domain.NetworkInterface{
		{IfName: "home0", Source: "eth_onboard", Healthy: true},
		{IfName: "star0", Source: "eth_pci", Healthy: true},
		{IfName: "lan1", Source: "eth_pci"},
		{IfName: "lan2", Source: "eth_usb"},
		{IfName: "wlan0", Source: "wifi_pci", PhyName: "phy0", Healthy: true},
		{IfName: "wlan1", Source: "wifi_usb", PhyName: "phy1", Healthy: true},
	} {
		r.Key, r.KeyKind, r.Present, r.Role = "key-"+r.IfName, "permaddr", true, domain.RoleUnassigned
		if err := db.Create(&r).Error; err != nil {
			t.Fatal(err)
		}
		b.ids[r.IfName] = r.ID
	}
	b.be.LinkNames = []string{"home0", "star0", "lan1", "lan2", "wlan0", "wlan1", "lan0"}
	b.be.AddrList = []system.Addr{
		{IfName: "home0", CIDR: "192.168.1.34/24"}, {IfName: "star0", CIDR: "100.64.0.5/24"},
		{IfName: "wlan0", CIDR: "100.65.0.5/24"}, {IfName: "lan0", CIDR: "10.77.0.1/24"},
	}

	paths := testPaths(t)
	paths.HostapdDir, paths.IWDDir = filepath.Join(b.dir, "hostapd"), filepath.Join(b.dir, "iwd")
	paths.IWDDropIn = filepath.Join(b.dir, "iwd.service.d", "10-nasnet.conf")
	paths.HostapdDefaults = filepath.Join(b.dir, "default", "hostapd")
	paths.DNSMasqConf = filepath.Join(b.dir, "dnsmasq.d", "nasnet-lan.conf")
	paths.DNSDir, paths.DNSUnit = filepath.Join(b.dir, "dns"), filepath.Join(b.dir, "system", "nasnet-dns.service")
	paths.NamesDir, paths.NamesUnit = filepath.Join(b.dir, "names"), filepath.Join(b.dir, "run", "nasnet-names@.service")
	b.home = &homeLink{FakeBackend: b.be, files: paths.NetworkdDir, kernel: filepath.Join(b.dir, "lan0")}
	bus := events.NewEventBus()
	b.events = bus.Subscribe("test")
	b.deps = Deps{
		IfRepo: repository.NewInterfaceRepository(db), GroupRepo: repository.NewGroupRepository(db),
		ApplyRepo: repository.NewApplyRepository(db), LANRepo: repository.NewLANRepository(db),
		WifiRepo: repository.NewWifiRepository(db), WifiNetworks: repository.NewWifiNetworkRepository(db), VPNRepo: repository.NewVPNRepository(db),
		NasNetRepo: repository.NewNasNetRepository(db), PFRepo: repository.NewPortForwardRepository(db),
		NasNetDeviceID: func() (string, error) { return testDeviceID, nil }, NasNetAPI: b.api,
		WG: b.wg, Backend: b.home, Nft: nft.NewManager(&pickyNft{}), Paths: paths, RouterMode: true,
		DoH: hostDoH{"vpn1.example.com": "192.0.2.1", "vpn2.example.com": "192.0.2.2",
			"vpn3.example.com": "192.0.2.3", "own.example.net": "192.0.2.9"},
		Prober: &lineProber{dead: map[string]bool{}}, Station: b.sta, EventBus: bus, SetupState: b.marks,
		RadioProber: &system.FakeRadioProber{Caps: []system.RadioCaps{testRadio("phy0"), testRadio("phy1")}},
		PanelPort:   9761,
		PanelURL:    func(host string) string { return "https://" + host + ":9761/secret" },
		Lines:       b.lines,
	}
	for name := range b.ids {
		b.lines.Lines[name] = &system.FakeLine{}
	}
	b.forward = b.listening()
	b.uc = b.start()
	return b
}

func testRadio(phy string) system.RadioCaps {
	return system.RadioCaps{Phy: phy, SupportsAP: true, SupportsSTA: true,
		Bands: map[system.Band][]system.Channel{system.Band2G: {{Number: 6, FreqMHz: 2437}}}}
}

// start is the panel process: called again, it is the panel after a restart.
func (b *setupBox) start() *networkUsecase {
	u := NewNetworkUsecase(b.deps).(*networkUsecase)
	u.dnsmasq.ConfPath, u.hostapd.DefaultsPath = b.deps.Paths.DNSMasqConf, b.deps.Paths.HostapdDefaults
	u.reconfigureWAN = func(context.Context, string) error { return nil }
	u.dns.forward = b.forward
	u.setup.times = setupTimes{check: 5 * time.Millisecond, lineGrace: 150 * time.Millisecond,
		checkFor: 5 * time.Second, vpnGrace: time.Minute, vpnRetry: 10 * time.Millisecond}
	b.t.Cleanup(func() {
		u.stopSetupChecks()
		if done := u.setup.done; done != nil {
			<-done
		}
		u.setup.checks.Wait()
	})
	return u
}

func (b *setupBox) request() domain.SetupRequest {
	return domain.SetupRequest{RequestID: "req-1", Setup: domain.SetupTwoLines,
		Domestic: &domain.SetupLine{InterfaceID: b.ids["home0"], Label: "Home fiber"},
		Starlink: &domain.SetupLine{InterfaceID: b.ids["star0"], Label: "Starlink"},
		Home:     domain.SetupHome{InterfaceIDs: []uint{b.ids["lan1"], b.ids["lan2"]}, CIDR: "10.77.0.1/24"},
		Wifi:     &domain.SetupWifi{InterfaceID: b.ids["wlan0"], SSID: "Lamp post", PSK: homePSK},
		VPN:      domain.SetupVPN{Source: domain.VPNSourceNasNet},
		Caller:   atHome,
	}
}

// Where the browser is: on the home network, or on the modem's side of the router.
var (
	atHome = domain.Caller{Peer: "10.77.0.120", Local: "10.77.0.1", Host: "10.77.0.1:9761"}
	onLine = domain.Caller{Peer: "192.168.1.20", Local: "192.168.1.34", Host: "192.168.1.34:9761"}
)

func (b *setupBox) apply(req domain.SetupRequest) *domain.SetupRun {
	b.t.Helper()
	vs, run, err := b.uc.ApplySetup(context.Background(), req)
	if err != nil || run == nil {
		b.t.Fatalf("apply: %+v %v", vs, err)
	}
	return run
}

func (b *setupBox) run() *domain.SetupRun {
	b.t.Helper()
	run, err := b.uc.SetupRun(context.Background())
	if err != nil {
		b.t.Fatal(err)
	}
	return run
}

// until waits for the run to look right, and shows it when it never does.
func (b *setupBox) until(what string, ok func(*domain.SetupRun) bool) *domain.SetupRun {
	b.t.Helper()
	deadline := time.Now().Add(8 * time.Second)
	for {
		run := b.run()
		if ok(run) {
			return run
		}
		if time.Now().After(deadline) {
			text, _ := json.MarshalIndent(run, "", "  ")
			b.t.Fatalf("never got to %q:\n%s\n%s", what, text, b.calls())
		}
		time.Sleep(3 * time.Millisecond)
	}
}

func inPhase(p domain.SetupPhase) func(*domain.SetupRun) bool {
	return func(r *domain.SetupRun) bool { return r.Phase == p }
}

func stepOf(r *domain.SetupRun, id domain.SetupStepID) domain.SetupStep {
	for _, s := range r.Steps {
		if s.ID == id {
			return s
		}
	}
	return domain.SetupStep{}
}

func (b *setupBox) row(name string) domain.NetworkInterface {
	b.t.Helper()
	var r domain.NetworkInterface
	if err := b.db.First(&r, b.ids[name]).Error; err != nil {
		b.t.Fatal(err)
	}
	return r
}

func (b *setupBox) enabledVPNs() []string {
	b.t.Helper()
	rows, err := b.deps.VPNRepo.Enabled(context.Background())
	if err != nil {
		b.t.Fatal(err)
	}
	names := []string{}
	for _, r := range rows {
		names = append(names, r.Name)
	}
	return names
}

func (b *setupBox) wifiRow(name string) domain.WifiConfig {
	b.t.Helper()
	c, err := b.deps.WifiRepo.GetByInterface(context.Background(), b.ids[name])
	if err != nil {
		b.t.Fatal(err)
	}
	return *c
}

// vpnOn waits until the named VPN is on and the work on it is over.
func (b *setupBox) vpnOn(name string) *domain.SetupRun {
	b.t.Helper()
	return b.until(name+" on", func(r *domain.SetupRun) bool {
		st, err := b.deps.NasNetRepo.Get(context.Background())
		return err == nil && !st.EnableWhenReady && b.uc.savedSetupNow().TurnOn == 0 &&
			r.Phase == domain.SetupWaiting && slices.Equal(b.enabledVPNs(), []string{name})
	})
}

func (b *setupBox) handshake() {
	b.wg.State("nasnet-wg0").Stat.LastHandshake = time.Now()
}

func ownVPN(endpoint string) string {
	return "[Interface]\nPrivateKey = " + tPriv + "\nAddress = 10.8.0.2/32\n\n[Peer]\nPublicKey = " + tPub +
		"\nAllowedIPs = 0.0.0.0/0\nEndpoint = " + endpoint + "\n"
}

// timer is the rollback process: it shares nothing with the panel but the disk.
func (b *setupBox) timer(at time.Time) (bool, error) {
	d := Deps{Backend: b.deps.Backend, Nft: b.deps.Nft, Paths: b.deps.Paths, IfRepo: b.deps.IfRepo, LANRepo: b.deps.LANRepo,
		VPNRepo: b.deps.VPNRepo, WifiRepo: b.deps.WifiRepo, WifiNetworks: b.deps.WifiNetworks, NasNetRepo: b.deps.NasNetRepo, DNSRepo: b.deps.DNSRepo, WG: b.deps.WG, Links: b.deps.Links}
	a := &system.Applier{Snap: NewSnapshotter(d), Repo: b.deps.ApplyRepo, Paths: b.deps.Paths,
		Reload: func(context.Context) error { return nil }, Now: func() time.Time { return at }}
	// The real one comes again in ten seconds when the panel has the network.
	var did bool
	err := whenFree(context.Background(), func() (err error) {
		did, err = a.Rollback(context.Background(), true)
		return err
	})
	return did, err
}

func TestSetup_TwoLinesAllInOneChange(t *testing.T) {
	b := newSetupBox(t)
	began := time.Now()
	answer := b.apply(b.request())
	if answer.Phase != domain.SetupApplying || answer.ConfirmToken == "" || answer.Setup != domain.SetupTwoLines {
		t.Fatalf("answer = %+v", answer)
	}
	if want := []string{"https://10.77.0.1:9761/secret"}; !slices.Equal(answer.PanelURLs, want) || answer.AddressChanges {
		t.Errorf("urls %v changes %v, want %v and no change", answer.PanelURLs, answer.AddressChanges, want)
	}

	run := b.vpnOn(domain.NasNetProfileName)
	if run.VPN.State != domain.SetupVPNConnecting {
		t.Errorf("vpn before a handshake: %+v", run.VPN)
	}
	for name, want := range map[string]domain.InterfaceRole{"home0": domain.RoleWAN, "star0": domain.RoleWAN,
		"lan1": domain.RoleLAN, "lan2": domain.RoleLANMember, "wlan0": domain.RoleLANMember, "wlan1": domain.RoleUnassigned} {
		if got := b.row(name).Role; got != want {
			t.Errorf("%s is %s, want %s", name, got, want)
		}
	}
	if b.row("home0").Slot != domain.SlotDomestic || b.row("star0").Slot != domain.SlotSecondary || b.row("home0").Label != "Home fiber" {
		t.Errorf("lines: %+v %+v", b.row("home0"), b.row("star0"))
	}
	lan, _ := b.deps.LANRepo.Get(context.Background())
	if !lan.Enabled || lan.CIDR != "10.77.0.1/24" || lan.DHCPRangeLow != "10.77.0.100" || lan.DHCPRangeHigh != "10.77.0.200" {
		t.Errorf("home network: %+v", lan)
	}
	if ap := b.wifiRow("wlan0"); !ap.Enabled || ap.Mode != "ap" || ap.SSID != "Lamp post" || ap.PSK != homePSK || ap.CountryCode == "" {
		t.Errorf("home Wi-Fi: mode %s name %q country %q on %v", ap.Mode, ap.SSID, ap.CountryCode, ap.Enabled)
	}
	if !b.running("hostapd") || !b.running("dnsmasq") {
		t.Errorf("not everything runs:\n%s", b.calls())
	}

	m, err := system.ReadMarker(b.deps.Paths)
	if err != nil || m == nil || m.PlanID != run.PlanID {
		t.Fatalf("marker %+v %v", m, err)
	}
	if left := time.Until(time.Unix(m.DeadlineUnix, 0)); left < 170*time.Second || left > 181*time.Second || time.Since(began) > 9*time.Second {
		t.Errorf("window = %v, want 180s from the end of the work", left)
	}
	if run.DeadlineUnix == nil || *run.DeadlineUnix != m.DeadlineUnix {
		t.Errorf("the page counts to %v, the timer to %d", run.DeadlineUnix, m.DeadlineUnix)
	}

	b.handshake()
	run = b.until("every line up", func(r *domain.SetupRun) bool {
		return stepOf(r, domain.StepDomestic).State == domain.StepOK && stepOf(r, domain.StepStarlink).State == domain.StepOK
	})
	if ms := stepOf(run, domain.StepStarlink).LatencyMs; ms == nil || *ms != 23 {
		t.Errorf("latency = %v", ms)
	}
	for _, id := range []domain.SetupStepID{domain.StepVPN, domain.StepHome, domain.StepWifi} {
		if stepOf(run, id).State != domain.StepOK {
			t.Errorf("%s = %+v", id, stepOf(run, id))
		}
	}
	if stepOf(run, domain.StepPage).State != domain.StepWaiting || run.VPN.State != domain.SetupVPNConnected {
		t.Errorf("page %+v vpn %+v", stepOf(run, domain.StepPage), run.VPN)
	}
	if len(b.marks.got()) != 0 {
		t.Error("noted as set up before anyone kept it")
	}

	if err := b.uc.ConfirmSetup(context.Background(), run.PlanID+1); !errors.Is(err, domain.ErrNothingWaiting) {
		t.Errorf("another plan was kept: %v", err)
	}
	if err := b.uc.ConfirmSetup(context.Background(), run.PlanID); err != nil {
		t.Fatal(err)
	}
	if err := b.uc.ConfirmSetup(context.Background(), run.PlanID); err != nil {
		t.Errorf("a second click failed: %v", err)
	}
	run = b.run()
	if run.Phase != domain.SetupKept || run.ConfirmToken != "" || run.DeadlineUnix != nil || stepOf(run, domain.StepPage).State != domain.StepOK {
		t.Errorf("kept run = %+v", run)
	}
	if got := b.marks.got(); !slices.Equal(got, []string{"two_lines"}) {
		t.Errorf("marked %v", got)
	}
	st, err := b.uc.State(context.Background())
	if err != nil || st.Setup != domain.SetupTwoLines {
		t.Errorf("state says %q (%v)", st.Setup, err)
	}
	if _, err := b.uc.UndoSetup(context.Background()); !errors.Is(err, domain.ErrNothingWaiting) {
		t.Errorf("a kept setup was undone: %v", err)
	}
}

// Everything is undone by a process that knows only the disk.
func TestSetup_TheTimerAlonePutsEverythingBack(t *testing.T) {
	b := newSetupBox(t)
	ctx := context.Background()
	// The router before: another home, an own VPN and a Wi-Fi.
	old := b.request()
	old.RequestID, old.Setup, old.Domestic = "req-0", domain.SetupStarlinkOnly, nil
	old.Starlink = &domain.SetupLine{InterfaceID: b.ids["lan2"], Label: "Old dish"}
	old.Home = domain.SetupHome{InterfaceIDs: []uint{b.ids["home0"]}, CIDR: "10.50.0.1/24"}
	old.Wifi = &domain.SetupWifi{InterfaceID: b.ids["wlan1"], SSID: "Old name", PSK: "old password"}
	old.VPN = domain.SetupVPN{Source: domain.VPNSourceOwn, Text: ownVPN("192.0.2.50:51820"), Name: "Office"}
	b.be.AddrList = append(b.be.AddrList, system.Addr{IfName: "lan2", CIDR: "100.66.0.5/24"})
	b.apply(old)
	b.vpnOn("Office")
	if err := b.uc.ConfirmSetup(ctx, 0); err != nil {
		t.Fatal(err)
	}
	type world struct {
		Rows     []domain.InterfaceIntent
		Labels   map[string]string
		LAN      domain.LANConfig
		Wifi     map[string]string
		VPNs, On []string
		NasNet   domain.NasNetVPN
		Units    map[string]bool
		Country  string
		Files    map[string]string
		Rules    int
		Marks    map[string]uint32
	}
	look := func() world {
		w := world{Labels: map[string]string{}, Wifi: map[string]string{}, Units: map[string]bool{}, Files: map[string]string{}, Marks: map[string]uint32{}}
		w.Rows, _ = repository.CaptureInterfaceIntent(ctx, b.db)
		for name := range b.ids {
			w.Labels[name] = b.row(name).Label
		}
		lan, _ := b.deps.LANRepo.Get(ctx)
		w.LAN = domain.LANConfig{CIDR: lan.CIDR, DHCPRangeLow: lan.DHCPRangeLow, DHCPRangeHigh: lan.DHCPRangeHigh, Enabled: lan.Enabled,
			PanelHomeOnly: lan.PanelHomeOnly}
		cfgs, _ := b.deps.WifiRepo.List(ctx)
		for _, c := range cfgs {
			on := "off"
			if c.Enabled {
				on = "on"
			}
			w.Wifi[c.SSID] = c.Mode + " " + on + " " + c.PSK + " " + c.CountryCode
		}
		all, _ := b.deps.VPNRepo.List(ctx)
		for _, p := range all {
			w.VPNs = append(w.VPNs, p.Name)
		}
		w.On = b.enabledVPNs()
		st, _ := b.deps.NasNetRepo.Get(ctx)
		w.NasNet = domain.NasNetVPN{Wanted: st.Wanted, Status: st.Status, ProfileID: st.ProfileID, EnableWhenReady: st.EnableWhenReady}
		for _, unit := range []string{"hostapd", "iwd", "dnsmasq"} {
			w.Units[unit] = b.running(unit)
		}
		reg, _ := os.ReadFile(filepath.Join(b.dir, "reg"))
		w.Country = string(reg)
		for _, dir := range []string{b.deps.Paths.NetworkdDir, b.deps.Paths.HostapdDir, filepath.Dir(b.deps.Paths.DNSMasqConf), b.deps.Paths.NamesDir, b.deps.Paths.SysctlDir} {
			entries, _ := os.ReadDir(dir)
			for _, e := range entries {
				body, _ := os.ReadFile(filepath.Join(dir, e.Name()))
				w.Files[e.Name()] = string(body)
			}
		}
		w.Rules = len(b.be.Rules)
		for name, s := range b.wg.Devices {
			w.Marks[name] = s.Applied.FirewallMark
		}
		return w
	}
	before := look()

	next := b.request()
	next.Setup, next.Starlink = domain.SetupDomesticOnly, nil
	next.Domestic.WAN = &domain.WANConfig{Method: domain.MethodStatic, StaticAddress: "192.168.1.40/24",
		StaticGateway: "192.168.1.1", DNSMode: "custom", DNSServers: []string{"192.168.1.1"}}
	next.Wifi.SSID = "Garden"
	b.apply(next)
	b.vpnOn(domain.NasNetProfileName)
	if changed := look(); reflectEqual(before, changed) {
		t.Fatal("the second setup changed nothing, so this proves nothing")
	}
	if did, err := b.timer(time.Now().Add(100 * time.Second)); did || err != nil {
		t.Fatalf("undone after 100 s: %v %v", did, err)
	}
	// The panel is dead from here on.
	b.uc.stopSetupChecks()
	did, err := b.timer(time.Now().Add(185 * time.Second))
	if err != nil || !did {
		t.Fatalf("timer: %v %v", did, err)
	}
	after := look()
	was, _ := json.MarshalIndent(before, "", " ")
	is, _ := json.MarshalIndent(after, "", " ")
	if string(was) != string(is) {
		t.Errorf("not all back.\nbefore %s\nafter %s", was, is)
	}

	run := b.run()
	if run.Phase != domain.SetupRolledBack || run.UndoReason != domain.UndoNotOpened || stepOf(run, domain.StepPage).State != domain.StepFailed {
		t.Errorf("run = %s %s", run.Phase, run.UndoReason)
	}
	if got := b.marks.got(); !slices.Equal(got, []string{"starlink_only"}) {
		t.Errorf("marked %v", got)
	}
}

func reflectEqual(a, b any) bool {
	x, _ := json.Marshal(a)
	y, _ := json.Marshal(b)
	return bytes.Equal(x, y)
}

func TestSetup_ASlowOrMissingNasNetNeverHoldsUpTheHome(t *testing.T) {
	b := newSetupBox(t)
	ctx := context.Background()
	hold := make(chan struct{})
	b.api.during = func(NasNetLine) { <-hold }
	b.api.err = errors.New("no way out")
	b.apply(b.request())
	run := b.until("home and Wi-Fi up while NasNet is asked", func(r *domain.SetupRun) bool {
		return r.Phase == domain.SetupWaiting && r.VPN.State == domain.SetupVPNGetting
	})
	if stepOf(run, domain.StepHome).State != domain.StepOK || stepOf(run, domain.StepWifi).State != domain.StepOK {
		t.Fatalf("steps = %+v", run.Steps)
	}
	if err := b.uc.ConfirmSetup(ctx, run.PlanID); err != nil {
		t.Fatalf("couldn't keep a setup that waits for its VPN: %v", err)
	}
	close(hold)
	run = b.until("a failed VPN on a kept setup", func(r *domain.SetupRun) bool { return r.VPN.State == domain.SetupVPNFailed })
	if run.Phase != domain.SetupKept || run.VPN.NextTryUnix == nil || run.VPN.Error == "" || stepOf(run, domain.StepVPN).State != domain.StepFailed {
		t.Fatalf("vpn = %+v, phase %s", run.VPN, run.Phase)
	}

	// Later it comes, and nobody has to turn it on.
	b.api.during, b.api.err = nil, nil
	loop, stop := context.WithCancel(ctx)
	defer stop()
	now := time.Now().Add(-time.Second)
	if err := b.db.Model(&domain.NasNetVPN{}).Where("1 = 1").Update("next_try_at", &now).Error; err != nil {
		t.Fatal(err)
	}
	b.uc.StartNasNetLoop(loop)
	b.uc.kickNasNet()
	b.until("the VPN on", func(*domain.SetupRun) bool { return len(b.enabledVPNs()) == 1 })
	b.until("the wish used up", func(*domain.SetupRun) bool {
		st, _ := b.deps.NasNetRepo.Get(ctx)
		return !st.EnableWhenReady
	})
}

// The setup turns the VPN on by itself, and the first server's name may be gone.
func TestSetup_TurnsNasNetOnWithTheLoginOfTheServerItFinds(t *testing.T) {
	b := newSetupBox(t)
	b.deps.DoH = hostDoH{"vpn2.example.com": "192.0.2.2"}
	b.uc = b.start()
	b.apply(b.request())
	b.vpnOn(domain.NasNetProfileName)
	want := b.api.acc.WireGuard[1]
	got := b.wg.State("nasnet-wg0").Applied
	if got.Endpoint.String() != "192.0.2.2:51820" || got.Address.String() != "10.9.1.77/32" ||
		got.PrivateKey != want.PrivateKey || got.PeerPublicKey != want.PublicKey || got.PresharedKey != want.PresharedKey {
		t.Errorf("on %s as %s, want all of the second server's login", got.Endpoint, got.Address)
	}
}

func TestSetup_NothingSecretLeavesTheRouter(t *testing.T) {
	b := newSetupBox(t)
	ctx := context.Background()
	var logs bytes.Buffer
	log := logger.GetLogger()
	was := log.Out
	log.SetOutput(&logs)
	defer log.SetOutput(was)

	req := b.request()
	req.Starlink = &domain.SetupLine{InterfaceID: b.ids["wlan1"], Label: "Starlink", Join: &domain.SetupJoin{SSID: "STARLINK", PSK: starPSK}}
	req.VPN = domain.SetupVPN{Source: domain.VPNSourceOwn, Text: ownVPN("own.example.net:51820"), Name: "Office"}
	b.be.AddrList = append(b.be.AddrList, system.Addr{IfName: "wlan1", CIDR: "100.70.0.5/24"})

	// The worst case: an error text that repeats all of it.
	b.uc.reconfigureWAN = func(context.Context, string) error {
		return errors.New("bad: " + homePSK + " " + starPSK + " " + tPriv)
	}
	plan, err := b.uc.PlanSetup(ctx, req)
	if err != nil {
		t.Fatal(err)
	}
	answer := b.apply(req)
	b.until("undone", inPhase(domain.SetupRolledBack))
	b.uc.reconfigureWAN = func(context.Context, string) error { return nil }
	req.RequestID = "req-2"
	second := b.apply(req)
	run := b.vpnOn("Office")
	token := run.ConfirmToken
	if token == "" || token != second.ConfirmToken || token == answer.ConfirmToken {
		t.Fatalf("tokens: %q %q %q", answer.ConfirmToken, second.ConfirmToken, token)
	}

	look := map[string]string{"log": logs.String()}
	add := func(name string, v any) {
		text, err := json.Marshal(v)
		if err != nil {
			t.Fatal(err)
		}
		look[name] = string(text)
	}
	add("plan", plan)
	var recs []domain.ApplyRecord
	b.db.Find(&recs)
	add("apply records", recs)
	run.ConfirmToken = ""
	add("run", run)
	st, _ := b.uc.State(ctx)
	add("state", st)
	cur, err := b.uc.CurrentSetup(ctx)
	if err != nil {
		t.Fatal(err)
	}
	add("current", cur)
	for len(b.events) > 0 {
		e := <-b.events
		text, _ := json.Marshal(e)
		look["events"] += string(text)
	}
	for _, f := range []string{"setup-run.json", "net-pending.json"} {
		body, err := os.ReadFile(filepath.Join(b.deps.Paths.StateDir, f))
		if err != nil {
			t.Fatal(err)
		}
		look[f] = string(body)
	}
	for where, text := range look {
		for name, secret := range map[string]string{"home password": homePSK, "Starlink password": starPSK,
			"private key": tPriv, "token": token, "first token": answer.ConfirmToken} {
			if strings.Contains(text, secret) {
				t.Errorf("the %s is in the %s", name, where)
			}
		}
	}
	if !strings.Contains(look["apply records"], "***") || look["events"] == "" || look["log"] == "" {
		t.Error("the test looked at nothing")
	}
	info, err := os.Stat(filepath.Join(b.deps.Paths.StateDir, "setup-run.json"))
	if err != nil || info.Mode().Perm() != 0o600 {
		t.Errorf("run file mode %v %v", info.Mode(), err)
	}
}

func TestSetup_AFailedStepUndoesAllOfIt(t *testing.T) {
	b := newSetupBox(t)
	if err := os.WriteFile(filepath.Join(b.dir, "units", "hostapd.broken"), nil, 0o644); err != nil {
		t.Fatal(err)
	}
	b.apply(b.request())
	run := b.until("undone", inPhase(domain.SetupRolledBack))
	if run.UndoReason != domain.UndoStepFailed || run.Error == nil || run.Error.Step != domain.StepWifi || run.Error.Message == "" {
		t.Fatalf("run = %+v error %+v", run, run.Error)
	}
	if stepOf(run, domain.StepWifi).State != domain.StepFailed || stepOf(run, domain.StepHome).State != domain.StepOK {
		t.Errorf("steps = %+v", run.Steps)
	}
	for name := range b.ids {
		if r := b.row(name); r.Role != domain.RoleUnassigned || r.Label != "" {
			t.Errorf("%s kept %s %q", name, r.Role, r.Label)
		}
	}
	if m, _ := system.ReadMarker(b.deps.Paths); m != nil {
		t.Errorf("still armed: %+v", m)
	}
	st, _ := b.deps.NasNetRepo.Get(context.Background())
	if st.Wanted || st.EnableWhenReady {
		t.Errorf("a VPN is still being asked for: %+v", st)
	}
	if run.ConfirmToken != "" || len(b.marks.got()) != 0 {
		t.Error("an undone setup counts as done")
	}
}

func TestSetup_UndoneByHandWhileItWorks(t *testing.T) {
	b := newSetupBox(t)
	reached := make(chan struct{})
	var once sync.Once
	b.uc.reconfigureWAN = func(ctx context.Context, _ string) error {
		once.Do(func() { close(reached) })
		<-ctx.Done()
		return ctx.Err()
	}
	b.apply(b.request())
	<-reached
	if _, _, err := b.uc.ApplySetup(context.Background(), domain.SetupRequest{RequestID: "other"}); !errors.Is(err, domain.ErrSetupRunning) {
		t.Fatalf("two at once: %v", err)
	}
	if _, run, err := b.uc.ApplySetup(context.Background(), b.request()); err != nil || run == nil || run.Phase != domain.SetupApplying {
		t.Fatalf("the same request again: %+v %v", run, err)
	}
	run, err := b.uc.UndoSetup(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if run.Phase != domain.SetupRolledBack || run.UndoReason != domain.UndoByHand || run.Error != nil {
		t.Fatalf("run = %+v", run)
	}
	if b.row("home0").Role != domain.RoleUnassigned {
		t.Error("the ports kept their new roles")
	}
}

func TestSetup_UndoneByHandWhileItWaits(t *testing.T) {
	b := newSetupBox(t)
	b.apply(b.request())
	b.until("waiting", inPhase(domain.SetupWaiting))
	if _, _, err := b.uc.ApplySetup(context.Background(), domain.SetupRequest{RequestID: "other"}); !errors.Is(err, domain.ErrChangeWaiting) {
		t.Fatalf("a second change on top: %v", err)
	}
	run, err := b.uc.UndoSetup(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if run.Phase != domain.SetupRolledBack || run.UndoReason != domain.UndoByHand || b.row("home0").Role != domain.RoleUnassigned {
		t.Fatalf("run = %+v", run)
	}
	time.Sleep(50 * time.Millisecond)
	if on := b.enabledVPNs(); len(on) != 0 {
		t.Errorf("the VPN came on after the undo: %v", on)
	}
	if all, _ := b.deps.VPNRepo.List(context.Background()); len(all) != 0 {
		t.Errorf("the VPN fetched for it is still stored: %d", len(all))
	}
	// And a new one can start.
	again := b.request()
	again.RequestID = "req-2"
	b.apply(again)
	b.until("waiting again", inPhase(domain.SetupWaiting))
}

func TestConfirmByToken(t *testing.T) {
	b := newSetupBox(t)
	ctx := context.Background()
	if err := b.uc.ConfirmByToken(ctx, "x"); !errors.Is(err, domain.ErrNothingWaiting) {
		t.Fatalf("nothing waits: %v", err)
	}
	answer := b.apply(b.request())
	b.until("waiting", inPhase(domain.SetupWaiting))
	for _, wrong := range []string{"", "x", answer.ConfirmToken + "x", tokenHash(answer.ConfirmToken)} {
		if err := b.uc.ConfirmByToken(ctx, wrong); !errors.Is(err, domain.ErrWrongToken) {
			t.Fatalf("%q: %v", wrong, err)
		}
	}
	// A restart loses the clear text, not the promise.
	b.uc.stopSetupChecks()
	b.uc = b.start()
	if run := b.run(); run.Phase != domain.SetupWaiting || run.ConfirmToken != "" {
		t.Fatalf("after a restart: %s, token known: %v", run.Phase, run.ConfirmToken != "")
	}
	if err := b.uc.ConfirmByToken(ctx, answer.ConfirmToken); err != nil {
		t.Fatal(err)
	}
	if run := b.run(); run.Phase != domain.SetupKept || !slices.Equal(b.marks.got(), []string{"two_lines"}) {
		t.Fatalf("run %s marks %v", run.Phase, b.marks.got())
	}
	if err := b.uc.ConfirmByToken(ctx, answer.ConfirmToken); !errors.Is(err, domain.ErrNothingWaiting) {
		t.Fatalf("the token worked twice: %v", err)
	}
}

func TestSetup_TooLateToKeep(t *testing.T) {
	b := newSetupBox(t)
	ctx := context.Background()
	answer := b.apply(b.request())
	b.vpnOn(domain.NasNetProfileName)
	m, err := system.ReadMarker(b.deps.Paths)
	if err != nil {
		t.Fatal(err)
	}
	m.DeadlineUnix, m.DeadlineUpMs = time.Now().Add(-time.Second).Unix(), 0
	if err := system.WriteMarker(b.deps.Paths, *m); err != nil {
		t.Fatal(err)
	}
	if err := b.uc.ConfirmSetup(ctx, m.PlanID); !errors.Is(err, domain.ErrNothingWaiting) {
		t.Errorf("by plan: %v", err)
	}
	if err := b.uc.ConfirmByToken(ctx, answer.ConfirmToken); !errors.Is(err, domain.ErrNothingWaiting) {
		t.Errorf("by token: %v", err)
	}
}

// Someone else's change has no token, so this page can't keep it.
func TestConfirmByToken_OnlyForASetup(t *testing.T) {
	b := newSetupBox(t)
	if _, err := b.uc.applier.Apply(context.Background(), system.Plan{}, false); err != nil {
		t.Fatal(err)
	}
	if err := b.uc.ConfirmByToken(context.Background(), ""); !errors.Is(err, domain.ErrNothingWaiting) {
		t.Fatalf("err = %v", err)
	}
	if _, _, err := b.uc.ApplySetup(context.Background(), b.request()); !errors.Is(err, domain.ErrChangeWaiting) {
		t.Fatalf("a setup on top of another change: %v", err)
	}
}

func TestSetup_KeptFromTheNetworkPageCountsToo(t *testing.T) {
	b := newSetupBox(t)
	b.marks.err = errors.New("disk full")
	b.apply(b.request())
	b.until("waiting", inPhase(domain.SetupWaiting))
	if err := b.uc.Confirm(context.Background(), 0); err != nil {
		t.Fatal(err)
	}
	if run := b.run(); run.Phase != domain.SetupKept {
		t.Fatalf("phase = %s", run.Phase)
	}
	b.marks.mu.Lock()
	b.marks.err = nil
	b.marks.mu.Unlock()
	b.uc.markSetup(context.Background())
	b.uc.markSetup(context.Background())
	if got := b.marks.got(); !slices.Equal(got, []string{"two_lines"}) {
		t.Fatalf("marked %v, want once, after the note failed first", got)
	}
}

func TestSetup_APanelThatStopsInTheMiddleUndoesItFirst(t *testing.T) {
	b := newSetupBox(t)
	panel, stop := context.WithCancel(context.Background())
	defer stop()
	working := make(chan struct{})
	b.uc.StartSetupWatch(panel)
	for {
		b.uc.setup.mu.Lock()
		ready := b.uc.setup.base != nil
		b.uc.setup.mu.Unlock()
		if ready {
			break
		}
		time.Sleep(time.Millisecond)
	}
	var once sync.Once
	b.uc.reconfigureWAN = func(ctx context.Context, _ string) error {
		once.Do(func() { close(working) })
		<-ctx.Done()
		return ctx.Err()
	}
	b.apply(b.request())
	<-working
	stop()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := b.uc.StopSetup(ctx); err != nil {
		t.Fatal(err)
	}
	// The database closes now, so all of it has to be done.
	if b.row("home0").Role != domain.RoleUnassigned || b.row("lan1").Role != domain.RoleUnassigned {
		t.Error("half a setup is left")
	}
	if m, err := system.ReadMarker(b.deps.Paths); m != nil || err != nil {
		t.Errorf("marker %+v %v", m, err)
	}
	run := b.run()
	if run.Phase != domain.SetupRolledBack || run.Error == nil || !strings.Contains(run.Error.Message, "restarted in the middle") {
		t.Errorf("run = %s, %+v", run.Phase, run.Error)
	}
}

func TestSetup_APanelThatDiedInTheMiddleUndoesItOnStart(t *testing.T) {
	b := newSetupBox(t)
	stuck := make(chan struct{})
	release := make(chan struct{})
	b.uc.reconfigureWAN = func(context.Context, string) error {
		select {
		case stuck <- struct{}{}:
			<-release
		default:
		}
		return nil
	}
	b.apply(b.request())
	<-stuck
	// The state a kill leaves behind: the marker, the snapshot and half the work.
	dir := t.TempDir()
	copyDir(t, b.deps.Paths.StateDir, dir)
	rows, _ := repository.CaptureInterfaceIntent(context.Background(), b.db)
	close(release)
	b.until("waiting", inPhase(domain.SetupWaiting))
	if err := b.uc.StopSetup(context.Background()); err != nil { // or it writes over the copy
		t.Fatal(err)
	}
	copyDir(t, dir, b.deps.Paths.StateDir)
	if err := repository.RestoreInterfaceIntent(context.Background(), b.db, rows); err != nil {
		t.Fatal(err)
	}

	b.uc = b.start()
	ctx, stop := context.WithCancel(context.Background())
	defer stop()
	b.uc.StartSetupWatch(ctx)
	run := b.until("undone after the restart", inPhase(domain.SetupRolledBack))
	if run.UndoReason != domain.UndoStepFailed || run.Error == nil {
		t.Errorf("run = %+v", run)
	}
	if b.row("home0").Role != domain.RoleUnassigned {
		t.Error("half a setup survived the restart")
	}
}

func copyDir(t *testing.T, from, to string) {
	t.Helper()
	entries, err := os.ReadDir(from)
	if err != nil {
		t.Fatal(err)
	}
	for _, e := range entries {
		body, err := os.ReadFile(filepath.Join(from, e.Name()))
		if err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(to, e.Name()), body, 0o600); err != nil {
			t.Fatal(err)
		}
	}
}

func TestSetup_YourOwnVPNSwapsNasNetOutAndUndoBringsItBack(t *testing.T) {
	b := newSetupBox(t)
	ctx := context.Background()
	b.apply(b.request())
	b.vpnOn(domain.NasNetProfileName)
	if err := b.uc.ConfirmSetup(ctx, 0); err != nil {
		t.Fatal(err)
	}
	req := b.request()
	req.RequestID, req.Wifi.PSK = "req-2", ""
	req.VPN = domain.SetupVPN{Source: domain.VPNSourceOwn, Text: ownVPN("own.example.net:51820")}
	// Its name can't be looked up at first.
	b.uc.DoH = &lateDoH{fails: 2, to: "192.0.2.9"}
	b.apply(req)
	b.vpnOn("My VPN")
	if ap := b.wifiRow("wlan0"); ap.PSK != homePSK {
		t.Error("an empty password didn't keep the stored one")
	}
	if got := b.wg.State("nasnet-wg0").Applied.Endpoint.String(); got != "192.0.2.9:51820" {
		t.Errorf("endpoint = %s", got)
	}
	if _, err := b.uc.UndoSetup(ctx); err != nil {
		t.Fatal(err)
	}
	if on := b.enabledVPNs(); !slices.Equal(on, []string{domain.NasNetProfileName}) {
		t.Errorf("on after the undo: %v", on)
	}
	all, _ := b.deps.VPNRepo.List(ctx)
	if len(all) != 1 {
		t.Errorf("%d VPNs stored after the undo, want the one from before", len(all))
	}
}

type lateDoH struct {
	mu    sync.Mutex
	fails int
	to    string
}

func (l *lateDoH) Resolve(_ context.Context, host string) (addr netip.Addr, err error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.fails > 0 {
		l.fails--
		return addr, errors.New("no answer")
	}
	return hostDoH{host: l.to}.Resolve(context.Background(), host)
}

func TestSetup_StarlinkOverWifiIsJoinedAndTheOldHomeIsFreed(t *testing.T) {
	b := newSetupBox(t)
	b.db.Model(&domain.NetworkInterface{}).Where("id = ?", b.ids["home0"]).Updates(map[string]any{"role": domain.RoleWAN, "slot": domain.SlotDomestic2})
	b.db.Model(&domain.NetworkInterface{}).Where("id = ?", b.ids["lan2"]).Updates(map[string]any{"role": domain.RoleLAN})
	_ = b.be.RouteReplace(context.Background(), system.Route{Table: 211, Dest: "default", OifName: "home0", Gateway: "192.168.1.1"})
	if err := os.WriteFile(filepath.Join(b.dir, "units", "iwd"), nil, 0o644); err != nil {
		t.Fatal(err)
	}
	req := b.request()
	req.Setup, req.Domestic = domain.SetupStarlinkOnly, nil
	req.Starlink = &domain.SetupLine{InterfaceID: b.ids["wlan1"], Label: "Dish", Join: &domain.SetupJoin{SSID: "STARLINK"}}
	req.Home.InterfaceIDs = []uint{b.ids["lan1"]}
	b.be.AddrList = append(b.be.AddrList, system.Addr{IfName: "wlan1", CIDR: "100.70.0.5/24"})

	plan, err := b.uc.PlanSetup(context.Background(), req)
	if err != nil {
		t.Fatal(err)
	}
	var said []string
	for _, v := range plan.Verdicts {
		said = append(said, string(v.Level)+": "+v.Message)
	}
	for _, want := range []string{"warn: home0 stops being an internet line.", "warn: lan2 stops being part of the home network."} {
		if !slices.Contains(said, want) {
			t.Errorf("plan doesn't say %q: %q", want, said)
		}
	}
	b.apply(req)
	b.until("waiting", inPhase(domain.SetupWaiting))
	if b.sta.Connected["wlan1"] != "STARLINK" {
		t.Errorf("joined %v", b.sta.Connected)
	}
	for name, want := range map[string]domain.InterfaceRole{"home0": domain.RoleUnassigned, "lan2": domain.RoleUnassigned, "lan1": domain.RoleLAN, "wlan1": domain.RoleWAN} {
		if got := b.row(name).Role; got != want {
			t.Errorf("%s = %s, want %s", name, got, want)
		}
	}
	if left, _ := b.be.RouteList(context.Background(), 211); len(left) != 0 {
		t.Errorf("a freed line kept its route: %+v", left)
	}
	// hostapd can't have the card while iwd holds it.
	calls := b.calls()
	stop, start := strings.Index(calls, "systemctl stop iwd"), strings.Index(calls, "systemctl restart hostapd")
	if stop < 0 || start < 0 || stop > start || !b.running("iwd") {
		t.Errorf("iwd stopped at %d, hostapd started at %d, iwd runs: %v\n%s", stop, start, b.running("iwd"), calls)
	}
}

func TestSetup_ALineWithoutInternetIsSaidNotUndone(t *testing.T) {
	b := newSetupBox(t)
	b.uc.Prober.(*lineProber).dead["star0"] = true
	b.apply(b.request())
	run := b.until("Starlink failed", func(r *domain.SetupRun) bool { return stepOf(r, domain.StepStarlink).State == domain.StepFailed })
	if run.Phase != domain.SetupWaiting || stepOf(run, domain.StepStarlink).Detail == "" {
		t.Fatalf("run = %+v", run)
	}
	p := b.uc.Prober.(*lineProber)
	p.mu.Lock()
	p.dead["star0"] = false
	p.mu.Unlock()
	b.until("Starlink back", func(r *domain.SetupRun) bool { return stepOf(r, domain.StepStarlink).State == domain.StepOK })
}

func TestCurrentSetup_CanBeSentBackAsItIs(t *testing.T) {
	b := newSetupBox(t)
	ctx := context.Background()
	empty, err := b.uc.CurrentSetup(ctx)
	if err != nil || empty.Setup != domain.SetupNone || empty.Home.CIDR != "10.77.0.1/24" || empty.Home.InterfaceIDs == nil {
		t.Fatalf("a new router: %+v %v", empty, err)
	}
	req := b.request()
	req.Starlink = &domain.SetupLine{InterfaceID: b.ids["wlan1"], Label: "Starlink", Join: &domain.SetupJoin{SSID: "STARLINK", PSK: starPSK}}
	req.VPN = domain.SetupVPN{Source: domain.VPNSourceOwn, Text: ownVPN("192.0.2.50:51820"), Name: "Office"}
	b.be.AddrList = append(b.be.AddrList, system.Addr{IfName: "wlan1", CIDR: "100.70.0.5/24"})
	b.apply(req)
	b.vpnOn("Office")
	if err := b.uc.ConfirmSetup(ctx, 0); err != nil {
		t.Fatal(err)
	}

	cur, err := b.uc.CurrentSetup(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if cur.Setup != domain.SetupTwoLines || cur.Starlink.Join.SSID != "STARLINK" || cur.Starlink.Join.PSK != "" || cur.Wifi.PSK != "" ||
		cur.VPN.Source != domain.VPNSourceOwn || cur.VPN.Text != "" || cur.VPN.Name != "Office" || cur.Domestic.Label != "Home fiber" ||
		!slices.Equal(cur.Home.InterfaceIDs, []uint{b.ids["lan1"], b.ids["lan2"]}) {
		t.Fatalf("current = %+v %+v", cur, cur.Starlink)
	}
	calls := len(b.calls())
	cur.RequestID, cur.Caller = "again", b.request().Caller
	view, err := b.uc.PlanSetup(ctx, *cur)
	if err != nil || domain.Rejected(view.Verdicts) || view.VPN == nil || view.VPN.Name != "Office" {
		t.Fatalf("plan of the current setup: %+v %v", view, err)
	}
	if now := b.calls()[calls:]; strings.Contains(now, "start") || strings.Contains(now, "reload") || strings.Contains(now, "set") {
		t.Errorf("a plan did something:\n%s", now)
	}
	b.apply(*cur)
	b.until("waiting", inPhase(domain.SetupWaiting))
	if b.wifiRow("wlan0").PSK != homePSK || b.wifiRow("wlan1").PSK != starPSK || !slices.Equal(b.enabledVPNs(), []string{"Office"}) {
		t.Error("running it again lost a password or the VPN")
	}
}
