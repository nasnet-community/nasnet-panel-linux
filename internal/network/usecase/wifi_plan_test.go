package usecase

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/nasnet-community/nasnet-panel-linux/internal/network/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/network/system"
)

const wifiPass = "hunter2hunter2"

// lockedAir is a box at country 00: 5 GHz opens once the country is set.
type lockedAir struct {
	system.FakeAir
	caps *system.FakeRadioProber
}

func (a *lockedAir) SetCountry(ctx context.Context, code string) error {
	for _, c := range a.caps.Caps {
		for i := range c.Bands[system.Band5G] {
			c.Bands[system.Band5G][i].NoIR = false
		}
	}
	return a.FakeAir.SetCountry(ctx, code)
}

func dualBand(phy string) system.RadioCaps {
	return system.RadioCaps{Phy: phy, SupportsAP: true, SupportsSTA: true, Bands: map[system.Band][]system.Channel{
		system.Band2G: {{Number: 1, FreqMHz: 2412}, {Number: 6, FreqMHz: 2437}, {Number: 11, FreqMHz: 2462}},
		system.Band5G: {{Number: 36, FreqMHz: 5180, NoIR: true}, {Number: 40, FreqMHz: 5200, NoIR: true}},
	}}
}

// twoRadios is a fresh box: the first card is the home's, the second is idle.
func twoRadios(t *testing.T) (*networkUsecase, *roleRepo, *lockedAir) {
	t.Helper()
	repo := &roleRepo{stubIfRepo: &stubIfRepo{rows: []domain.NetworkInterface{apRadioRow(),
		{ID: 3, Key: "k3", IfName: "wlx0", Source: "wifi_usb", Present: true, Role: domain.RoleUnassigned, PhyName: "phy1"}}}}
	u := wifiUsecase(t, nil)
	prober := &system.FakeRadioProber{Caps: []system.RadioCaps{dualBand("phy0"), dualBand("phy1")}}
	air := &lockedAir{caps: prober}
	k := system.NewFakeLineKernel()
	k.Lines["wlp3s0"], k.Lines["wlx0"] = &system.FakeLine{}, &system.FakeLine{}
	u.IfRepo, u.RadioProber, u.Air, u.Lines = repo, prober, air, k
	dir := t.TempDir()
	u.hostapd = system.NewHostapd(system.Paths{HostapdDir: dir})
	u.hostapd.DefaultsPath = filepath.Join(dir, "default")
	return u, repo, air
}

func plan(t *testing.T, u *networkUsecase, cfg domain.WifiConfig) apPlan {
	t.Helper()
	rows, _ := u.IfRepo.List(context.Background())
	p, err := u.planAP(context.Background(), rows[0], cfg)
	if err != nil {
		t.Fatal(err)
	}
	return p
}

// A fresh box sits at country 00, which blocks 5 GHz. Nobody has to know.
func TestPlanAP_PicksCountryAndChannel(t *testing.T) {
	u, _, air := twoRadios(t)
	air.Nets = []system.AirNetwork{{SSID: "a", SignalDBm: -40, FreqMHz: 5180}}
	p := plan(t, u, domain.WifiConfig{InterfaceID: 2, SSID: "home", PSK: wifiPass, Band: "5g"})
	if domain.Rejected(p.Verdicts) || len(p.Rows) != 1 {
		t.Fatalf("plan = %+v", p)
	}
	got := p.Rows[0]
	if got.CountryCode == "" || air.Code != got.CountryCode {
		t.Errorf("country = %q, the cards are at %q", got.CountryCode, air.Code)
	}
	if got.Channel != 40 {
		t.Errorf("channel = %d, want 40: the neighbour is on 36", got.Channel)
	}
	if !got.Enabled || got.Mode != "ap" {
		t.Errorf("row = %+v", got)
	}
}

func TestPlanAP_ARefusedFormLeavesTheCountry(t *testing.T) {
	u, _, air := twoRadios(t)
	air.Code = "DE"
	p := plan(t, u, domain.WifiConfig{InterfaceID: 2, SSID: "My Starlink", PSK: wifiPass, Band: "2g", CountryCode: "FR"})
	if !domain.Rejected(p.Verdicts) || p.Verdicts[0].Rule != "WIFI_name" {
		t.Errorf("verdicts = %+v", p.Verdicts)
	}
	if air.Code != "DE" {
		t.Errorf("country = %q after a refusal", air.Code)
	}
}

