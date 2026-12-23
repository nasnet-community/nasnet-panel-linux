package http

import (
	"errors"
	"net/http"
	"strings"
	"testing"

	"github.com/nasnet-community/nasnet-panel-linux/internal/network/usecase"
)

func TestOverviewRoutes(t *testing.T) {
	uc := &stubUsecase{}
	r := newRouter(t, uc, true)
	for _, path := range []string{"overview", "history?hours=48", "events-feed?limit=500"} {
		w := do(t, r, "GET", "/api/v1/network/"+path, "")
		if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), `"success":true`) {
			t.Errorf("%s: %d %s", path, w.Code, w.Body)
		}
	}
	if uc.historyHours != 48 || uc.feedLimit != 100 {
		t.Errorf("hours %d, limit %d", uc.historyHours, uc.feedLimit)
	}
}

func TestRetryVPN(t *testing.T) {
	uc := &stubUsecase{retry: &usecase.VPNRetryView{NextTryUnix: 1797980000, EverySeconds: 120}}
	r := newRouter(t, uc, true)
	w := do(t, r, "POST", "/api/v1/network/vpn/retry", "")
	if w.Code != http.StatusAccepted || !strings.Contains(w.Body.String(), `"next_try_unix":1797980000`) {
		t.Errorf("%d %s", w.Code, w.Body)
	}
	uc.retryErr = usecase.ErrNoVPNOn
	if w := do(t, r, "POST", "/api/v1/network/vpn/retry", ""); w.Code != http.StatusConflict {
		t.Errorf("no VPN: %d", w.Code)
	}
	uc.retryErr = errors.New("disk")
	if w := do(t, r, "POST", "/api/v1/network/vpn/retry", ""); w.Code != http.StatusInternalServerError {
		t.Errorf("a fault: %d", w.Code)
	}
}

func TestOverviewRoutes_OnlyOnARouter(t *testing.T) {
	r := newRouter(t, &stubUsecase{}, false)
	for _, c := range [][2]string{{"GET", "overview"}, {"GET", "history"}, {"GET", "events-feed"}, {"POST", "vpn/retry"}} {
		if w := do(t, r, c[0], "/api/v1/network/"+c[1], ""); w.Code != http.StatusNotFound {
			t.Errorf("%s: %d", c[1], w.Code)
		}
	}
}
