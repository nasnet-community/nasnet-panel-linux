package http

import (
	"context"
	"encoding/json"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
	homevpn "github.com/nasnet-community/nasnet-panel-linux/internal/homevpn/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/network/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/network/usecase"
)

// stubSetup is the setup half of the stub usecase.
type stubSetup struct {
	req         domain.SetupRequest
	verdicts    []domain.Verdict
	run         *domain.SetupRun
	err         error
	confirmed   uint
	confirmedBy domain.Caller
	undone      int
	setupCalled bool
}

func (s *stubSetup) PlanSetup(_ context.Context, req domain.SetupRequest) (*usecase.SetupPlanView, error) {
	s.req = req
	return &usecase.SetupPlanView{Ops: []string{"a"}, Verdicts: []domain.Verdict{}, PanelURLs: []string{}}, s.err
}

func (s *stubSetup) ApplySetup(_ context.Context, req domain.SetupRequest) ([]domain.Verdict, *domain.SetupRun, error) {
	s.req, s.setupCalled = req, true
	return s.verdicts, s.run, s.err
}

func (s *stubSetup) SetupRun(context.Context) (*domain.SetupRun, error) { return s.run, s.err }

func (s *stubSetup) CurrentSetup(context.Context) (*domain.SetupRequest, error) {
	return &domain.SetupRequest{Setup: domain.SetupTwoLines}, s.err
}

func (s *stubSetup) ConfirmSetup(ctx context.Context, id uint) error {
	s.confirmed = id
	s.confirmedBy, _ = domain.CallerFrom(ctx)
	return s.err
}

func (s *stubSetup) UndoSetup(context.Context) (*domain.SetupRun, error) {
	s.undone++
	return s.run, s.err
}

func (s *stubSetup) ConfirmByToken(context.Context, string) error { return s.err }
func (s *stubSetup) StartSetupWatch(context.Context)              {}

func setupCall(t *testing.T, uc *stubUsecase, method, path, body string) *httptest.ResponseRecorder {
	t.Helper()
	return callFromALine(t, uc, method, "/setup"+path, body)
}

func callFromALine(t *testing.T, uc *stubUsecase, method, path, body string) *httptest.ResponseRecorder {
	t.Helper()
	gin.SetMode(gin.TestMode)
	r := gin.New()
	NewHandler(uc, true).RegisterRoutes(r.Group("/api/v1"))
	req := httptest.NewRequest(method, "http://192.168.1.34:9761/api/v1/network"+path, strings.NewReader(body))
	req.RemoteAddr = "192.168.1.20:50000"
	req.Header.Set("X-Forwarded-For", "10.9.9.9")
	req = req.WithContext(context.WithValue(req.Context(), http.LocalAddrContextKey,
		net.Addr(&net.TCPAddr{IP: net.ParseIP("192.168.1.34"), Port: 9761})))
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)
	return w
}