func TestPlanAP_BothBandsShareOneName(t *testing.T) {
	u, repo, _ := twoRadios(t)
	ctx := context.Background()
	p := plan(t, u, domain.WifiConfig{InterfaceID: 2, SSID: "home", PSK: wifiPass, BothBands: true})
	if domain.Rejected(p.Verdicts) || len(p.Rows) != 2 {
		t.Fatalf("plan = %+v", p)
	}
	a, b := p.Rows[0], p.Rows[1]
	if a.InterfaceID != 2 || b.InterfaceID != 3 || a.Band != "2g" || b.Band != "5g" {
		t.Errorf("cards %d and %d on %s and %s", a.InterfaceID, b.InterfaceID, a.Band, b.Band)
	}
	if b.SSID != a.SSID || b.PSK != a.PSK || b.CountryCode != a.CountryCode || !b.Enabled || a.Channel == 0 || b.Channel == 0 {
		t.Errorf("the pair differs: %+v and %+v", a, b)
	}
	if !a.BothBands || b.FollowsID != 2 || b.BothBands {
		t.Errorf("who leads: %+v and %+v", a, b)
	}
	if p.where() != "wlp3s0 and wlx0" {
		t.Errorf("names = %q", p.where())
	}

	if err := u.saveAP(ctx, p); err != nil {
		t.Fatal(err)
	}
	rows, _ := repo.List(ctx)
	if rows[1].Role != domain.RoleLANMember {
		t.Errorf("the second card's role = %q", rows[1].Role)
	}
	lan := &domain.LANConfig{BridgeName: "lan0", Enabled: true}
	if err := u.applyWifi(ctx, lan, rows); err != nil {
		t.Fatal(err)
	}
	dir := filepath.Dir(u.hostapd.ConfPath)
	for file, ifName := range map[string]string{"nasnet-ap.conf": "interface=wlp3s0", "nasnet-ap-2.conf": "interface=wlx0"} {
		conf, err := os.ReadFile(filepath.Join(dir, file))
		if err != nil || !strings.Contains(string(conf), ifName) || !strings.Contains(string(conf), "ssid2=") && !strings.Contains(string(conf), "ssid=home") {
			t.Errorf("%s = %s, %v", file, conf, err)
		}
	}

	// Off means both off, whichever card is asked for
	for i, row := range rows {
		stored, _ := u.WifiRepo.GetByInterface(ctx, row.ID)
		off, err := u.planWifiOff(ctx, row, *stored)
		if err != nil || len(off.Rows) != 2 || off.Rows[0].Enabled || off.Rows[1].Enabled {
			t.Errorf("off by card %d: %+v, %v", i, off, err)
		}
		if len(off.Release) != 1 || off.Release[0] != 3 {
			t.Errorf("off by card %d gives back %v", i, off.Release)
		}
	}

	// Back to one band lets the second card go
	one := plan(t, u, domain.WifiConfig{InterfaceID: 2, SSID: "home", Band: "5g"})
	if len(one.Rows) != 2 || one.Rows[0].Band != "5g" || one.Rows[1].Enabled || one.Rows[1].FollowsID != 0 {
		t.Fatalf("one band: %+v", one.Rows)
	}
	if one.Rows[0].PSK != wifiPass {
		t.Error("the stored password was lost")
	}
	if err := u.saveAP(ctx, one); err != nil {
		t.Fatal(err)
	}
	if rows, _ = repo.List(ctx); rows[1].Role != domain.RoleUnassigned {
		t.Errorf("the second card kept the role %q", rows[1].Role)
	}
}

func TestPlanAP_BothBandsNeedTwoFreeCards(t *testing.T) {
	u, repo, _ := twoRadios(t)
	_ = repo.SetRoleTx(context.Background(), nil, 3, domain.RoleWAN, domain.SlotSecondary2)
	p := plan(t, u, domain.WifiConfig{InterfaceID: 2, SSID: "home", PSK: wifiPass, BothBands: true})
	if !domain.Rejected(p.Verdicts) || p.Verdicts[len(p.Verdicts)-1].Rule != "WIFI_bands" {
		t.Errorf("verdicts = %+v", p.Verdicts)
	}
}

func TestRadios_CanBothBands(t *testing.T) {
	u, repo, _ := twoRadios(t)
	views, err := u.Radios(context.Background())
	if err != nil || len(views) != 2 || !views[0].CanBothBands || !views[1].CanBothBands {
		t.Fatalf("two free cards: %+v, %v", views, err)
	}
	_ = repo.SetRoleTx(context.Background(), nil, 3, domain.RoleWAN, domain.SlotSecondary2)
	if views, _ = u.Radios(context.Background()); views[0].CanBothBands {
		t.Error("a card that is a line was counted")
	}
}

