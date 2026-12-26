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
	if got.CountryCode != system.APCountry {
		t.Errorf("country = %q", got.CountryCode)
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

func lastRule(p apPlan) string {
	if len(p.Verdicts) == 0 {
		return ""
	}
	return p.Verdicts[len(p.Verdicts)-1].Rule
}

// The kernel answers 98 for two countries mixed and 99 for a card's own rules
func TestPlanAP_ACountryNobodyChose(t *testing.T) {
	for _, code := range []string{"00", "98", "99"} {
		u, _, air := twoRadios(t)
		air.Code = code
		u.WifiRepo.(*memWifiRepo).rows = []domain.WifiConfig{{ID: 1, InterfaceID: 2, Mode: "ap", SSID: "home",
			PSK: wifiPass, CountryCode: code, Band: "2g"}}
		p := plan(t, u, domain.WifiConfig{InterfaceID: 2, SSID: "home", Band: "2g", CountryCode: code})
		if domain.Rejected(p.Verdicts) || len(p.Rows) != 1 || p.Rows[0].CountryCode == code || air.Code == code {
			t.Errorf("%s: %+v", code, p)
		}
	}
}

// Nobody chooses a channel. One that works stays, any other is picked again.
func TestPlanAP_ChecksTheChannel(t *testing.T) {
	five := []system.Channel{{Number: 36, FreqMHz: 5180}, {Number: 40, FreqMHz: 5200}, {Number: 52, FreqMHz: 5260},
		{Number: 100, FreqMHz: 5500}, {Number: 149, FreqMHz: 5745, DisabledByRegdomain: true}}
	for _, c := range []struct {
		name string
		had  int
		on   bool
		want int
	}{
		{"none yet", 0, false, 36},
		{"the one it is on", 40, true, 40},
		{"turned on again", 40, false, 36},
		{"closed since", 149, true, 36},
		{"where radars are, though this country doesn't mind", 100, true, 36},
	} {
		u, _, air := twoRadios(t)
		air.caps.Caps[0].Bands[system.Band5G] = five
		u.WifiRepo.(*memWifiRepo).rows = []domain.WifiConfig{{ID: 1, InterfaceID: 2, Mode: "ap", SSID: "home",
			PSK: wifiPass, CountryCode: "DE", Band: "5g", Channel: c.had, Enabled: c.on}}
		p := plan(t, u, domain.WifiConfig{InterfaceID: 2, SSID: "home", Band: "5g", Channel: 52, CountryCode: "DE"})
		if domain.Rejected(p.Verdicts) || p.Rows[0].Channel != c.want || p.Rows[0].CountryCode != system.APCountry {
			t.Errorf("%s: %+v", c.name, p)
		}
	}
}

// Split across the bands: the 5 GHz card gets its own name, whichever card was asked.
func TestPlanAP_ANameForEachBand(t *testing.T) {
	for _, first := range []string{"2g", "5g"} {
		u, _, _ := twoRadios(t)
		p := plan(t, u, domain.WifiConfig{InterfaceID: 2, SSID: "home-2.4G", SSID5G: "home-5G", PSK: wifiPass, Band: first, BothBands: true})
		if domain.Rejected(p.Verdicts) || len(p.Rows) != 2 {
			t.Fatalf("%s: %+v", first, p)
		}
		for _, r := range p.Rows {
			if want := map[string]string{"2g": "home-2.4G", "5g": "home-5G"}[r.Band]; r.SSID != want || r.BothBands || r.FollowsID != 0 || r.PSK != wifiPass {
				t.Errorf("%s first: %+v", first, r)
			}
		}
		if err := u.saveAP(context.Background(), p); err != nil {
			t.Fatal(err)
		}
		// Editing one leaves the other alone
		p = plan(t, u, domain.WifiConfig{InterfaceID: 2, SSID: "garden"})
		if domain.Rejected(p.Verdicts) || len(p.Rows) != 1 || p.Rows[0].SSID != "garden" || p.Rows[0].Band != first {
			t.Errorf("%s first, one renamed: %+v", first, p.Rows)
		}
		// And one name again
		p = plan(t, u, domain.WifiConfig{InterfaceID: 2, SSID: "home", BothBands: true})
		if domain.Rejected(p.Verdicts) || len(p.Rows) != 2 || p.Rows[1].SSID != "home" || p.Rows[1].FollowsID != 2 {
			t.Errorf("%s first, joined again: %+v", first, p.Rows)
		}
	}
	u, _, _ := twoRadios(t)
	p := plan(t, u, domain.WifiConfig{InterfaceID: 2, SSID: "home", SSID5G: "My VPN", PSK: wifiPass, BothBands: true})
	if lastRule(p) != "WIFI_name" {
		t.Errorf("the second name wasn't checked: %+v", p.Verdicts)
	}
}

// The wizard asks for no band, so the card decides
func TestPlanAP_TheBandWhenNobodyChose(t *testing.T) {
	ap := func(band string, channel int) domain.WifiConfig {
		return domain.WifiConfig{ID: 1, InterfaceID: 2, Mode: "ap", SSID: "home", PSK: wifiPass, CountryCode: "DE", Band: band, Channel: channel, Enabled: true}
	}
	for _, c := range []struct {
		name    string
		bands   []system.Band
		had     domain.WifiConfig
		band    string
		channel int // 0 is any
	}{
		{"both", []system.Band{system.Band2G, system.Band5G}, domain.WifiConfig{}, "2g", 0},
		{"5 GHz only", []system.Band{system.Band5G}, domain.WifiConfig{}, "5g", 0},
		{"what it had", []system.Band{system.Band2G, system.Band5G}, ap("5g", 40), "5g", 40},
		{"what it had is gone", []system.Band{system.Band2G}, ap("5g", 40), "2g", 0},
	} {
		u, _, air := twoRadios(t)
		has := map[system.Band][]system.Channel{}
		for _, b := range c.bands {
			has[b] = air.caps.Caps[0].Bands[b]
		}
		air.caps.Caps[0].Bands = has
		if c.had.ID != 0 {
			u.WifiRepo.(*memWifiRepo).rows = []domain.WifiConfig{c.had}
		}
		p := plan(t, u, domain.WifiConfig{InterfaceID: 2, SSID: "home", PSK: wifiPass})
		if domain.Rejected(p.Verdicts) || len(p.Rows) != 1 {
			t.Errorf("%s: %+v", c.name, p.Verdicts)
			continue
		}
		if got := p.Rows[0]; got.Band != c.band || got.Channel == 0 || (c.channel != 0 && got.Channel != c.channel) {
			t.Errorf("%s: %s channel %d", c.name, got.Band, got.Channel)
		}
	}
}

// "Try the other band" helps only when the other one works
func TestPlanAP_SaysWhenNoBandWorks(t *testing.T) {
	u, _, air := twoRadios(t)
	for i := range air.caps.Caps[0].Bands[system.Band5G] {
		air.caps.Caps[0].Bands[system.Band5G][i].DisabledByRegdomain = true
	}
	ask := domain.WifiConfig{InterfaceID: 2, SSID: "home", PSK: wifiPass, Band: "5g"}
	if p := plan(t, u, ask); lastRule(p) != "WIFI_band" {
		t.Errorf("2.4 GHz works: %+v", p.Verdicts)
	}
	delete(air.caps.Caps[0].Bands, system.Band2G)
	if p := plan(t, u, ask); lastRule(p) != "WIFI_card" {
		t.Errorf("nothing works: %+v", p.Verdicts)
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

// The same name on a second card is one home network, so it needs the same password.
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
	kept := domain.WifiConfig{Mode: "ap", Band: "2g", Channel: 11}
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
