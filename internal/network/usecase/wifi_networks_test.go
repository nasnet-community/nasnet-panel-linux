package usecase

import (
	"context"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/nasnet-community/nasnet-panel-linux/internal/network/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/network/system"
)

const guestPSK = "for the guests"

// wifiHome is a router that is set up, with a home Wi-Fi on two cards that can send
// this many networks each.
func wifiHome(t *testing.T, names int) *setupBox {
	t.Helper()
	b := newSetupBox(t)
	b.dualBandCards(true)
	for i := range b.deps.RadioProber.(*system.FakeRadioProber).Caps {
		b.deps.RadioProber.(*system.FakeRadioProber).Caps[i].MaxAPInterfaces = names
	}
	req := b.request()
	req.Wifi.BothBands = true
	b.apply(req)
	b.vpnOn(domain.NasNetProfileName)
	if err := b.uc.ConfirmSetup(context.Background(), 0); err != nil {
		t.Fatal(err)
	}
	return b
}

func (b *setupBox) wifiConf(name string) string {
	body, _ := os.ReadFile(filepath.Join(b.deps.Paths.HostapdDir, name))
	return string(body)
}

func (b *setupBox) keepWifi() {
	b.t.Helper()
	m, err := system.ReadMarker(b.deps.Paths)
	if err != nil || m == nil {
		b.t.Fatalf("nothing to keep: %v", err)
	}
	if err := b.uc.Confirm(context.Background(), m.PlanID); err != nil {
		b.t.Fatal(err)
	}
}

func (b *setupBox) save(n domain.WifiNetwork) string {
	b.t.Helper()
	vs, view, err := b.uc.SaveWifiNetwork(context.Background(), n)
	if err != nil {
		b.t.Fatal(err)
	}
	if view == nil {
		return vs[len(vs)-1].Rule
	}
	return ""
}

func TestWifiNetworks_AddedKeptChangedAndUndone(t *testing.T) {
	b := wifiHome(t, 4)
	ctx := context.Background()
	guests := domain.WifiNetwork{SSID: "Guests", PSK: guestPSK, Band: "both", Route: domain.WifiVPN, Enabled: true}
	if rule := b.save(guests); rule != "" {
		t.Fatal(rule)
	}
	first, second := system.ExtraIfName(b.ids["wlan0"], 1), system.ExtraIfName(b.ids["wlan1"], 1)
	for file, name := range map[string]string{"nasnet-ap.conf": first, "nasnet-ap-2.conf": second} {
		if c := b.wifiConf(file); !strings.Contains(c, "bss="+name+"\n") || !strings.Contains(c, "ssid=Guests\n") || !strings.Contains(c, "ssid=Lamp post\n") {
			t.Errorf("%s:\n%s", file, c)
		}
	}
	if r := b.deps.Nft.Snapshot().WifiRoutes; r == nil || !slices.Equal(r.VPNPorts, []string{first, second}) || r.VPNDNS != DefaultForeignDNS {
		t.Errorf("routes = %+v", r)
	}
	b.keepWifi()

	// Without a new password the old one stays
	if rule := b.save(domain.WifiNetwork{ID: 1, SSID: "Visitors", Band: "5g", Route: domain.WifiSplit, Enabled: true}); rule != "" {
		t.Fatal(rule)
	}
	if pw, err := b.uc.WifiNetworkPassword(ctx, 1); err != nil || pw.SSID != "Visitors" || pw.PSK != guestPSK {
		t.Errorf("password = %+v, %v", pw, err)
	}
	if strings.Contains(b.wifiConf("nasnet-ap.conf"), "bss=") || !strings.Contains(b.wifiConf("nasnet-ap-2.conf"), "ssid=Visitors") {
		t.Error("5 GHz only, but the files say otherwise")
	}
	if b.deps.Nft.Snapshot().WifiRoutes != nil {
		t.Error("the marks stayed for a network that follows the home")
	}
	if did, err := b.timer(time.Now().Add(95 * time.Second)); err != nil || !did {
		t.Fatalf("timer: %v %v", did, err)
	}
	nets, _ := b.deps.WifiNetworks.List(ctx)
	if len(nets) != 1 || nets[0].ID != 1 || nets[0].SSID != "Guests" || nets[0].PSK != guestPSK || nets[0].Route != domain.WifiVPN {
		t.Fatalf("after the undo: %+v", nets)
	}
	if !strings.Contains(b.wifiConf("nasnet-ap.conf"), "bss="+first) || !b.running("hostapd") {
		t.Error("the undo didn't bring the files back")
	}

	b.uc = b.start()
	if _, err := b.uc.DeleteWifiNetwork(ctx, 1); err != nil {
		t.Fatal(err)
	}
	if nets, _ = b.deps.WifiNetworks.List(ctx); len(nets) != 0 || strings.Contains(b.wifiConf("nasnet-ap.conf"), "bss=") {
		t.Errorf("still there: %+v", nets)
	}
}

