package usecase

import (
	"context"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/nasnet-community/nasnet-panel-linux/internal/network/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/network/system"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/agent"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/nft"
)

// slots is the ports as the kernel lists them right now.
type slots struct {
	b   *setupBox
	has []agent.NetInterface
}

func (s *slots) ListInterfaces(context.Context) ([]agent.NetInterface, error) {
	return slices.Clone(s.has), nil
}

// plug puts a card in, or puts one back with a new number.
func (s *slots) plug(name, phy string, index int) {
	s.pull(name)
	s.has = append(s.has, agent.NetInterface{IfName: name, Key: "key-" + name, KeyKind: "permaddr", Source: "wifi_usb", Phy: phy, Assignable: true})
	s.b.be.LinkNames = append(s.b.be.LinkNames, name)
	s.b.lines.Lines[name] = &system.FakeLine{State: system.LinkState{Index: index}}
	prober := s.b.deps.RadioProber.(*system.FakeRadioProber)
	prober.Caps = append(prober.Caps, testRadio(phy))
}

func (s *slots) pull(name string) {
	phy := ""
	s.has = slices.DeleteFunc(s.has, func(in agent.NetInterface) bool {
		if in.IfName == name {
			phy = in.Phy
		}
		return in.IfName == name
	})
	s.b.be.LinkNames = slices.DeleteFunc(s.b.be.LinkNames, func(n string) bool { return n == name })
	delete(s.b.lines.Lines, name)
	prober := s.b.deps.RadioProber.(*system.FakeRadioProber)
	prober.Caps = slices.DeleteFunc(prober.Caps, func(c system.RadioCaps) bool { return c.Phy == phy })
}

