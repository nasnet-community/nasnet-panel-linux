package usecase

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/nasnet-community/nasnet-panel-linux/internal/network/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/network/system"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/agent"
)

// iwdCards is what iwd would run with.
func (b *setupBox) iwdCards() string {
	body, _ := os.ReadFile(b.deps.Paths.IWDDropIn)
	_, cards, _ := strings.Cut(string(body), " -i ")
	return strings.TrimSpace(cards)
}

// settled applies a setup, says yes and ends its checks.
func (b *setupBox) settled(req domain.SetupRequest) {
	b.t.Helper()
	b.apply(req)
	b.until("waiting", inPhase(domain.SetupWaiting))
	if err := b.uc.ConfirmSetup(context.Background(), 0); err != nil {
		b.t.Fatal(err)
	}
	b.uc.stopSetupChecks()
}

func (b *setupBox) change(do func(context.Context) (*ApplyView, error)) {
	b.t.Helper()
	ctx := context.Background()
	err := whenFree(ctx, func() error {
		view, err := do(ctx)
		if err == nil {
			err = b.uc.Confirm(ctx, view.PlanID)
		}
		return err
	})
	if err != nil {
		b.t.Fatal(err)
	}
}

func (b *setupBox) overWifi(card, ssid, psk string) *domain.SetupLine {
	return &domain.SetupLine{InterfaceID: b.ids[card], Label: ssid, Join: &domain.SetupJoin{SSID: ssid, PSK: psk}}
}

// twoWifiLines is a home with both lines over Wi-Fi and no Wi-Fi of its own.
func (b *setupBox) twoWifiLines() {
	b.t.Helper()
	b.be.AddrList = append(b.be.AddrList, system.Addr{IfName: "wlan1", CIDR: "100.70.0.5/24"})
	req := b.request()
	req.Wifi = nil
	req.Domestic, req.Starlink = b.overWifi("wlan0", "Modem", homePSK), b.overWifi("wlan1", "STARLINK", starPSK)
	b.settled(req)
}

// Left alone, iwd deletes the interface of the home Wi-Fi when it starts.
func TestReconcile_IwdGetsOnlyTheCardsOfTheLines(t *testing.T) {
	b := newSetupBox(t)
	b.be.AddrList = append(b.be.AddrList, system.Addr{IfName: "wlan1", CIDR: "100.70.0.5/24"})
	req := b.request()
	req.Starlink = b.overWifi("wlan1", "STARLINK", starPSK)
	b.settled(req)
	if got := b.iwdCards(); got != "wlan1" || !b.running("iwd") || !b.running("hostapd") {
		t.Errorf("iwd has %q, runs %v, hostapd runs %v", got, b.running("iwd"), b.running("hostapd"))
	}
	calls := b.calls()
	if sta, ap := strings.Index(calls, "systemctl start iwd"), strings.Index(calls, "systemctl restart hostapd"); sta < 0 || ap < sta {
		t.Errorf("iwd started at %d, hostapd at %d", sta, ap)
	}

	// What iwd can't do is no reason to leave the home without its Wi-Fi
	for _, unit := range []string{"iwd", "hostapd"} {
		_ = os.Remove(filepath.Join(b.dir, "units", unit))
	}
	_ = os.WriteFile(filepath.Join(b.dir, "units", "iwd.broken"), nil, 0o644)
	if err := b.uc.Reconcile(context.Background()); err == nil || !b.running("hostapd") {
		t.Errorf("err %v, hostapd runs %v", err, b.running("hostapd"))
	}
}

func TestSearch_LeavesTheHomeWifiAlone(t *testing.T) {
	b := newSetupBox(t)
	ctx := context.Background()
	req := b.request()
	req.Setup, req.Starlink = domain.SetupDomesticOnly, nil
	b.settled(req)
	before := strings.Count(b.calls(), " hostapd")
	if _, err := b.uc.JoinSetupWifi(ctx, b.ids["wlan1"], "STARLINK", starPSK, ""); err != nil {
		t.Fatal(err)
	}
	if got := b.iwdCards(); got != "wlan1" || !b.running("iwd") {
		t.Errorf("while trying: iwd has %q, runs %v", got, b.running("iwd"))
	}
	if err := b.uc.LeaveSetupWifi(ctx); err != nil {
		t.Fatal(err)
	}
	if got := b.iwdCards(); strings.Contains(got, "wlan") || b.running("iwd") {
		t.Errorf("after leaving: iwd has %q, runs %v", got, b.running("iwd"))
	}
	if n := strings.Count(b.calls(), " hostapd"); n != before {
		t.Errorf("hostapd was touched %d times", n-before)
	}
}

