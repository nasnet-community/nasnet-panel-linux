package usecase

import (
	"context"
	"testing"
	"time"

	"github.com/nasnet-community/nasnet-panel-linux/internal/network/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/network/system"
)

func running(d time.Duration) system.UnitNow {
	return system.UnitNow{State: system.UnitRunning, For: d}
}

// liveUsecase has one Wi-Fi card, k2 on wlp3s0, with a Wi-Fi saved for it.
func liveUsecase(t *testing.T, row domain.NetworkInterface, mode string, now system.WifiNow) *networkUsecase {
	t.Helper()
	u := wifiUsecase(t, []domain.NetworkInterface{row})
	u.Backend, u.WifiWatch = system.NewFakeBackend(), &system.FakeWifiWatch{Is: now}
	u.LANRepo = &stubLANRepo{cfg: &domain.LANConfig{Enabled: true, BridgeName: "lan0"}}
	u.WifiRepo.(*memWifiRepo).rows = []domain.WifiConfig{{ID: 1, InterfaceID: 2, Mode: mode, SSID: "Garden", Enabled: true}}
	return u
}

func liveOf(t *testing.T, u *networkUsecase) WifiLive {
	t.Helper()
	views, err := u.Radios(context.Background())
	if err != nil || len(views) == 0 {
		t.Fatalf("%d cards, %v", len(views), err)
	}
	return views[len(views)-1].Live
}

func TestWifiLive_TheHomeWifi(t *testing.T) {
	sends := func(name string) map[string]string { return map[string]string{"wlp3s0": name} }
	long, stopped := running(time.Hour), system.UnitNow{State: system.UnitStopped}
	for name, c := range map[string]struct {
		now  system.WifiNow
		want WifiLive
	}{
		"sends":                      {system.WifiNow{Hostapd: long, Sends: sends("Garden")}, WifiLive{State: "on", Network: "Garden"}},
		"hostapd is down":            {system.WifiNow{Hostapd: stopped, Sends: map[string]string{}}, WifiLive{State: "failed", Reason: "not_started"}},
		"hostapd is starting":        {system.WifiNow{Hostapd: system.UnitNow{State: system.UnitStarting}, Sends: map[string]string{}}, WifiLive{State: "starting"}},
		"looks for a channel":        {system.WifiNow{Hostapd: running(5 * time.Second), Sends: sends("")}, WifiLive{State: "starting"}},
		"runs but never sends":       {system.WifiNow{Hostapd: long, Sends: sends("")}, WifiLive{State: "failed", Reason: "not_started"}},
		"the card isn't in AP mode":  {system.WifiNow{Hostapd: long, Sends: map[string]string{}}, WifiLive{State: "failed", Reason: "not_started"}},
		"the kernel can't be asked":  {system.WifiNow{Hostapd: long}, WifiLive{State: "unknown"}},
		"systemd can't be asked":     {system.WifiNow{Sends: map[string]string{}}, WifiLive{State: "unknown"}},
		"nobody can be asked at all": {system.WifiNow{}, WifiLive{State: "unknown"}},
	} {
		u := liveUsecase(t, apRadioRow(), "ap", c.now)
		if got := liveOf(t, u); got != c.want {
			t.Errorf("%s: %+v, want %+v", name, got, c.want)
		}
		if home := u.homeNow(context.Background()); home.WifiLive != c.want || home.WifiName != "Garden" {
			t.Errorf("%s: the dashboard says %q %+v, want %+v", name, home.WifiName, home.WifiLive, c.want)
		}
	}
}

func TestWifiLive_AJoinedNetwork(t *testing.T) {
	is := func(st system.StationNow) map[string]system.StationNow {
		return map[string]system.StationNow{"wlp3s0": st}
	}
	long := running(time.Hour)
	for name, c := range map[string]struct {
		now  system.WifiNow
		want WifiLive
	}{
		"connected":              {system.WifiNow{IWD: long, Stations: is(system.StationNow{State: "connected", Network: "Garden"})}, WifiLive{State: "on", Network: "Garden"}},
		"on another network":     {system.WifiNow{IWD: long, Stations: is(system.StationNow{State: "connected", Network: "Cafe"})}, WifiLive{State: "on", Network: "Cafe"}},
		"on its way":             {system.WifiNow{IWD: long, Stations: is(system.StationNow{State: "connecting", Network: "Garden"})}, WifiLive{State: "starting"}},
		"just started":           {system.WifiNow{IWD: running(3 * time.Second), Stations: is(system.StationNow{State: "disconnected"})}, WifiLive{State: "starting"}},
		"in reach, not let in":   {system.WifiNow{IWD: long, Stations: is(system.StationNow{State: "disconnected", Sees: []string{"Cafe", "Garden"}})}, WifiLive{State: "failed", Reason: "refused"}},
		"out of reach":           {system.WifiNow{IWD: long, Stations: is(system.StationNow{State: "disconnected", Sees: []string{"Cafe"}})}, WifiLive{State: "failed", Reason: "out_of_reach"}},
		"iwd is down":            {system.WifiNow{IWD: system.UnitNow{State: system.UnitStopped}}, WifiLive{State: "failed", Reason: "not_started"}},
		"iwd leaves the card":    {system.WifiNow{IWD: long, Stations: map[string]system.StationNow{}}, WifiLive{State: "failed", Reason: "not_started"}},
		"iwd doesn't answer":     {system.WifiNow{IWD: long}, WifiLive{State: "unknown"}},
		"systemd doesn't answer": {system.WifiNow{}, WifiLive{State: "unknown"}},
	} {
		if got := liveOf(t, liveUsecase(t, staRadioRow(), "station", c.now)); got != c.want {
			t.Errorf("%s: %+v, want %+v", name, got, c.want)
		}
	}
}

