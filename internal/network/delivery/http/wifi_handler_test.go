package http

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
	auditDomain "github.com/nasnet-community/nasnet-panel-linux/internal/audit/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/network/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/network/system"
	"github.com/nasnet-community/nasnet-panel-linux/internal/network/usecase"
)

// json:"-" on the model is the only thing keeping the passphrase out of the
// radio list. This pins it against a refactor.
func TestListRadios_NeverCarriesAPSK(t *testing.T) {
	uc := &stubUsecase{radios: []usecase.RadioView{{
		Phy: "phy0", IfName: "wlp3s0", Key: "k2", Role: "lan", Mode: "ap",
		SupportsAP: true,
		Config: &domain.WifiConfig{InterfaceID: 2, Mode: "ap", SSID: "nasnet",
			PSK: "sekritsekrit", CountryCode: "IR", Band: "2g", Enabled: true},
	}}}
	w := do(t, newRouter(t, uc, true), "GET", "/api/v1/network/wifi/radios", "")
	if w.Code != http.StatusOK {
		t.Fatalf("status = %d: %s", w.Code, w.Body.String())
	}
	if strings.Contains(w.Body.String(), "sekritsekrit") {
		t.Fatalf("the PSK leaked into the radio list: %s", w.Body.String())
	}

	var env struct {
		Success bool                `json:"success"`
		Data    []usecase.RadioView `json:"data"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &env); err != nil {
		t.Fatal(err)
	}
	if !env.Success || len(env.Data) != 1 {
		t.Fatalf("envelope = %s", w.Body.String())
	}
	if env.Data[0].Config == nil || env.Data[0].Config.SSID != "nasnet" {
		t.Errorf("the rest of the intent was lost: %+v", env.Data[0].Config)
	}
}

func TestListRadios_ProbeFailureIs500(t *testing.T) {
	uc := &stubUsecase{radiosErr: errors.New("probe radios: no such phy")}
	w := do(t, newRouter(t, uc, true), "GET", "/api/v1/network/wifi/radios", "")
	if w.Code != http.StatusInternalServerError {
		t.Errorf("status = %d, want 500", w.Code)
	}
}

func TestEnableAP_PassesTheFormThrough(t *testing.T) {
	uc := &stubUsecase{}
	body := `{"interface_id":2,"ssid":"nasnet","psk":"hunter2hunter2",
		"band":"5g","hidden":true,"both_bands":true,"ssid_5g":"nasnet-5G"}`
	w := do(t, newRouter(t, uc, true), "PUT", "/api/v1/network/wifi/ap", body)
	if w.Code != http.StatusOK {
		t.Fatalf("status = %d: %s", w.Code, w.Body.String())
	}
	got := uc.wifiEnabled
	if got == nil {
		t.Fatal("the usecase never saw the config")
	}
	if got.InterfaceID != 2 || got.SSID != "nasnet" || got.PSK != "hunter2hunter2" {
		t.Errorf("form lost: %+v", got)
	}
	if got.Band != "5g" || !got.Hidden || !got.BothBands || got.SSID5G != "nasnet-5G" {
		t.Errorf("radio settings lost: %+v", got)
	}
	// The apply view is what arms the countdown in the UI
	if !strings.Contains(w.Body.String(), "confirm_deadline_unix") {
		t.Errorf("no apply view: %s", w.Body.String())
	}
}

// Same protocol as every other apply: 400 with verdicts the UI renders
func TestEnableAP_RejectionCarriesVerdicts(t *testing.T) {
	uc := &stubUsecase{wifiVerdicts: []domain.Verdict{
		{Rule: "V39", Level: domain.LevelReject, Message: "the passphrase must be 8-63 characters"},
	}}
	body := `{"interface_id":2,"ssid":"nasnet","psk":"short","country_code":"IR","band":"2g"}`
	w := do(t, newRouter(t, uc, true), "PUT", "/api/v1/network/wifi/ap", body)
	if w.Code != http.StatusBadRequest {
		t.Fatalf("status = %d, want 400: %s", w.Code, w.Body.String())
	}
	var env struct {
		Success  bool             `json:"success"`
		Verdicts []domain.Verdict `json:"verdicts"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &env); err != nil {
		t.Fatal(err)
	}
	if env.Success || len(env.Verdicts) != 1 || env.Verdicts[0].Rule != "V39" {
		t.Errorf("verdicts lost: %s", w.Body.String())
	}
}

func TestEnableAP_MissingFieldsAre400(t *testing.T) {
	uc := &stubUsecase{}
	for _, body := range []string{
		`{"ssid":"nasnet","band":"2g"}`,  // no interface
		`{"interface_id":2,"band":"2g"}`, // no ssid
	} {
		w := do(t, newRouter(t, uc, true), "PUT", "/api/v1/network/wifi/ap", body)
		if w.Code != http.StatusBadRequest {
			t.Errorf("body %s gave status %d, want 400", body, w.Code)
		}
	}
}

