package system

import (
	"reflect"
	"testing"
	"time"

	"github.com/godbus/dbus/v5"
)

const iwDev = `phy#3
	Interface wlx02005e005301
		ifindex 9
		wdev 0x300000001
		addr 02:00:5e:00:53:01
		type AP
		txpower 20.00 dBm
phy#1
	Unnamed/non-netdev interface
		wdev 0x100000002
		addr 02:00:5e:00:53:03
		type P2P-device
	Interface wlp3s0
		ifindex 4
		wdev 0x100000001
		addr 02:00:5e:00:53:02
		ssid \xd8\xae\xd8\xa7\xd9\x86\xd9\x87 2
		type AP
		channel 6 (2437 MHz), width: 20 MHz, center1: 2437 MHz
phy#0
	Interface wlan0
		ifindex 3
		wdev 0x1
		addr 02:00:5e:00:53:04
		ssid Cafe
		type managed
`

func TestParseIWDev(t *testing.T) {
	want := map[string]string{"wlx02005e005301": "", "wlp3s0": "خانه 2"}
	if got := parseIWDev(iwDev); !reflect.DeepEqual(got, want) {
		t.Errorf("%q, want %q", got, want)
	}
}

func TestParseUnits(t *testing.T) {
	const up = 100 * time.Second
	for name, c := range map[string]struct {
		show string
		want UnitNow
	}{
		"running":       {"ActiveState=active\nSubState=running\nNRestarts=0\nActiveEnterTimestampMonotonic=40000000", UnitNow{UnitRunning, 60 * time.Second}},
		"first start":   {"ActiveState=activating\nSubState=start\nNRestarts=0", UnitNow{State: UnitStarting}},
		"dies again":    {"ActiveState=activating\nSubState=auto-restart\nNRestarts=0", UnitNow{State: UnitStopped}},
		"tried again":   {"ActiveState=activating\nSubState=start\nNRestarts=3", UnitNow{State: UnitStopped}},
		"gave up":       {"ActiveState=failed\nSubState=failed", UnitNow{State: UnitStopped}},
		"never started": {"ActiveState=inactive\nSubState=dead", UnitNow{State: UnitStopped}},
	} {
		got := parseUnits("Id=iwd.service\nActiveState=active\nActiveEnterTimestampMonotonic=0\n\nId=hostapd.service\n"+c.show+"\n", up)
		if got["hostapd.service"] != c.want || got["iwd.service"].State != UnitRunning {
			t.Errorf("%s: %+v, want %+v", name, got, c.want)
		}
	}
	if got := parseUnits("", up)["hostapd.service"]; got.State != "" {
		t.Errorf("no answer reads as %q", got.State)
	}
}

func TestStationsOf(t *testing.T) {
	v := dbus.MakeVariant
	type props = map[string]dbus.Variant
	path := func(s string) dbus.Variant { return v(dbus.ObjectPath("/net/connman/iwd" + s)) }
	got := stationsOf(map[dbus.ObjectPath]map[string]map[string]dbus.Variant{
		"/net/connman/iwd/0/3": {"net.connman.iwd.Device": props{"Name": v("wlan0")},
			"net.connman.iwd.Station": props{"State": v("connected"), "ConnectedNetwork": path("/0/3/a_psk")}},
		"/net/connman/iwd/0/3/a_psk": {"net.connman.iwd.Network": props{"Name": v("Cafe"), "Device": path("/0/3")}},
		"/net/connman/iwd/1/4": {"net.connman.iwd.Device": props{"Name": v("wlan1")},
			"net.connman.iwd.Station": props{"State": v("disconnected")}},
		"/net/connman/iwd/1/4/b_psk": {"net.connman.iwd.Network": props{"Name": v("Garden"), "Device": path("/1/4")}},
		"/net/connman/iwd/2/5":       {"net.connman.iwd.Device": props{"Name": v("wlan2")}},
	})
	want := map[string]StationNow{
		"wlan0": {State: "connected", Network: "Cafe", Sees: []string{"Cafe"}},
		"wlan1": {State: "disconnected", Sees: []string{"Garden"}},
	}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("%+v, want %+v", got, want)
	}
}