// The stick is out: its radio is gone from the kernel, the saved Wi-Fi isn't.
func TestWifiLive_AnUnpluggedCardIsStillShown(t *testing.T) {
	row := apRadioRow()
	row.Present, row.PhyName = false, ""
	u := liveUsecase(t, row, "ap", system.WifiNow{Hostapd: running(time.Hour), Sends: map[string]string{}})
	u.RadioProber = &system.FakeRadioProber{}
	want := WifiLive{State: "failed", Reason: "unplugged"}
	if home := u.homeNow(context.Background()); home.WifiLive != want {
		t.Errorf("the dashboard says %+v", home.WifiLive)
	}
	views, err := u.Radios(context.Background())
	if err != nil || len(views) != 1 {
		t.Fatalf("%d cards, %v", len(views), err)
	}
	if v := views[0]; v.Live != want || v.Key != "k2" || v.InterfaceID != 2 || v.Mode != "ap" || v.SupportsAP || v.Config == nil {
		t.Errorf("%+v", v)
	}
	// Nothing is missing once it is turned off.
	u.WifiRepo.(*memWifiRepo).rows[0].Enabled = false
	if views, _ := u.Radios(context.Background()); len(views) != 0 {
		t.Errorf("%+v", views)
	}
}

func TestWifiLive_OffAndOnItsWay(t *testing.T) {
	down := system.WifiNow{Hostapd: system.UnitNow{State: system.UnitStopped}, Sends: map[string]string{}}
	u := liveUsecase(t, apRadioRow(), "ap", down)
	if err := system.WriteMarker(u.Paths, system.Marker{Working: true}); err != nil {
		t.Fatal(err)
	}
	if got := liveOf(t, u); got.State != "starting" {
		t.Errorf("while the change is being made: %+v", got)
	}

	u = liveUsecase(t, apRadioRow(), "ap", down)
	u.LANRepo = &stubLANRepo{cfg: &domain.LANConfig{}}
	if got := liveOf(t, u); got != (WifiLive{State: "off", Reason: "no_home"}) {
		t.Errorf("without a home network: %+v", got)
	}

	u = liveUsecase(t, apRadioRow(), "ap", down)
	u.WifiRepo.(*memWifiRepo).rows[0].Enabled = false
	if got := liveOf(t, u); got != (WifiLive{State: "off"}) {
		t.Errorf("turned off: %+v", got)
	}
	if home := u.homeNow(context.Background()); home.WifiName != "" || home.WifiLive != (WifiLive{State: "off"}) {
		t.Errorf("the dashboard says %+v", home)
	}
}

// One card of two is enough for the home to have Wi-Fi.
func TestHomeWifi_OneOfTwoCardsWorks(t *testing.T) {
	gone := domain.NetworkInterface{ID: 1, Key: "k1", IfName: "wlan9", Source: "wifi_usb", Role: domain.RoleLANMember}
	u := liveUsecase(t, apRadioRow(), "ap", system.WifiNow{Hostapd: running(time.Hour), Sends: map[string]string{"wlp3s0": "Garden"}})
	u.IfRepo = &stubIfRepo{rows: []domain.NetworkInterface{gone, apRadioRow()}}
	u.WifiRepo.(*memWifiRepo).rows = []domain.WifiConfig{
		{ID: 2, InterfaceID: 1, Mode: "ap", SSID: "Garden", Enabled: true},
		{ID: 1, InterfaceID: 2, Mode: "ap", SSID: "Garden", Enabled: true}}
	if name, live := u.homeWifi(context.Background()); name != "Garden" || live.State != "on" {
		t.Errorf("%q %+v", name, live)
	}
	// A second Wi-Fi with another name doesn't bring this one back.
	u.WifiRepo.(*memWifiRepo).rows[0].SSID = "Attic"
	if name, live := u.homeWifi(context.Background()); name != "Attic" || live.State != "failed" {
		t.Errorf("%q %+v", name, live)
	}
}