// Nobody chooses a country or a channel, so a page from before the update can't either.
func TestEnableAP_TakesNoCountryAndNoChannel(t *testing.T) {
	uc := &stubUsecase{}
	w := do(t, newRouter(t, uc, true), "PUT", "/api/v1/network/wifi/ap",
		`{"interface_id":2,"ssid":"nasnet","psk":"hunter2hunter2","both_bands":true,"country_code":"DE","channel":52}`)
	if w.Code != http.StatusOK {
		t.Fatalf("status = %d: %s", w.Code, w.Body.String())
	}
	got := uc.wifiEnabled
	if got == nil || !got.BothBands || got.CountryCode != "" || got.Channel != 0 {
		t.Errorf("config = %+v", got)
	}
}

type auditLog struct {
	auditDomain.AuditLogUsecase
	entries []auditDomain.AuditLog
}

func (a *auditLog) Log(_ context.Context, e *auditDomain.AuditLog) { a.entries = append(a.entries, *e) }

func TestWifiPassword_IsWrittenDown(t *testing.T) {
	uc := &stubUsecase{wifiPassword: &usecase.WifiPasswordView{SSID: "nasnet", PSK: "hunter2hunter2"}}
	log := &auditLog{}
	r := gin.New()
	h := NewHandler(uc, true)
	h.SetAuditUC(log)
	h.RegisterRoutes(r.Group("/api/v1"))

	w := do(t, r, "GET", "/api/v1/network/wifi/k2/password", "")
	if w.Code != http.StatusOK || w.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("status = %d, headers = %v", w.Code, w.Header())
	}
	if want := `{"data":{"ssid":"nasnet","psk":"hunter2hunter2"},"success":true}`; w.Body.String() != want {
		t.Errorf("body = %s", w.Body.String())
	}
	if uc.wifiPassKey != "k2" || len(log.entries) != 1 {
		t.Fatalf("key = %q, log = %+v", uc.wifiPassKey, log.entries)
	}
	e := log.entries[0]
	if e.Action != "network.view_wifi_password" || strings.Contains(e.NewValues, "hunter2") {
		t.Errorf("entry = %+v", e)
	}
}

func TestWifiPassword_NoLogNoPassword(t *testing.T) {
	uc := &stubUsecase{wifiPassword: &usecase.WifiPasswordView{SSID: "nasnet", PSK: "hunter2hunter2"}}
	w := do(t, newRouter(t, uc, true), "GET", "/api/v1/network/wifi/k2/password", "")
	if w.Code != http.StatusServiceUnavailable || strings.Contains(w.Body.String(), "hunter2") {
		t.Errorf("status = %d: %s", w.Code, w.Body.String())
	}
}

// A role refusal is the operator's input, not our fault
func TestEnableAP_RoleRefusalIs400(t *testing.T) {
	uc := &stubUsecase{wifiEnableErr: errors.New("wlp3s0 is a station uplink, so it cannot beacon")}
	body := `{"interface_id":2,"ssid":"nasnet","psk":"hunter2hunter2","country_code":"IR","band":"2g"}`
	w := do(t, newRouter(t, uc, true), "PUT", "/api/v1/network/wifi/ap", body)
	if w.Code != http.StatusBadRequest {
		t.Errorf("status = %d, want 400", w.Code)
	}
	if !strings.Contains(w.Body.String(), "station uplink") {
		t.Errorf("the reason was dropped: %s", w.Body.String())
	}
}

func TestScanWifi_PassesTheKeyThrough(t *testing.T) {
	uc := &stubUsecase{wifiNets: []system.WifiNetwork{
		{SSID: "upstream-net", Security: "WPA2", SignalDBm: -48, Known: true},
	}}
	w := do(t, newRouter(t, uc, true), "POST", "/api/v1/network/wifi/scan/k2", "")
	if w.Code != http.StatusOK {
		t.Fatalf("status = %d: %s", w.Code, w.Body.String())
	}
	if uc.wifiScanned != "k2" {
		t.Errorf("key = %q", uc.wifiScanned)
	}
	if !strings.Contains(w.Body.String(), "upstream-net") {
		t.Errorf("results lost: %s", w.Body.String())
	}
}

func TestConnectWifi_PassesCredentialsThrough(t *testing.T) {
	uc := &stubUsecase{}
	w := do(t, newRouter(t, uc, true), "POST", "/api/v1/network/wifi/connect/k2",
		`{"ssid":"upstream-net","psk":"hunter2hunter2"}`)
	if w.Code != http.StatusOK {
		t.Fatalf("status = %d: %s", w.Code, w.Body.String())
	}
	if uc.wifiConnected != [3]string{"k2", "upstream-net", "hunter2hunter2"} {
		t.Errorf("got %v", uc.wifiConnected)
	}
	// The passphrase went in; it must not come back out
	if strings.Contains(w.Body.String(), "hunter2hunter2") {
		t.Errorf("the PSK was echoed: %s", w.Body.String())
	}
}

