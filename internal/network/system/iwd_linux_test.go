//go:build linux

package system

import (
	"testing"

	"github.com/godbus/dbus/v5"
)

// With two Wi-Fi lines both cards see the same names.
func TestNetworkPathForSSID_StaysOnItsCard(t *testing.T) {
	net := func(name string) map[string]map[string]dbus.Variant {
		return map[string]map[string]dbus.Variant{iwdNetworkIface: {"Name": dbus.MakeVariant(name)}}
	}
	objects := iwdObjects{
		"/net/connman/iwd/0/3/63616665_psk":  net("cafe"),
		"/net/connman/iwd/1/4/63616665_psk":  net("cafe"),
		"/net/connman/iwd/1/4/6e657874_psk":  net("next"),
		"/net/connman/iwd/1/44/6f6e6c79_psk": net("only"),
	}
	for range 20 { // a map comes in any order
		for _, card := range []dbus.ObjectPath{"/net/connman/iwd/0/3", "/net/connman/iwd/1/4"} {
			if got, ok := networkPathForSSID(objects, card, "cafe"); !ok || got != card+"/63616665_psk" {
				t.Fatalf("on %s: %s %v", card, got, ok)
			}
		}
	}
	for _, name := range []string{"next", "only"} {
		if got, ok := networkPathForSSID(objects, "/net/connman/iwd/0/3", name); ok {
			t.Errorf("%q of another card: %s", name, got)
		}
	}
}