func TestWifiNetworks_WhatIsRefused(t *testing.T) {
	b := wifiHome(t, 2)
	ok := domain.WifiNetwork{SSID: "Guests", PSK: guestPSK, Band: "both", Route: domain.WifiSplit, Enabled: true}
	with := func(change func(*domain.WifiNetwork)) domain.WifiNetwork { n := ok; change(&n); return n }
	for name, c := range map[string]struct {
		net  domain.WifiNetwork
		rule string
	}{
		"the home's name":    {with(func(n *domain.WifiNetwork) { n.SSID = "Lamp post" }), "WIFI_taken"},
		"a name that tells":  {with(func(n *domain.WifiNetwork) { n.SSID = "Nas-guests" }), "WIFI_name"},
		"no password":        {with(func(n *domain.WifiNetwork) { n.PSK = "" }), "V39"},
		"an unknown band":    {with(func(n *domain.WifiNetwork) { n.Band = "6g" }), "V40"},
		"an unknown way out": {with(func(n *domain.WifiNetwork) { n.Route = "starlink" }), "WIFI_route"},
	} {
		if got := b.save(c.net); got != c.rule {
			t.Errorf("%s: %q, want %s", name, got, c.rule)
		}
	}
	if got := b.save(ok); got != "" {
		t.Fatal(got)
	}
	b.keepWifi()
	if got := b.save(with(func(n *domain.WifiNetwork) { n.SSID = "Cameras" })); got != "WIFI_room" {
		t.Errorf("a third name on cards for two: %q", got)
	}
	// One that is off needs no room
	if got := b.save(with(func(n *domain.WifiNetwork) { n.SSID, n.Enabled = "Cameras", false })); got != "" {
		t.Errorf("one that is off: %q", got)
	}
	b.keepWifi()
	if _, _, err := b.uc.SaveWifiNetwork(context.Background(), domain.WifiNetwork{ID: 99, SSID: "x", PSK: guestPSK, Band: "both", Route: "split"}); err == nil {
		t.Error("changed a network that isn't there")
	}
	// The home can't take the name of an added network either
	vs, view, err := b.uc.EnableAP(context.Background(), domain.WifiConfig{InterfaceID: b.ids["wlan0"], SSID: "Guests", BothBands: true})
	if err != nil || view != nil || vs[len(vs)-1].Rule != "WIFI_taken" {
		t.Errorf("two networks with one name: %+v, %v", vs, err)
	}
}

func TestWifiNetworks_ACardForOneName(t *testing.T) {
	b := wifiHome(t, 1)
	ctx := context.Background()
	guests := domain.WifiNetwork{SSID: "Guests", PSK: guestPSK, Band: "both", Route: domain.WifiVPN, Enabled: true}
	if got := b.save(guests); got != "WIFI_room" {
		t.Errorf("rule = %q", got)
	}
	// A smaller card was put in later: the home's own Wi-Fi goes on without the other
	if err := b.deps.WifiNetworks.Save(ctx, &guests); err != nil {
		t.Fatal(err)
	}
	if err := b.uc.Reconcile(ctx); err != nil {
		t.Fatal(err)
	}
	if c := b.wifiConf("nasnet-ap.conf"); strings.Contains(c, "bss=") || !strings.Contains(c, "ssid=Lamp post") {
		t.Errorf("conf:\n%s", c)
	}
	views, err := b.uc.ListWifiNetworks(ctx)
	if err != nil || len(views) != 1 || views[0].Live != (WifiLive{State: WifiFailed, Reason: WifiNoRoom}) {
		t.Errorf("%+v, %v", views, err)
	}
}