// The same name on a second card is one home network; another name isn't.
func TestPlanAP_ASecondCardMayShareTheName(t *testing.T) {
	u, _, _ := twoRadios(t)
	u.WifiRepo.(*memWifiRepo).rows = []domain.WifiConfig{{ID: 1, InterfaceID: 3, Mode: "ap", SSID: "home",
		PSK: wifiPass, CountryCode: "IR", Band: "5g", Enabled: true}}
	rows, _ := u.IfRepo.List(context.Background())
	p := plan(t, u, domain.WifiConfig{InterfaceID: 2, SSID: "home", Band: "2g"})
	if domain.Rejected(p.Verdicts) || p.Rows[0].PSK != wifiPass {
		t.Errorf("plan = %+v", p)
	}
	for _, cfg := range []domain.WifiConfig{
		{InterfaceID: 2, SSID: "other", PSK: wifiPass, Band: "2g"},
		{InterfaceID: 2, SSID: "home", PSK: "another-password", Band: "2g"},
	} {
		if _, err := u.planAP(context.Background(), rows[0], cfg); err == nil {
			t.Errorf("%s was let through", cfg.SSID)
		}
	}
}

func TestPickChannel_WhenItCantListen(t *testing.T) {
	u, _, air := twoRadios(t)
	air.ScanErr = errors.New("listen on wlp3s0: operation not supported")
	rows, _ := u.IfRepo.List(context.Background())
	caps := dualBand("phy0")
	kept := domain.WifiConfig{Band: "2g", Channel: 11}
	if got := u.PickChannel(context.Background(), rows[0], caps, system.Band2G, kept); got != 11 {
		t.Errorf("a running access point moved to channel %d", got)
	}
	if got := u.PickChannel(context.Background(), rows[0], caps, system.Band2G, domain.WifiConfig{}); got == 0 {
		t.Error("no default channel")
	}
	k := u.Lines.(*system.FakeLineKernel)
	if k.Raised["wlp3s0"] != 2 || k.Lowered["wlp3s0"] != 2 {
		t.Errorf("raised %d times, lowered %d", k.Raised["wlp3s0"], k.Lowered["wlp3s0"])
	}
}

func TestPickCountry_Order(t *testing.T) {
	f := newDetectFixture(t)
	ctx := context.Background()
	f.back.AddrList = []system.Addr{{IfName: "enp2s0", CIDR: "198.51.100.7/24"}}
	if got := f.PickCountry(ctx); got != homeCountry {
		t.Errorf("a domestic address gave %q", got)
	}
	f.Air = &system.FakeAir{Code: "DE"}
	if got := f.PickCountry(ctx); got != "DE" {
		t.Errorf("country = %q, want the one the cards follow", got)
	}
}

func TestCountryFromTimezone(t *testing.T) {
	root := t.TempDir()
	zones := filepath.Join(root, "usr/share/zoneinfo")
	for _, d := range []string{zones, filepath.Join(root, "etc")} {
		if err := os.MkdirAll(d, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	tab := "# comment\nDE\t+5230+01322\tEurope/Berlin\tmost\nIR\t+3540+05126\tAsia/Tehran\n"
	if err := os.WriteFile(filepath.Join(zones, "zone.tab"), []byte(tab), 0o644); err != nil {
		t.Fatal(err)
	}
	if got := countryFromTimezone(root); got != "" {
		t.Errorf("no timezone gave %q", got)
	}
	if err := os.WriteFile(filepath.Join(root, "etc/timezone"), []byte("Europe/Berlin\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if got := countryFromTimezone(root); got != "DE" {
		t.Errorf("Berlin is in %q", got)
	}
	if err := os.Symlink("../usr/share/zoneinfo/Asia/Tehran", filepath.Join(root, "etc/localtime")); err != nil {
		t.Fatal(err)
	}
	if got := countryFromTimezone(root); got != "IR" {
		t.Errorf("Tehran is in %q", got)
	}
}

func TestWifiPassword(t *testing.T) {
	u, repo, _ := twoRadios(t)
	ctx := context.Background()
	if _, err := u.WifiPassword(ctx, "k2"); err == nil {
		t.Error("a password without a network")
	}
	u.WifiRepo.(*memWifiRepo).rows = []domain.WifiConfig{
		{ID: 1, InterfaceID: 2, Mode: "ap", SSID: "home", PSK: wifiPass, Enabled: true},
		{ID: 2, InterfaceID: 3, Mode: "station", SSID: "neighbour", PSK: "their-password", Enabled: true},
	}
	_ = repo.SetRoleTx(ctx, nil, 3, domain.RoleWAN, domain.SlotSecondary2)
	got, err := u.WifiPassword(ctx, "k2")
	if err != nil || got.SSID != "home" || got.PSK != wifiPass {
		t.Errorf("got %+v, %v", got, err)
	}
	if _, err := u.WifiPassword(ctx, "k3"); err == nil {
		t.Error("a line's password was given out")
	}
}
