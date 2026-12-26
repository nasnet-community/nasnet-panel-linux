package http

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/nasnet-community/nasnet-panel-linux/internal/network/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/network/usecase"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/dnsforward"
)

type stubDNS struct {
	dnsReq      usecase.DNSChange
	dnsVerdicts []domain.Verdict
	dnsErr      error
	dnsRecord   domain.DNSRecord
	dnsDeleted  uint
	dnsAds      *bool
	dnsTried    string
}

func (s *stubDNS) DNS(context.Context) (*usecase.DNSView, error) {
	return &usecase.DNSView{Home: true}, s.dnsErr
}
func (s *stubDNS) DNSStatus(context.Context) (*usecase.DNSStatusView, error) {
	return &usecase.DNSStatusView{ResolverRunning: true}, s.dnsErr
}
func (s *stubDNS) SetDNSServers(_ context.Context, req usecase.DNSChange) ([]domain.Verdict, *usecase.ApplyView, error) {
	s.dnsReq = req
	if s.dnsErr != nil {
		return s.dnsVerdicts, nil, s.dnsErr
	}
	return s.dnsVerdicts, &usecase.ApplyView{PlanID: 4}, nil
}
func (s *stubDNS) TryDNSServer(_ context.Context, g domain.DNSGroup, spec string) ([]dnsforward.Reply, error) {
	s.dnsTried = string(g) + " " + spec
	return []dnsforward.Reply{{OK: true, Code: "ok"}}, s.dnsErr
}
func (s *stubDNS) TestDNS(_ context.Context, name string) (*usecase.DNSTestView, error) {
	return &usecase.DNSTestView{Name: name}, s.dnsErr
}
func (s *stubDNS) ClearDNSCache(context.Context) error { return s.dnsErr }
func (s *stubDNS) SaveDNSRecord(_ context.Context, r domain.DNSRecord) error {
	s.dnsRecord = r
	return s.dnsErr
}
func (s *stubDNS) DeleteDNSRecord(_ context.Context, id uint) error {
	s.dnsDeleted = id
	return s.dnsErr
}
func (s *stubDNS) SetAdBlock(_ context.Context, on bool) error { s.dnsAds = &on; return s.dnsErr }
func (s *stubDNS) RefreshAdList(context.Context) error         { return s.dnsErr }
func (s *stubDNS) StartAdListLoop(context.Context)             {}

func dnsCall(t *testing.T, s *stubUsecase, method, path, body string) (int, map[string]any) {
	t.Helper()
	w := httptest.NewRecorder()
	req := httptest.NewRequest(method, "/api/v1/network/dns"+path, strings.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	newRouter(t, s, true).ServeHTTP(w, req)
	out := map[string]any{}
	if err := json.Unmarshal(w.Body.Bytes(), &out); err != nil {
		t.Fatalf("%s %s: %d %q", method, path, w.Code, w.Body)
	}
	return w.Code, out
}

func TestDNSHandler_Servers(t *testing.T) {
	s := &stubUsecase{}
	code, out := dnsCall(t, s, "PUT", "/servers", `{"foreign":["9.9.9.9"],"domestic":[],"family":true}`)
	if code != http.StatusOK || out["data"].(map[string]any)["plan_id"] != 4.0 || !s.dnsReq.Family || s.dnsReq.Foreign[0] != "9.9.9.9" {
		t.Errorf("%d %v %+v", code, out, s.dnsReq)
	}
	s.dnsVerdicts = []domain.Verdict{{Rule: "DNS_CHECK", Level: domain.LevelConfirm, Message: "9.9.9.9 didn't answer."}}
	for err, want := range map[error]int{usecase.ErrConfirmRequired: 409, usecase.ErrValidationFailed: 400,
		usecase.ErrNoHomeNetwork: 400, errors.New("x"): 500} {
		s.dnsErr = err
		if code, _ := dnsCall(t, s, "PUT", "/servers", `{}`); code != want {
			t.Errorf("%v: %d, want %d", err, code, want)
		}
	}
}

func TestDNSHandler_TheRest(t *testing.T) {
	s := &stubUsecase{}
	for _, c := range []struct{ method, path, body string }{
		{"GET", "", ""}, {"GET", "/status", ""}, {"POST", "/servers/try", `{"group":"foreign","server":"9.9.9.9"}`},
		{"POST", "/test", `{"name":"example.com"}`}, {"DELETE", "/cache", ""},
		{"PUT", "/ad-block", `{"enabled":false}`}, {"POST", "/ad-block/refresh", ""},
		{"POST", "/records", `{"id":7,"name":"nas.home","address":"10.0.0.1","enabled":true}`},
		{"DELETE", "/records/5", ""},
	} {
		if code, out := dnsCall(t, s, c.method, c.path, c.body); code != 200 {
			t.Errorf("%s %s: %d %v", c.method, c.path, code, out)
		}
	}
	if s.dnsTried != "foreign 9.9.9.9" || s.dnsAds == nil || *s.dnsAds || s.dnsDeleted != 5 {
		t.Errorf("%+v", s.stubDNS)
	}
	if s.dnsRecord.ID != 0 {
		t.Error("a new name overwrote row 7")
	}
	if dnsCall(t, s, "PUT", "/records/7", `{"name":"nas.home","address":"10.0.0.1"}`); s.dnsRecord.ID != 7 {
		t.Errorf("record = %+v", s.dnsRecord)
	}
	for _, bad := range []struct{ method, path, body string }{
		{"PUT", "/ad-block", `{}`}, {"DELETE", "/records/x", ""}, {"PUT", "/records/0", `{}`}, {"POST", "/test", "nope"},
	} {
		if code, _ := dnsCall(t, s, bad.method, bad.path, bad.body); code != 400 {
			t.Errorf("%s %s: %d", bad.method, bad.path, code)
		}
	}
	s.dnsErr = fmt.Errorf("%w: %w", usecase.ErrValidationFailed, errors.New("Enter a name like example.com."))
	if code, out := dnsCall(t, s, "POST", "/test", `{"name":"x y"}`); code != 400 || out["error"] != "Enter a name like example.com." {
		t.Errorf("%d %v", code, out)
	}
}