// The rules of a network go after the network itself, or its devices would leave
// over the domestic line for a moment.
func TestReconcile_StopsARoutedNetworkBeforeItsRulesGo(t *testing.T) {
	b := wifiHome(t, 4)
	ctx := context.Background()
	guests := domain.WifiNetwork{SSID: "Guests", PSK: guestPSK, Band: "both", Route: domain.WifiVPN, Enabled: true}
	if got := b.save(guests); got != "" {
		t.Fatal(got)
	}
	b.keepWifi()
	stops := 0
	stop := b.uc.hostapd.Stopper
	b.uc.hostapd.Stopper = func(ctx context.Context) error {
		if stops++; b.deps.Nft.Snapshot().WifiRoutes == nil {
			t.Error("the rules went first")
		}
		return stop(ctx)
	}
	if err := b.uc.Reconcile(ctx); err != nil || stops != 0 {
		t.Fatalf("nothing changed, %d stops, %v", stops, err)
	}
	if _, err := b.uc.DeleteWifiNetwork(ctx, 1); err != nil {
		t.Fatal(err)
	}
	if stops != 1 || !b.running("hostapd") || b.deps.Nft.Snapshot().WifiRoutes != nil {
		t.Errorf("%d stops, running %v", stops, b.running("hostapd"))
	}
}

func TestWifiNetworks_LiveAndClients(t *testing.T) {
	b := wifiHome(t, 4)
	ctx := context.Background()
	home, guests := b.row("wlan1").IfName, system.ExtraIfName(b.ids["wlan0"], 1)
	watch := &system.FakeWifiWatch{Is: system.WifiNow{Hostapd: running(time.Hour), Sends: map[string]string{"wlan0": "Lamp post", guests: "Guests"}},
		On: map[string][]system.WifiClient{home: {{MAC: "aa:bb:cc:00:00:01", SignalDBm: -50, Seconds: 60}}, guests: {{MAC: "aa:bb:cc:00:00:02", SignalDBm: -90}}}}
	b.deps.WifiWatch = watch
	b.uc = b.start()
	if got := b.save(domain.WifiNetwork{SSID: "Guests", PSK: guestPSK, Band: "both", Route: domain.WifiDomestic, Enabled: true}); got != "" {
		t.Fatal(got)
	}
	b.keepWifi()
	views, err := b.uc.ListWifiNetworks(ctx)
	if err != nil || len(views) != 1 || views[0].Live.State != WifiOn || !slices.Equal(views[0].OnAir, []string{"2g"}) {
		t.Errorf("%+v, %v", views, err)
	}
	on, err := b.uc.WifiClients(ctx)
	if err != nil || len(on) != 2 || on[0].Network != "Lamp post" || on[0].Band != "5g" || on[0].Signal != 100 || on[1].Network != "Guests" || on[1].Band != "2g" {
		t.Errorf("%+v, %v", on, err)
	}
	if r := b.deps.Nft.Snapshot().WifiRoutes; r == nil || len(r.VPNPorts) != 0 || len(r.DomesticPorts) != 2 || r.DomesticDNS == "" {
		t.Errorf("routes = %+v", r)
	}
}

