package system

import (
	"context"
	"slices"
	"strings"
	"testing"
)

func threeNames() HostapdConfig {
	c := apConfig()
	c.Extra = []ExtraNetwork{
		{IfName: "nswifi2-1", BSSID: "02:00:00:00:00:01", SSID: "guests", PSK: "for the guests", Route: "vpn", Hidden: true},
		{IfName: "nswifi2-5", SSID: "cameras", PSK: "for the cameras", Guest: true},
	}
	return c
}

func TestRenderHostapd_SeveralNames(t *testing.T) {
	got, err := RenderHostapd(threeNames())
	if err != nil {
		t.Fatal(err)
	}
	parts := strings.Split(got, "\nbss=")
	if len(parts) != 3 {
		t.Fatalf("%d networks in:\n%s", len(parts), got)
	}
	for i, want := range [][]string{
		{"interface=wlp3s0\n", "ssid=nasnet\n", "channel=6\n", "wpa_passphrase=correct horse battery staple\n"},
		{"nswifi2-1\n", "bssid=02:00:00:00:00:01\n", "bridge=lan0\n", "ssid=guests\n", "ignore_broadcast_ssid=1\n", "wpa=2\n", "wpa_passphrase=for the guests\n"},
		{"nswifi2-5\n", "bridge=nsguest0\nap_isolate=1\n", "ssid=cameras\n", "wpa=2\n", "wpa_passphrase=for the cameras\n"},
	} {
		for _, w := range want {
			if !strings.Contains(parts[i], w) {
				t.Errorf("network %d lacks %q:\n%s", i, w, parts[i])
			}
		}
	}
	if strings.Contains(parts[2], "bssid=") || strings.Contains(parts[2], "ignore_broadcast") {
		t.Errorf("one network's settings are in the next:\n%s", parts[2])
	}
	if strings.Contains(parts[0]+parts[1], "ap_isolate") {
		t.Error("devices at home can't see each other")
	}
	for name, spoil := range map[string]func(*ExtraNetwork){
		"no password":  func(n *ExtraNetwork) { n.PSK = "" },
		"no name":      func(n *ExtraNetwork) { n.SSID = "" },
		"a line break": func(n *ExtraNetwork) { n.SSID = "a\nwpa=0" },
	} {
		c := threeNames()
		spoil(&c.Extra[1])
		if _, err := RenderHostapd(c); err == nil {
			t.Errorf("%s was let through", name)
		}
	}
}

// A new panel has to know what the old one put on the air.
func TestHostapd_Serves(t *testing.T) {
	h, _ := testHostapd(t)
	if err := h.EnsureAll(context.Background(), []APUnit{{Config: threeNames(), Caps: apCapableRadio()}, secondAP()}); err != nil {
		t.Fatal(err)
	}
	want := []Served{{IfName: "wlp3s0"}, {IfName: "nswifi2-1", Route: "vpn"}, {IfName: "nswifi2-5", Guest: true}, {IfName: "wlp4s0"}}
	if got := h.Serves(); !slices.Equal(got, want) {
		t.Errorf("serves %+v", got)
	}
	if got := h.Cards(); !slices.Equal(got, []string{"wlp3s0", "wlp4s0"}) {
		t.Errorf("cards %v", got)
	}
}

func TestExtraBSSID(t *testing.T) {
	const zero = "00:00:00:00:00:00"
	for name, c := range map[string]struct {
		caps RadioCaps
		want []string
	}{
		"an ordinary card":             {RadioCaps{MAC: "00:c0:ca:11:22:33", MACMask: zero, MACs: []string{"00:c0:ca:11:22:33"}}, []string{"02:c0:ca:11:22:33", "06:c0:ca:11:22:33", "0a:c0:ca:11:22:33"}},
		"one that is local already":    {RadioCaps{MAC: "02:00:00:00:00:00", MACMask: zero}, []string{"06:00:00:00:00:00", "0a:00:00:00:00:00"}},
		"one that brings its own":      {RadioCaps{MAC: "00:0c:43:00:00:10", MACMask: zero, MACs: []string{"00:0c:43:00:00:10", "00:0c:43:00:00:11"}}, []string{"00:0c:43:00:00:11", "02:0c:43:00:00:10"}},
		"one that lists itself twice":  {RadioCaps{MAC: "02:00:00:00:01:00", MACMask: zero, MACs: []string{"02:00:00:00:01:00", "02:00:00:00:01:00"}}, []string{"06:00:00:00:01:00", "0a:00:00:00:01:00"}},
		"one that lists what we make":  {RadioCaps{MAC: "02:00:00:00:01:00", MACMask: zero, MACs: []string{"02:00:00:00:01:00", "0a:00:00:00:01:00"}}, []string{"0a:00:00:00:01:00", "06:00:00:00:01:00", "0e:00:00:00:01:00"}},
		"one that filters by the end":  {RadioCaps{MAC: "00:03:7f:12:00:08", MACMask: "00:00:00:00:00:07"}, []string{"00:03:7f:12:00:09", "00:03:7f:12:00:0a"}},
		"one that says nothing useful": {RadioCaps{}, []string{"", ""}},
	} {
		seen := map[string]bool{}
		for i, want := range c.want {
			got := ExtraBSSID(c.caps, i+1)
			if got != want || (got != "" && (seen[got] || got == c.caps.MAC)) {
				t.Errorf("%s, %d: %q, want %q", name, i+1, got, want)
			}
			seen[got] = true
		}
	}
}

// The name has to fit the kernel's 15 letters.
func TestExtraIfName(t *testing.T) {
	if n := ExtraIfName(1234, 9999); len(n) > 15 || !IsExtra(n) || IsExtra("wlan0") {
		t.Errorf("%q", n)
	}
}

func TestParseStationDump(t *testing.T) {
	got := parseStationDump("Station 02:00:00:00:02:00 (on wlan0)\n\tinactive time:\t1 ms\n\tsignal:  \t-47 [-50, -49] dBm\n\tsignal avg:\t-46 dBm\n\tconnected time:\t75 seconds\n" +
		"Station AA:BB:CC:00:11:22 (on wlan0)\n\ttx bitrate:\t6.5 MBit/s\n")
	if len(got) != 2 || got[0] != (WifiClient{"02:00:00:00:02:00", -47, 75}) || got[1].MAC != "aa:bb:cc:00:11:22" || got[1].SignalDBm != -100 {
		t.Errorf("%+v", got)
	}
}