// goneCard is a stick that falls out once it has its job.
type goneCard struct {
	boxCards
	name string
}

func (c goneCard) ListInterfaces(ctx context.Context) ([]agent.NetInterface, error) {
	all, err := c.boxCards.ListInterfaces(ctx)
	var out []agent.NetInterface
	for _, in := range all {
		if in.IfName != c.name || c.b.row(c.name).Role == domain.RoleUnassigned {
			out = append(out, in)
		}
	}
	return out, err
}

func TestSetup_AHomeWifiWithoutItsCardIsAnError(t *testing.T) {
	b := newSetupBox(t)
	b.deps.Agent = goneCard{boxCards{b}, "wlan0"}
	b.uc = b.start()
	req := b.request()
	b.apply(req)
	run := b.until("the end", func(r *domain.SetupRun) bool { return r.Error != nil || r.Phase == domain.SetupWaiting })
	if run.Error == nil || run.Error.Step != domain.StepWifi {
		t.Errorf("phase %s, error %+v", run.Phase, run.Error)
	}
}

// A start with the stick out has to bring up the rest.
func TestReconcile_TheCardOfTheHomeWifiIsOut(t *testing.T) {
	b := newSetupBox(t)
	b.settled(b.request())
	b.deps.Agent = goneCard{boxCards{b}, "wlan0"}
	b.uc = b.start()
	if err := b.uc.Reconcile(context.Background()); err != nil {
		t.Error(err)
	}
}

// A stick that was out for a second comes back under the same name.
func TestCatchUp_BringsTheHomeWifiBack(t *testing.T) {
	b := newSetupBox(t)
	b.settled(b.request())
	lost := ""
	b.uc.hostapd.LostCard = func(card string) bool { return card == lost }
	started := func() int { return strings.Count(b.calls(), "systemctl restart hostapd") }
	before := started()
	b.uc.catchUp(context.Background())
	if n := started(); n != before {
		t.Errorf("restarted %d times with nothing wrong", n-before)
	}
	lost = "wlan0"
	for range 3 {
		b.uc.catchUp(context.Background())
	}
	if n := started(); n != before+1 {
		t.Errorf("restarted %d times", n-before)
	}
	// A card that never gets there: each wait is longer than the last
	b.uc.lostAPNext = time.Time{}
	b.uc.catchUp(context.Background())
	if wait := time.Until(b.uc.lostAPNext); wait < ownWifiAgain+time.Second {
		t.Errorf("tries again in %s", wait)
	}
}

// systemd starts a dead hostapd again. Every try of the panel's own would take
// the home's DNS down with it.
func TestCatchUp_LeavesADeadHostapdToSystemd(t *testing.T) {
	b := newSetupBox(t)
	b.settled(b.request())
	b.uc.hostapd.LostCard = func(string) bool { return true }
	_ = os.Remove(filepath.Join(b.dir, "units", "hostapd"))
	before := b.calls()
	b.uc.catchUp(context.Background())
	if after := strings.TrimPrefix(b.calls(), before); strings.Contains(after, "restart") {
		t.Errorf("did %s", after)
	}
}

func TestConnectWifi_ForgetsTheOldNetwork(t *testing.T) {
	b := newSetupBox(t)
	b.twoWifiLines()
	b.change(func(ctx context.Context) (*ApplyView, error) {
		return b.uc.ConnectWifi(ctx, "key-wlan1", "Cafe", "hunter2hunter2")
	})
	if _, old := b.sta.Known["STARLINK"]; old || b.sta.Known["Cafe"] == "" || b.sta.Known["Modem"] == "" ||
		b.sta.Connected["wlan1"] != "Cafe" || b.sta.Connected["wlan0"] != "Modem" {
		t.Errorf("saved %d networks, joined %v", len(b.sta.Known), b.sta.Connected)
	}
	// The other line is on this one, so it stays
	b.change(func(ctx context.Context) (*ApplyView, error) {
		return b.uc.ConnectWifi(ctx, "key-wlan1", "Modem", homePSK)
	})
	b.change(func(ctx context.Context) (*ApplyView, error) {
		return b.uc.ConnectWifi(ctx, "key-wlan1", "Cafe", "hunter2hunter2")
	})
	if b.sta.Known["Modem"] != homePSK || b.sta.Connected["wlan0"] != "Modem" {
		t.Errorf("the other line lost its network, joined %v", b.sta.Connected)
	}
}