// cardHome is a home whose Wi-Fi comes from wlan0, after a start of the panel.
func cardHome(t *testing.T) (*setupBox, *slots, *bootLog) {
	t.Helper()
	b := keptHome(t)
	found, err := boxCards{b}.ListInterfaces(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	s := &slots{b: b, has: found}
	seen := &bootLog{homeLink: b.home}
	b.deps.Agent, b.deps.Nft = s, nft.NewManager(seen)
	b.lines.Lines["wlan0"].State.Index = 5
	b.uc = b.start()
	if err := b.uc.Reconcile(context.Background()); err != nil {
		t.Fatal(err)
	}
	b.uc.catchUp(context.Background())
	return b, s, seen
}

func radioOf(t *testing.T, u *networkUsecase, phy string) RadioView {
	t.Helper()
	views, err := u.Radios(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	for _, v := range views {
		if v.Phy == phy {
			return v
		}
	}
	t.Fatalf("no radio %s in %+v", phy, views)
	return RadioView{}
}

func TestCatchUp_ANewCardIsReadyWithoutARestart(t *testing.T) {
	b, cards, seen := cardHome(t)
	ctx := context.Background()
	writes, calls := len(seen.did), b.calls()

	cards.plug("wlan2", "phy2", 9)
	b.uc.catchUp(ctx)
	card := radioOf(t, b.uc, "phy2")
	if card.InterfaceID == 0 || card.Key != "key-wlan2" || card.Role != string(domain.RoleUnassigned) {
		t.Errorf("the new card can't be used: %+v", card)
	}
	cards.pull("wlan2")
	b.uc.catchUp(ctx)
	if row, err := b.deps.IfRepo.GetByKey(ctx, "key-wlan2"); err != nil || row.Present || row.PhyName != "" {
		t.Errorf("pulled out: %+v, %v", row, err)
	}
	// The home's DNS and Wi-Fi have nothing to do with a card without a job.
	if did := strings.TrimPrefix(b.calls(), calls); len(seen.did) != writes || strings.Contains(did, "systemctl restart") {
		t.Errorf("the home was set up again:\n%s", did)
	}
}

// Out and in again between two looks: the same name, another number and radio.
func TestCatchUp_TheHomesCardIsReplugged(t *testing.T) {
	b, cards, seen := cardHome(t)
	ctx := context.Background()
	writes, calls := len(seen.did), b.calls()

	cards.plug("wlan0", "phy7", 12)
	b.uc.catchUp(ctx)
	if card := radioOf(t, b.uc, "phy7"); card.InterfaceID != b.ids["wlan0"] || card.Config == nil || !card.Config.Enabled {
		t.Errorf("the card lost its Wi-Fi: %+v", card)
	}
	did := strings.TrimPrefix(b.calls(), calls)
	stop, start := strings.Index(did, "systemctl stop hostapd"), strings.Index(did, "systemctl restart hostapd")
	if stop < 0 || start < stop || strings.Count(did, "restart hostapd") != 1 || !b.running("hostapd") || len(seen.did) == writes {
		t.Errorf("hostapd wasn't started anew once:\n%s", did)
	}

	writes, calls = len(seen.did), b.calls()
	b.uc.catchUp(ctx)
	if len(seen.did) != writes || strings.Contains(strings.TrimPrefix(b.calls(), calls), "hostapd") {
		t.Error("worked again with nothing new")
	}
	// Later changes still go through.
	if err := b.uc.Reconcile(ctx); err != nil {
		t.Error(err)
	}
}

// A reconcile that fails for a port that came has no undo, so it is tried again.
func TestCatchUp_APortThatCameIsTriedAgain(t *testing.T) {
	b, cards, _ := cardHome(t)
	b.wg.EnsureErr = os.ErrDeadlineExceeded
	cards.plug("wlan0", "phy7", 12)
	b.uc.catchUp(context.Background())
	if b.uc.start.at.IsZero() {
		t.Error("nobody looks at it again")
	}
}

// Two cards carry the home's Wi-Fi and come back with each other's number.
func TestApplyWifi_TwoCardsSwapTheirNumbers(t *testing.T) {
	b := newSetupBox(t)
	ctx := context.Background()
	two := system.RadioCaps{SupportsAP: true, Bands: map[system.Band][]system.Channel{system.Band2G: {{Number: 6, FreqMHz: 2437}}}}
	five := system.RadioCaps{SupportsAP: true, Bands: map[system.Band][]system.Channel{system.Band5G: {{Number: 36, FreqMHz: 5180}}}}
	see := func(phyOf0, phyOf1 string) []domain.NetworkInterface {
		cards := &slots{b: b}
		b.deps.RadioProber = &system.FakeRadioProber{}
		cards.plug("wlan0", phyOf0, 5)
		cards.plug("wlan1", phyOf1, 6)
		two.Phy, five.Phy = phyOf0, phyOf1
		b.deps.RadioProber = &system.FakeRadioProber{Caps: []system.RadioCaps{two, five}}
		b.deps.Agent = cards
		b.uc = b.start()
		if err := b.uc.refreshInterfaces(ctx); err != nil {
			t.Fatal(err)
		}
		rows, err := b.deps.IfRepo.List(ctx)
		if err != nil {
			t.Fatal(err)
		}
		return rows
	}
	see("phy0", "phy1")
	for name, band := range map[string]string{"wlan0": "2g", "wlan1": "5g"} {
		if err := b.deps.IfRepo.SetRoleTx(ctx, nil, b.ids[name], domain.RoleLANMember, domain.SlotNone); err != nil {
			t.Fatal(err)
		}
		if err := b.deps.WifiRepo.Save(ctx, &domain.WifiConfig{InterfaceID: b.ids[name], Mode: "ap", SSID: "Lamp post",
			PSK: homePSK, CountryCode: "DE", Band: band, Enabled: true}); err != nil {
			t.Fatal(err)
		}
	}
	lan := &domain.LANConfig{Enabled: true, BridgeName: "lan0"}
	for _, phys := range [][2]string{{"phy0", "phy1"}, {"phy1", "phy0"}} {
		if err := b.uc.applyWifi(ctx, lan, see(phys[0], phys[1])); err != nil {
			t.Fatalf("%v: %v", phys, err)
		}
		if v := radioOf(t, b.uc, phys[1]); v.InterfaceID != b.ids["wlan1"] || v.Config.Band != "5g" {
			t.Errorf("%v: the page mixes them up: %+v", phys, v)
		}
	}
	confs, _ := filepath.Glob(filepath.Join(b.dir, "hostapd", "nasnet-ap*.conf"))
	for _, c := range confs {
		body, _ := os.ReadFile(c)
		if is5 := strings.Contains(string(body), "hw_mode=a"); is5 != strings.Contains(string(body), "interface=wlan1") {
			t.Errorf("%s:\n%s", c, body)
		}
	}
	if len(confs) != 2 {
		t.Errorf("%d access points", len(confs))
	}
}

// A line's card is gone, and after a reboot its number belongs to another card.
func TestRadios_AGoneCardsNumberIsFree(t *testing.T) {
	b := newSetupBox(t)
	ctx := context.Background()
	if err := b.deps.IfRepo.SetRoleTx(ctx, nil, b.ids["wlan0"], domain.RoleWAN, domain.SlotSecondary); err != nil {
		t.Fatal(err)
	}
	cards := &slots{b: b}
	b.deps.RadioProber = &system.FakeRadioProber{}
	cards.plug("wlan1", "phy0", 3) // was phy1
	b.deps.Agent = cards
	b.uc = b.start()
	if err := b.uc.refreshInterfaces(ctx); err != nil {
		t.Fatal(err)
	}
	v := radioOf(t, b.uc, "phy0")
	if v.InterfaceID != b.ids["wlan1"] || v.SiblingRole != "" {
		t.Errorf("the page shows the wrong card: %+v", v)
	}
	rows, _ := b.deps.IfRepo.List(ctx)
	if radioBusy(rows, "phy0") {
		t.Error("the card that is there counts as a line")
	}
}
