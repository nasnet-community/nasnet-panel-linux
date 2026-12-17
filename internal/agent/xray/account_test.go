package xray

import (
	"testing"

	"github.com/xtls/xray-core/common/serial"
	"github.com/xtls/xray-core/proxy/trojan"
	"github.com/xtls/xray-core/proxy/vless"
	"github.com/xtls/xray-core/proxy/vmess"
)

// ListUsers reports a client's id so a hub can tell a stale one from the right
// one; only VLESS and VMess have an id to report.
func TestAccountIDIsTheIdOfAVLESSOrVMessClient(t *testing.T) {
	const id = "8f2c1e0a-3b4d-4c5e-9f60-718293a4b5c6"
	for name, tc := range map[string]struct {
		account *serial.TypedMessage
		want    string
	}{
		"vless":  {serial.ToTypedMessage(&vless.Account{Id: id, Flow: "xtls-rprx-vision"}), id},
		"vmess":  {serial.ToTypedMessage(&vmess.Account{Id: id}), id},
		"trojan": {serial.ToTypedMessage(&trojan.Account{Password: "secret"}), ""},
		"none":   {nil, ""},
		"broken": {&serial.TypedMessage{Type: "no.such.Type"}, ""},
	} {
		if got := accountID(tc.account); got != tc.want {
			t.Errorf("%s: %q, want %q", name, got, tc.want)
		}
	}
}