// An update finds a country, a channel and a shared name that somebody chose.
func TestReconcile_AWifiFromBeforeTheUpdate(t *testing.T) {
	b := wifiHome(t, 4)
	ctx := context.Background()
	for name, channel := range map[string]int{"wlan0": 11, "wlan1": 40} {
		row := b.wifiRow(name)
		row.CountryCode, row.Channel = "DE", channel
		if err := b.deps.WifiRepo.Save(ctx, &row); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.WriteFile(filepath.Join(b.dir, "reg"), []byte("country DE:\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	b.uc = b.start()
	for range 2 {
		if err := b.uc.Reconcile(ctx); err != nil {
			t.Fatal(err)
		}
		for file, channel := range map[string]string{"nasnet-ap.conf": "channel=11\n", "nasnet-ap-2.conf": "channel=40\n"} {
			if c := b.wifiConf(file); !strings.Contains(c, channel) || !strings.Contains(c, "country_code="+system.APCountry+"\n") || !strings.Contains(c, "ssid=Lamp post\n") {
				t.Errorf("%s:\n%s", file, c)
			}
		}
	}
	if !b.running("hostapd") {
		t.Error("the Wi-Fi is off")
	}
}

func TestCurrentSetup_ANameForEachBand(t *testing.T) {
	b := newSetupBox(t)
	b.dualBandCards(true)
	req := b.request()
	req.Wifi.BothBands, req.Wifi.SSID, req.Wifi.SSID5G = true, "Lamp post-2.4G", "Lamp post-5G"
	b.apply(req)
	b.vpnOn(domain.NasNetProfileName)
	if !strings.Contains(b.wifiConf("nasnet-ap.conf"), "ssid=Lamp post-2.4G\n") || !strings.Contains(b.wifiConf("nasnet-ap-2.conf"), "ssid=Lamp post-5G\n") {
		t.Errorf("files:\n%s\n%s", b.wifiConf("nasnet-ap.conf"), b.wifiConf("nasnet-ap-2.conf"))
	}
	if err := b.uc.ConfirmSetup(context.Background(), 0); err != nil {
		t.Fatal(err)
	}
	cur, err := b.uc.CurrentSetup(context.Background())
	if err != nil || cur.Wifi == nil || cur.Wifi.SSID != "Lamp post-2.4G" || cur.Wifi.SSID5G != "Lamp post-5G" || !cur.Wifi.BothBands {
		t.Errorf("%+v, %v", cur.Wifi, err)
	}
}

// Two names are one home Wi-Fi: its switch takes both, and an undo brings both back.
func TestDisableHomeWifi_TakesEveryCard(t *testing.T) {
	for _, second := range []string{"", "Lamp post-5G"} {
		b := wifiHome(t, 4)
		ctx := context.Background()
		if second != "" {
			if _, view, err := b.uc.EnableAP(ctx, domain.WifiConfig{InterfaceID: b.ids["wlan0"], SSID: "Lamp post", SSID5G: second, BothBands: true}); err != nil || view == nil {
				t.Fatal(err)
			}
			b.keepWifi()
			// Its own password stays when only the names are saved again
			if _, view, err := b.uc.EnableAP(ctx, domain.WifiConfig{InterfaceID: b.ids["wlan1"], SSID: second, PSK: guestPSK}); err != nil || view == nil {
				t.Fatal(err)
			}
			b.keepWifi()
			if _, view, err := b.uc.EnableAP(ctx, domain.WifiConfig{InterfaceID: b.ids["wlan0"], SSID: "Lamp post", SSID5G: second, BothBands: true}); err != nil || view == nil {
				t.Fatal(err)
			}
			b.keepWifi()
			if one, two := b.wifiRow("wlan0"), b.wifiRow("wlan1"); one.PSK != homePSK || two.PSK != guestPSK {
				t.Error("a password got lost")
			}
		}
		if _, err := b.uc.DisableHomeWifi(ctx); err != nil {
			t.Fatal(err)
		}
		if b.wifiRow("wlan0").Enabled || b.wifiRow("wlan1").Enabled || b.running("hostapd") || len(b.apFiles()) != 0 {
			t.Errorf("%q: still on, files %v", second, b.apFiles())
		}
		if did, err := b.timer(time.Now().Add(95 * time.Second)); err != nil || !did {
			t.Fatalf("timer: %v %v", did, err)
		}
		if !b.wifiRow("wlan0").Enabled || !b.wifiRow("wlan1").Enabled || len(b.apFiles()) != 2 {
			t.Errorf("%q: the undo left %v", second, b.apFiles())
		}
	}
}

func TestPlanSetup_ChecksBothNames(t *testing.T) {
	b := newSetupBox(t)
	b.dualBandCards(true)
	for second, says := range map[string]string{"My VPN": "can’t contain “VPN”", strings.Repeat("a", 33): "too long", "Lamp post-5G": ""} {
		req := b.request()
		req.Wifi.BothBands, req.Wifi.SSID5G = true, second
		view, err := b.uc.PlanSetup(context.Background(), req)
		if err != nil {
			t.Fatal(err)
		}
		if says == "" {
			if len(view.Verdicts) != 0 {
				t.Errorf("a good name: %+v", view.Verdicts)
			}
		} else if len(view.Verdicts) != 1 || view.Verdicts[0].Field != "wifi.ssid" || !strings.Contains(view.Verdicts[0].Message, says) {
			t.Errorf("%s: %+v", second, view.Verdicts)
		}
	}
}

// A health check has the network now and then. That is no reason to click twice.
func TestWifiNetworks_WaitForTheHealthCheck(t *testing.T) {
	b := wifiHome(t, 8)
	unlock, err := system.TryNetworkLock(b.deps.Paths)
	if err != nil {
		t.Fatal(err)
	}
	time.AfterFunc(300*time.Millisecond, unlock)
	if _, _, err := b.uc.SaveWifiNetwork(context.Background(), domain.WifiNetwork{SSID: "Garden", PSK: guestPSK, Band: "both", Route: domain.WifiSplit, Enabled: true}); err != nil {
		t.Fatal(err)
	}
}
