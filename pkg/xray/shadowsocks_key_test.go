package xray

import (
	"encoding/base64"
	"encoding/json"
	"strings"
	"testing"

	"github.com/nasnet-community/nasnet-panel-linux/internal/node/domain"
	_ "github.com/xtls/xray-core/app/dispatcher"
	_ "github.com/xtls/xray-core/app/proxyman/inbound"
	_ "github.com/xtls/xray-core/app/proxyman/outbound"
	"github.com/xtls/xray-core/core"
	"github.com/xtls/xray-core/infra/conf"
	_ "github.com/xtls/xray-core/proxy/freedom"
	_ "github.com/xtls/xray-core/proxy/shadowsocks_2022"
)

const testUUID = "0e4bd1a9-3c0c-4f5a-9d55-0a1c1b3f7f10"

// Xray itself has to take the config, not only our idea of it.
func TestShadowsocks2022UsersStartXray(t *testing.T) {
	for method, size := range map[string]int{"2022-blake3-aes-128-gcm": 16, "2022-blake3-aes-256-gcm": 32} {
		server := base64.StdEncoding.EncodeToString(make([]byte, size))
		inb, _ := buildOneInbound(t, domain.Inbound{
			Tag: "ss", Protocol: "shadowsocks", Port: 8388, Listen: "127.0.0.1", Network: "tcp",
			ShadowsocksSettings: &domain.ShadowsocksSettings{Method: method, Password: server, Network: "tcp,udp"},
		}, map[string][]*User{"ss": {{Email: "one@test", UUID: testUUID}, {Email: "two@test", UUID: "not-a-uuid"}}})
		raw, err := json.Marshal(map[string]any{"inbounds": []any{inb}, "outbounds": []any{map[string]any{"protocol": "freedom"}}})
		if err != nil {
			t.Fatal(err)
		}
		var c conf.Config
		if err := json.Unmarshal(raw, &c); err != nil {
			t.Fatal(err)
		}
		pb, err := c.Build()
		if err != nil {
			t.Fatalf("%s: %v", method, err)
		}
		if _, err := core.New(pb); err != nil {
			t.Fatalf("%s: xray refuses it: %v", method, err)
		}
	}
}

func TestShadowsocksUserKey(t *testing.T) {
	key16 := base64.StdEncoding.EncodeToString([]byte("0123456789abcdef"))
	if got := ShadowsocksUserKey("2022-blake3-aes-128-gcm", key16); got != key16 {
		t.Errorf("a ready key was changed to %q", got)
	}
	if got := ShadowsocksUserKey("aes-256-gcm", testUUID); got != testUUID {
		t.Errorf("an older method got %q", got)
	}
	if a, b := ShadowsocksUserKey("2022-blake3-aes-256-gcm", testUUID), ShadowsocksUserKey("2022-blake3-aes-256-gcm", testUUID); a != b {
		t.Error("the key isn't stable")
	}
}

func TestShadowsocksLinkCarriesBothKeys(t *testing.T) {
	method, server := "2022-blake3-aes-128-gcm", base64.StdEncoding.EncodeToString(make([]byte, 16))
	link, err := GenerateConfigLink(&InboundInfo{Protocol: "shadowsocks", Port: 8388, SSMethod: method, SSPassword: server}, testUUID, "203.0.113.8", "My phone")
	if err != nil {
		t.Fatal(err)
	}
	user, rest, ok := strings.Cut(strings.TrimPrefix(link, "ss://"), "@")
	if !ok || rest != "203.0.113.8:8388#My%20phone" {
		t.Fatalf("link %q", link)
	}
	raw, err := base64.RawURLEncoding.DecodeString(user)
	if err != nil {
		t.Fatal(err)
	}
	if want := method + ":" + server + ":" + ShadowsocksUserKey(method, testUUID); string(raw) != want {
		t.Fatalf("user part %q, want %q", raw, want)
	}
}