func TestSetupApply_AnswersBeforeTheWorkAndKnowsTheCaller(t *testing.T) {
	uc := &stubUsecase{}
	uc.run = &domain.SetupRun{ID: "r1", Phase: domain.SetupApplying, ConfirmToken: "once"}
	w := setupCall(t, uc, http.MethodPost, "/apply", `{"setup":"starlink_only","starlink":{"interface_id":2,"label":"Starlink"}}`)
	if w.Code != http.StatusAccepted {
		t.Fatalf("code %d: %s", w.Code, w.Body)
	}
	var got struct {
		Data domain.SetupRun `json:"data"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &got); err != nil || got.Data.ID != "r1" || got.Data.ConfirmToken != "once" {
		t.Fatalf("body %s (%v)", w.Body, err)
	}
	want := domain.Caller{Peer: "192.168.1.20", Local: "192.168.1.34", Host: "192.168.1.34:9761"}
	if uc.req.Caller != want {
		t.Fatalf("caller = %+v, want %+v (a header must not decide it)", uc.req.Caller, want)
	}
}

func TestSetupApply_VerdictsAndConflicts(t *testing.T) {
	uc := &stubUsecase{}
	uc.verdicts = []domain.Verdict{{Rule: "setup_wifi", Level: domain.LevelReject, Message: "no", Field: "wifi.ssid"}}
	w := setupCall(t, uc, http.MethodPost, "/apply", `{"setup":"two_lines"}`)
	if w.Code != http.StatusBadRequest || !strings.Contains(w.Body.String(), `"field":"wifi.ssid"`) {
		t.Fatalf("code %d: %s", w.Code, w.Body)
	}
	for _, err := range []error{domain.ErrSetupRunning, domain.ErrChangeWaiting, homevpn.ErrBusy, homevpn.ErrNetworkBusy} {
		uc.err = err
		if w := setupCall(t, uc, http.MethodPost, "/apply", `{}`); w.Code != http.StatusConflict {
			t.Fatalf("%v: code %d", err, w.Code)
		}
	}
}

func TestSetup_ABrokenBodyIsNotRepeated(t *testing.T) {
	uc := &stubUsecase{}
	w := setupCall(t, uc, http.MethodPost, "/apply", `{"wifi":{"psk":12345678}}`)
	if w.Code != http.StatusBadRequest || strings.Contains(w.Body.String(), "psk") || uc.setupCalled {
		t.Fatalf("code %d: %s", w.Code, w.Body)
	}
}

func TestSetup_ReadConfirmUndo(t *testing.T) {
	uc := &stubUsecase{}
	uc.run = &domain.SetupRun{Phase: domain.SetupIdle, Steps: []domain.SetupStep{}, PanelURLs: []string{}}
	w := setupCall(t, uc, http.MethodGet, "/run", "")
	if w.Code != http.StatusOK || w.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("run: %d %v", w.Code, w.Header())
	}
	for _, field := range []string{`"phase":"idle"`, `"started_at":null`, `"deadline_unix":null`, `"error":null`, `"request":null`, `"steps":[]`} {
		if !strings.Contains(w.Body.String(), field) {
			t.Errorf("run misses %s: %s", field, w.Body)
		}
	}
	if w := setupCall(t, uc, http.MethodGet, "/current", ""); w.Code != http.StatusOK {
		t.Fatalf("current: %d", w.Code)
	}
	if w := setupCall(t, uc, http.MethodPost, "/confirm", `{"plan_id":7}`); w.Code != http.StatusOK || uc.confirmed != 7 {
		t.Fatalf("confirm: %d %d", w.Code, uc.confirmed)
	}
	if w := setupCall(t, uc, http.MethodPost, "/undo", ""); w.Code != http.StatusOK || uc.undone != 1 {
		t.Fatalf("undo: %d", w.Code)
	}
	uc.err = domain.ErrNothingWaiting
	if w := setupCall(t, uc, http.MethodPost, "/undo", ""); w.Code != http.StatusConflict {
		t.Fatalf("undo with nothing waiting: %d", w.Code)
	}
}

// Where a yes comes from decides if it counts, and a header must not say it.
func TestConfirm_SaysWhoAsks(t *testing.T) {
	for path, code := range map[string]int{"/setup/confirm": http.StatusConflict, "/confirm": http.StatusBadRequest} {
		uc := &stubUsecase{}
		uc.err, uc.confirmErr = domain.ErrKeepFromHome, domain.ErrKeepFromHome
		w := callFromALine(t, uc, http.MethodPost, path, "{}")
		if w.Code != code || !strings.Contains(w.Body.String(), domain.ErrKeepFromHome.Error()) {
			t.Errorf("%s: %d %s", path, w.Code, w.Body)
		}
		if by := uc.confirmedBy; by.Peer != "192.168.1.20" || by.Local != "192.168.1.34" {
			t.Errorf("%s: asked by %+v", path, by)
		}
	}
}