func TestDisableWifi_LeavesOnlyTheNetworkOfThatCard(t *testing.T) {
	b := newSetupBox(t)
	b.twoWifiLines()
	b.change(func(ctx context.Context) (*ApplyView, error) { return b.uc.DisableWifi(ctx, "key-wlan1") })
	if _, old := b.sta.Known["STARLINK"]; old || b.sta.Connected["wlan1"] != "" || b.sta.Connected["wlan0"] != "Modem" {
		t.Errorf("still saved %v, joined %v", old, b.sta.Connected)
	}
	if got := b.iwdCards(); got != "wlan0" || !b.running("iwd") {
		t.Errorf("iwd has %q, runs %v", got, b.running("iwd"))
	}
}

func TestSetup_ForgetsTheWifiOfALineThatIsGone(t *testing.T) {
	b := newSetupBox(t)
	b.twoWifiLines()
	req := b.request()
	req.RequestID, req.Domestic = "req-2", b.overWifi("wlan1", "Modem", homePSK)
	b.settled(req)
	if _, old := b.sta.Known["STARLINK"]; old || b.sta.Known["Modem"] != homePSK || b.iwdCards() != "wlan1" {
		t.Errorf("still saved %v, iwd has %q", old, b.iwdCards())
	}
}

// pickySta refuses a wrong password, after iwd has saved it.
type pickySta struct{ *system.FakeStationClient }

func (s pickySta) Connect(ctx context.Context, ifName, ssid, psk string) error {
	if err := s.FakeStationClient.Connect(ctx, ifName, ssid, psk); err != nil || psk == starPSK {
		return err
	}
	_ = s.Disconnect(ctx, ifName)
	return errors.New("Operation failed")
}

func TestSearch_AWrongPasswordLeavesTheLineItsOwn(t *testing.T) {
	b := newSetupBox(t)
	b.deps.Station = pickySta{b.sta}
	b.uc = b.start()
	// wlan0 is on no network
	b.be.AddrList = slices.DeleteFunc(b.be.AddrList, func(a system.Addr) bool { return a.IfName == "wlan0" })
	b.be.AddrList = append(b.be.AddrList, system.Addr{IfName: "wlan1", CIDR: "100.70.0.5/24"})
	req := b.request()
	req.Wifi, req.Starlink = nil, b.overWifi("wlan1", "STARLINK", starPSK)
	b.settled(req)
	if _, err := b.uc.JoinSetupWifi(context.Background(), b.ids["wlan0"], "STARLINK", "not the password", ""); err == nil {
		t.Fatal("joined with a wrong password")
	}
	if b.sta.Known["STARLINK"] != starPSK {
		t.Error("the line's own password is gone")
	}
	if b.sta.Connected["wlan1"] != "STARLINK" || b.iwdCards() != "wlan1" {
		t.Errorf("joined %v, iwd has %q", b.sta.Connected, b.iwdCards())
	}
}

// airSta sees the networks of a list, and knows which one each card is on.
type airSta struct {
	*system.FakeStationClient
	mu   sync.Mutex
	sees []string
}

func (s *airSta) Networks(_ context.Context, ifName string) ([]system.WifiNetwork, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	var out []system.WifiNetwork
	for _, name := range s.sees {
		out = append(out, system.WifiNetwork{SSID: name, Connected: s.Connected[ifName] == name})
	}
	return out, nil
}

// After a start iwd puts both cards on the network it likes best.
func TestCatchUp_BringsALineBackToItsOwnWifi(t *testing.T) {
	b := newSetupBox(t)
	sta := &airSta{FakeStationClient: b.sta, sees: []string{"Modem"}}
	b.deps.Station = sta
	b.uc = b.start()
	b.twoWifiLines()
	ctx := context.Background()
	b.sta.Connected["wlan1"] = "Modem"
	b.uc.catchUp(ctx)
	if b.sta.Connected["wlan1"] != "Modem" || len(b.sta.Scanned) != 1 || b.sta.Scanned[0] != "wlan1" {
		t.Errorf("its own isn't in sight: joined %v, looked with %v", b.sta.Connected, b.sta.Scanned)
	}
	sta.sees = append(sta.sees, "STARLINK")
	b.uc.catchUp(ctx)
	if b.sta.Connected["wlan1"] != "Modem" {
		t.Error("didn't wait for the scan")
	}
	b.uc.ownWifiNext = time.Time{}
	b.uc.catchUp(ctx)
	if b.sta.Connected["wlan1"] != "STARLINK" || b.sta.Connected["wlan0"] != "Modem" {
		t.Errorf("joined %v", b.sta.Connected)
	}
}