func TestConnectWifi_NoSSIDIs400(t *testing.T) {
	w := do(t, newRouter(t, &stubUsecase{}, true), "POST",
		"/api/v1/network/wifi/connect/k2", `{"psk":"hunter2hunter2"}`)
	if w.Code != http.StatusBadRequest {
		t.Errorf("status = %d, want 400", w.Code)
	}
}

func TestDisableWifi_PassesTheKeyThrough(t *testing.T) {
	uc := &stubUsecase{}
	w := do(t, newRouter(t, uc, true), "DELETE", "/api/v1/network/wifi/k2", "")
	if w.Code != http.StatusOK {
		t.Fatalf("status = %d: %s", w.Code, w.Body.String())
	}
	if uc.wifiDisabled != "k2" {
		t.Errorf("key = %q", uc.wifiDisabled)
	}
}

// Router mode off 404s the whole subtree
func TestWifiRoutes_404WithRouterModeOff(t *testing.T) {
	r := newRouter(t, &stubUsecase{}, false)
	for _, tc := range []struct{ method, path string }{
		{"GET", "/api/v1/network/wifi/radios"},
		{"PUT", "/api/v1/network/wifi/ap"},
		{"POST", "/api/v1/network/wifi/scan/k2"},
	} {
		if w := do(t, r, tc.method, tc.path, "{}"); w.Code != http.StatusNotFound {
			t.Errorf("%s %s = %d, want 404", tc.method, tc.path, w.Code)
		}
	}
}

func TestWifiNetworks_AddChangeDelete(t *testing.T) {
	uc := &stubUsecase{addedWifi: []usecase.WifiNetworkView{{WifiNetwork: domain.WifiNetwork{ID: 4, SSID: "guests", PSK: "sekritsekrit"}}}}
	r := newRouter(t, uc, true)
	w := do(t, r, "GET", "/api/v1/network/wifi-networks", "")
	if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), "guests") || strings.Contains(w.Body.String(), "sekrit") {
		t.Fatalf("list: %d %s", w.Code, w.Body.String())
	}
	body := `{"ssid":"guests","psk":"hunter2hunter2","band":"both","route":"vpn","hidden":true,"guest":true,"enabled":true}`
	for method, path := range map[string]string{"POST": "", "PUT": "/4"} {
		w = do(t, r, method, "/api/v1/network/wifi-networks"+path, body)
		got := uc.savedWifi
		if w.Code != http.StatusOK || got == nil || got.SSID != "guests" || got.PSK != "hunter2hunter2" || got.Band != "both" ||
			got.Route != "vpn" || !got.Hidden || !got.Guest || !got.Enabled || (got.ID == 4) != (method == "PUT") {
			t.Errorf("%s: %d %+v", method, w.Code, got)
		}
	}
	if w = do(t, r, "DELETE", "/api/v1/network/wifi-networks/4", ""); w.Code != http.StatusOK || uc.deletedWifi != 4 {
		t.Errorf("delete: %d, %d", w.Code, uc.deletedWifi)
	}
	for _, c := range [][3]string{{"DELETE", "/0", ""}, {"PUT", "/x", body}, {"POST", "", `{"psk":"hunter2hunter2"}`}} {
		if w = do(t, r, c[0], "/api/v1/network/wifi-networks"+c[1], c[2]); w.Code != http.StatusBadRequest {
			t.Errorf("%v gave %d", c, w.Code)
		}
	}
}

func TestWifiNetworkPassword_IsWrittenDown(t *testing.T) {
	uc := &stubUsecase{wifiPassword: &usecase.WifiPasswordView{SSID: "guests", PSK: "hunter2hunter2"}}
	if w := do(t, newRouter(t, uc, true), "GET", "/api/v1/network/wifi-networks/4/password", ""); w.Code != http.StatusServiceUnavailable {
		t.Errorf("no log, yet %d", w.Code)
	}
	log, r, h := &auditLog{}, gin.New(), NewHandler(uc, true)
	h.SetAuditUC(log)
	h.RegisterRoutes(r.Group("/api/v1"))
	w := do(t, r, "GET", "/api/v1/network/wifi-networks/4/password", "")
	if w.Code != http.StatusOK || w.Header().Get("Cache-Control") != "no-store" || len(log.entries) != 1 {
		t.Fatalf("%d, %+v", w.Code, log.entries)
	}
	if e := log.entries[0]; e.NewValues != `{"network":4,"ssid":"guests"}` {
		t.Errorf("entry = %s", e.NewValues)
	}
}

func TestDisableAP_IsNotACardCalledAP(t *testing.T) {
	uc := &stubUsecase{}
	if w := do(t, newRouter(t, uc, true), "DELETE", "/api/v1/network/wifi/ap", ""); w.Code != http.StatusOK || uc.wifiDisabled != "all" {
		t.Errorf("%d, turned off %q", w.Code, uc.wifiDisabled)
	}
}
