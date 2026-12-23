package http

import (
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/nasnet-community/nasnet-panel-linux/internal/network/usecase"
)

func detectStub() *stubUsecase {
	at := time.Date(2026, 12, 22, 10, 0, 0, 0, time.UTC)
	id := uint(2)
	return &stubUsecase{detectView: &usecase.DetectView{
		State: "done", StartedAt: &at, DishFound: true,
		Ports: []usecase.DetectPort{{InterfaceID: 2, IfName: "enp2s0", Kind: "ethernet", Dish: true}},
		Suggestion: usecase.DetectSuggestion{Setup: "starlink_only", StarlinkID: &id,
			HomeIDs: []uint{}, Sure: true},
	}}
}

// The page is typed against these names, so a renamed field breaks it quietly.
func TestDetectState_FieldNames(t *testing.T) {
	w := do(t, newRouter(t, detectStub(), true), "GET", "/api/v1/network/setup/detect", "")
	if w.Code != http.StatusOK {
		t.Fatalf("status = %d: %s", w.Code, w.Body.String())
	}
	var env struct {
		Data map[string]json.RawMessage `json:"data"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &env); err != nil {
		t.Fatal(err)
	}
	for _, k := range []string{"state", "started_at", "seconds_left", "dish_found", "ports", "suggestion"} {
		if _, ok := env.Data[k]; !ok {
			t.Errorf("no %q in %s", k, w.Body.String())
		}
	}
	var ports []map[string]json.RawMessage
	if err := json.Unmarshal(env.Data["ports"], &ports); err != nil || len(ports) != 1 {
		t.Fatalf("ports = %s", env.Data["ports"])
	}
	for _, k := range strings.Fields(`interface_id key if_name kind driver speed_mbit cable cable_changed_at
		state address gateway public_ip dish reaches guess reason you role`) {
		if _, ok := ports[0][k]; !ok {
			t.Errorf("no %q on a port", k)
		}
	}
	if len(ports[0]) != 18 {
		t.Errorf("%d fields on a port, want 18", len(ports[0]))
	}
	want := `{"setup":"starlink_only","domestic_id":null,"starlink_id":2,"home_ids":[],"sure":true}`
	if string(env.Data["suggestion"]) != want {
		t.Errorf("suggestion = %s", env.Data["suggestion"])
	}
	if string(env.Data["started_at"]) != `"2026-12-22T10:00:00Z"` {
		t.Errorf("started_at = %s", env.Data["started_at"])
	}
}

func TestStartDetect_BodyIsOptional(t *testing.T) {
	uc := detectStub()
	r := newRouter(t, uc, true)
	if w := do(t, r, "POST", "/api/v1/network/setup/detect", ""); w.Code != http.StatusAccepted {
		t.Errorf("no body = %d: %s", w.Code, w.Body.String())
	}
	if w := do(t, r, "POST", "/api/v1/network/setup/detect", `{"force":true}`); w.Code != http.StatusAccepted || !uc.detectForce {
		t.Errorf("force = %d, passed on = %v", w.Code, uc.detectForce)
	}
	if w := do(t, r, "POST", "/api/v1/network/setup/detect", `{"force":"x"}`); w.Code != http.StatusBadRequest {
		t.Errorf("nonsense = %d, want 400", w.Code)
	}
}

func TestStartDetect_BusyIs409(t *testing.T) {
	uc := &stubUsecase{detectErr: usecase.ErrDetectBusy}
	w := do(t, newRouter(t, uc, true), "POST", "/api/v1/network/setup/detect", "")
	if w.Code != http.StatusConflict {
		t.Errorf("status = %d, want 409: %s", w.Code, w.Body.String())
	}
}

// Only a proxy on this box may say who is asking: the answer decides which
// port is left alone.
func TestDetect_WhoIsAsking(t *testing.T) {
	uc := detectStub()
	r := newRouter(t, uc, true)
	for _, tc := range []struct{ remote, forwarded, want string }{
		{"192.168.1.20:5555", "", "192.168.1.20"},
		{"192.168.1.20:5555", "10.0.0.9", "192.168.1.20"},
		{"127.0.0.1:5555", "192.168.1.30", "192.168.1.30"},
	} {
		req := httptest.NewRequest("GET", "/api/v1/network/setup/detect", nil)
		req.RemoteAddr = tc.remote
		if tc.forwarded != "" {
			req.Header.Set("X-Forwarded-For", tc.forwarded)
		}
		r.ServeHTTP(httptest.NewRecorder(), req)
		if uc.detectPeer != tc.want {
			t.Errorf("%+v: peer = %q", tc, uc.detectPeer)
		}
	}
}

func TestSetupWifi_ScanJoinLeave(t *testing.T) {
	uc := detectStub()
	r := newRouter(t, uc, true)
	w := do(t, r, "POST", "/api/v1/network/setup/wifi/scan", `{"interface_id":2}`)
	want := `{"data":{"networks":[{"ssid":"STARLINK","signal":"strong","secure":true,"starlink_like":true}]},"success":true}`
	if w.Code != http.StatusOK || w.Body.String() != want {
		t.Errorf("scan = %d %s", w.Code, w.Body.String())
	}
	w = do(t, r, "POST", "/api/v1/network/setup/wifi/join", `{"interface_id":2,"ssid":"STARLINK","psk":"hunter2hunter2"}`)
	if w.Code != http.StatusAccepted || uc.joined != [3]string{"2", "STARLINK", "hunter2hunter2"} {
		t.Errorf("join = %d, passed on %v", w.Code, uc.joined)
	}
	if strings.Contains(w.Body.String(), "hunter2") {
		t.Errorf("the password came back: %s", w.Body.String())
	}
	if w = do(t, r, "DELETE", "/api/v1/network/setup/wifi/join", ""); w.Code != http.StatusOK || uc.left != 1 {
		t.Errorf("leave = %d, left %d times", w.Code, uc.left)
	}
	uc.joinErr = errors.New("could not join \"STARLINK\": wrong password")
	if w = do(t, r, "POST", "/api/v1/network/setup/wifi/join", `{"interface_id":2,"ssid":"STARLINK"}`); w.Code != http.StatusBadRequest {
		t.Errorf("a refused join = %d, want 400", w.Code)
	}
}
