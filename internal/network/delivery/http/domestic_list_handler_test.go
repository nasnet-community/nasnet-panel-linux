package http

import (
	"errors"
	"fmt"
	"net/http"
	"strings"
	"testing"

	homevpn "github.com/nasnet-community/nasnet-panel-linux/internal/homevpn/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/network/usecase"
	"gorm.io/gorm"
)

func TestDomesticList_Routes(t *testing.T) {
	s := &stubUsecase{}
	r := newRouter(t, s, true)
	if w := do(t, r, "POST", "/api/v1/network/domestic-list/own", `{"id":9,"address":"203.0.113.7","note":"bank"}`); w.Code != http.StatusOK {
		t.Fatalf("%d %s", w.Code, w.Body)
	}
	if w := do(t, r, "PUT", "/api/v1/network/domestic-list/own/4", `{"address":"203.0.113.8"}`); w.Code != http.StatusOK {
		t.Fatalf("%d %s", w.Code, w.Body)
	}
	// a new one can't name the row it wants to be
	if len(s.domesticAddrs) != 2 || s.domesticAddrs[0].ID != 0 || s.domesticAddrs[1].ID != 4 {
		t.Errorf("saved %+v", s.domesticAddrs)
	}
	if w := do(t, r, "DELETE", "/api/v1/network/domestic-list/own/4", ""); w.Code != http.StatusOK || s.deletedAddr != 4 {
		t.Errorf("%d, removed %d", w.Code, s.deletedAddr)
	}
	if w := do(t, r, "GET", "/api/v1/network/domestic-list", ""); !strings.Contains(w.Body.String(), `"address":"203.0.113.7"`) {
		t.Errorf("%s", w.Body)
	}
	for _, bad := range []string{"0", "x"} {
		if w := do(t, r, "DELETE", "/api/v1/network/domestic-list/own/"+bad, ""); w.Code != http.StatusBadRequest {
			t.Errorf("id %s: %d", bad, w.Code)
		}
	}
}

func TestDomesticList_SaysWhatWentWrong(t *testing.T) {
	for _, c := range []struct {
		err  error
		code int
		text string
	}{
		{fmt.Errorf("%w: %w", usecase.ErrValidationFailed, errors.New("203.0.113.7 is domestic already.")), http.StatusBadRequest, `"203.0.113.7 is domestic already."`},
		{homevpn.ErrNetworkBusy, http.StatusConflict, ""},
		{gorm.ErrRecordNotFound, http.StatusNotFound, "This address isn't in the list any more."},
	} {
		w := do(t, newRouter(t, &stubUsecase{domesticListErr: c.err}, true), "PUT", "/api/v1/network/domestic-list/own/4", `{"address":"203.0.113.7"}`)
		if w.Code != c.code || !strings.Contains(w.Body.String(), c.text) {
			t.Errorf("%v: %d %s", c.err, w.Code, w.Body)
		}
	}
}
