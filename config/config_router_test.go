package config

import (
	"os"
	"testing"
)

// Router mode is set only by nasnet-tool and never inferred.
func TestRouterMode_OffByDefault(t *testing.T) {
	os.Unsetenv("NASNET_ROUTER_MODE")
	if Load().Router.Enabled {
		t.Error("router mode defaulted to on")
	}
}

func TestRouterMode_OnlyExactlyOneEnablesIt(t *testing.T) {
	for _, v := range []string{"1", "true", "TRUE"} {
		t.Setenv("NASNET_ROUTER_MODE", v)
		if !Load().Router.Enabled {
			t.Errorf("NASNET_ROUTER_MODE=%q did not enable router mode", v)
		}
	}
	for _, v := range []string{"", "0", "no", "maybe"} {
		t.Setenv("NASNET_ROUTER_MODE", v)
		if Load().Router.Enabled {
			t.Errorf("NASNET_ROUTER_MODE=%q enabled router mode", v)
		}
	}
}

func TestRouterMode_NasNetDeviceIDIsEmptyByDefault(t *testing.T) {
	t.Setenv("NASNET_DEVICE_ID", "")
	if got := Load().Router.NasNetDeviceID; got != "" {
		t.Errorf("device ID = %q", got)
	}
	t.Setenv("NASNET_DEVICE_ID", " 6e6e7001-7631-6d6b-abcd-aaaabbbbcccc ")
	if got := Load().Router.NasNetDeviceID; got != "6e6e7001-7631-6d6b-abcd-aaaabbbbcccc" {
		t.Errorf("device ID = %q", got)
	}
}
