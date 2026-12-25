package http

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"

	"github.com/nasnet-community/nasnet-panel-linux/internal/homevpn/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/homevpn/usecase"
	networkDomain "github.com/nasnet-community/nasnet-panel-linux/internal/network/domain"
)

// service answers what a test needs and is the stub for the rest.
type service struct {
	notBuilt
	err      error
	verdicts []networkDomain.Verdict

	check   domain.CheckRequest
	from    networkDomain.Caller
	user    string
	login   domain.Login
	host    *string
	removed *domain.OnVPS
	forgot  bool
	left    bool
	turned  map[uint]bool
	change  domain.PersonChange
	access  [2]bool
}

func (s *service) StartCheck(_ context.Context, req domain.CheckRequest, from networkDomain.Caller) (domain.CheckStarted, error) {
	s.check, s.from = req, from
	return domain.CheckStarted{ID: "c1"}, s.err
}

func (s *service) SetUp(context.Context, domain.Request) (domain.Run, error) {
	return domain.NewRun("r1", domain.WayPublicIP, domain.PhaseWorking), s.err
}

func (s *service) Retry(_ context.Context, user string, login domain.Login) (domain.Run, error) {
	s.user, s.login = user, login
	return domain.NewRun("r1", domain.WayVPS, domain.PhaseWorking), s.err
}

func (s *service) SetHost(_ context.Context, host string) (domain.View, []networkDomain.Verdict, error) {
	s.host = &host
	return domain.View{State: domain.On, Host: host}, s.verdicts, s.err
}

func (s *service) Remove(_ context.Context, vps domain.OnVPS) (domain.Removed, error) {
	s.removed = &vps
	return domain.Removed{VPS: domain.VPSCleaned}, s.err
}

func (s *service) LeaveRun(context.Context) error { s.left = true; return s.err }

func (s *service) ForgetLeft(context.Context) error { s.forgot = true; return s.err }

func (s *service) AddPerson(_ context.Context, who domain.PersonRequest) (domain.NewPerson, error) {
	return domain.NewPerson{Person: domain.Person{SubscriptionID: 7, Name: who.Name, Limit: who.Limit, EndsAt: who.EndsAt}, Link: domain.Link{Link: "vless://sample"}}, s.err
}

func (s *service) ChangePerson(_ context.Context, id uint, change domain.PersonChange) (domain.Person, error) {
	s.change = change
	return domain.Person{SubscriptionID: id}, s.err
}

func (s *service) NewLink(context.Context, uint) (domain.Link, error) {
	return domain.Link{Link: "vless://another"}, s.err
}

func (s *service) TurnPerson(_ context.Context, id uint, on bool) (domain.Person, error) {
	s.turned = map[uint]bool{id: on}
	return domain.Person{SubscriptionID: id, On: on}, s.err
}

func (s *service) RemovePerson(context.Context, uint) error { return s.err }

func (s *service) SetPanelAccess(_ context.Context, homeOnly, confirmed bool, from networkDomain.Caller) (domain.PanelAccess, error) {
	s.access, s.from = [2]bool{homeOnly, confirmed}, from
	return domain.PanelAccess{HomeOnly: homeOnly}, s.err
}

func call(t *testing.T, s Service, router bool, method, path, body string) *httptest.ResponseRecorder {
	t.Helper()
	gin.SetMode(gin.TestMode)
	r := gin.New()
	NewHandler(s, router).RegisterRoutes(r.Group("/api/v1"))
	req := httptest.NewRequest(method, "http://10.77.0.1:9761/api/v1"+path, strings.NewReader(body))
	req.RemoteAddr = "10.77.0.120:50000"
	req.Header.Set("X-Forwarded-For", "198.51.100.9")
	req = req.WithContext(context.WithValue(req.Context(), http.LocalAddrContextKey,
		net.Addr(&net.TCPAddr{IP: net.ParseIP("10.77.0.1"), Port: 9761})))
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)
	return w
}

// Every route of the plan, on the stub the product has now.
var routes = []struct {
	method, path, body string
	code               int
}{
	{"GET", "/home-vpn", "", 200},
	{"GET", "/home-vpn/run", "", 200},
	{"DELETE", "/home-vpn/run", "", 204},
	{"GET", "/home-vpn/check", "", 200},
	{"DELETE", "/home-vpn/check", "", 200},
	{"GET", "/home-vpn/sites", "", 200},
	{"POST", "/home-vpn/check", `{"kind":"public_ip","port":443}`, 501},
	{"POST", "/home-vpn/set-up", `{"on":true,"way":"public_ip","person":"Sara"}`, 501},
	{"POST", "/home-vpn/retry", `{}`, 501},
	{"PUT", "/home-vpn/on", `{"on":false}`, 501},
	{"PUT", "/home-vpn/host", `{"host":""}`, 501},
	{"POST", "/home-vpn/sites", `{}`, 501},
	{"PUT", "/home-vpn/site", `{"name":"www.example.org"}`, 501},
	{"POST", "/home-vpn/people", `{"name":"Reza"}`, 501},
	{"GET", "/home-vpn/people/7/link", "", 404},
	{"PUT", "/home-vpn/people/7", `{"on":false}`, 404},
	{"PATCH", "/home-vpn/people/7", `{"limit_bytes":0}`, 404},
	{"POST", "/home-vpn/people/7/new-link", "", 404},
	{"DELETE", "/home-vpn/people/7", "", 404},
	{"GET", "/home-vpn/first?subscription_id=7", "", 404},
	{"DELETE", "/home-vpn", `{"vps":"clean"}`, 409},
	{"DELETE", "/home-vpn/left", "", 204},
	{"PUT", "/network/panel-access", `{"home_only":true,"confirmed":false}`, 501},
}

func TestRoutes_NothingIsSetUp(t *testing.T) {
	for _, r := range routes {
		w := call(t, notBuilt{}, true, r.method, r.path, r.body)
		if w.Code != r.code || strings.Contains(w.Body.String(), "404 page") {
			t.Errorf("%s %s: %d %s, want %d", r.method, r.path, w.Code, w.Body, r.code)
		}
		if w.Header().Get("Cache-Control") != "no-store" {
			t.Errorf("%s %s may be kept by a browser", r.method, r.path)
		}
	}
	w := call(t, notBuilt{}, true, "GET", "/home-vpn", "")
	if !strings.Contains(w.Body.String(), `"state":"not_set_up"`) || !strings.Contains(w.Body.String(), `"people":[]`) {
		t.Errorf("view %s", w.Body)
	}
}

func TestRoutes_NotOnAServer(t *testing.T) {
	for _, r := range routes {
		if w := call(t, &service{}, false, r.method, r.path, r.body); w.Code != http.StatusNotFound || !strings.Contains(w.Body.String(), "router mode") {
			t.Errorf("%s %s: %d %s", r.method, r.path, w.Code, w.Body)
		}
	}
}

// The web sends what is in the golden file.
func TestStartCheck(t *testing.T) {
	b, err := os.ReadFile("../../domain/testdata/requests.json")
	if err != nil {
		t.Fatal(err)
	}
	var sample map[string]json.RawMessage
	if err := json.Unmarshal(b, &sample); err != nil {
		t.Fatal(err)
	}
	s := &service{}
	w := call(t, s, true, "POST", "/home-vpn/check", string(sample["check_vps"]))
	if w.Code != http.StatusAccepted || w.Body.String() != `{"success":true,"data":{"id":"c1"}}` {
		t.Fatalf("%d %s", w.Code, w.Body)
	}
	if s.check.Address != "192.0.2.45" || s.check.Password.Reveal() != "sample-pass-22" {
		t.Errorf("request %+v", s.check)
	}
	if want := (networkDomain.Caller{Peer: "10.77.0.120", Local: "10.77.0.1", Host: "10.77.0.1:9761"}); s.from != want {
		t.Errorf("caller %+v, a header must not decide it", s.from)
	}
	if w := call(t, s, true, "POST", "/home-vpn/check", `{"kind":"phone"}`); w.Code != http.StatusBadRequest {
		t.Errorf("unknown kind: %d", w.Code)
	}
}

// Cut to 16 bits, 65979 would be 443, and the answer would be about another port.
func TestStartCheck_APortThatIsNone(t *testing.T) {
	for body, code := range map[string]int{
		`{"kind":"public_ip","port":65979}`:                              http.StatusBadRequest,
		`{"kind":"public_ip","port":-1}`:                                 http.StatusBadRequest,
		`{"kind":"vps","address":"192.0.2.45","ssh_port":65558}`:         http.StatusBadRequest,
		`{"kind":"public_ip","port":65535}`:                              http.StatusAccepted,
		`{"kind":"public_ip"}`:                                           http.StatusAccepted,
		`{"kind":"vps","address":"192.0.2.45","ssh_port":22,"port":443}`: http.StatusAccepted,
	} {
		s := &service{}
		w := call(t, s, true, "POST", "/home-vpn/check", body)
		if w.Code != code || (code == http.StatusBadRequest) != strings.Contains(w.Body.String(), domain.SayBadPort) {
			t.Errorf("%s: %d %s", body, w.Code, w.Body)
		}
		if asked := s.check.Kind != ""; asked != (code == http.StatusAccepted) {
			t.Errorf("%s: the check started: %v", body, asked)
		}
	}
}

func TestABrokenBodyIsNotRepeated(t *testing.T) {
	for _, r := range [][2]string{
		{"/home-vpn/check", `{"kind":"vps","password":12345678}`},
		{"/home-vpn/retry", `{"login":{"password":12345678}}`},
		{"/home-vpn/retry", `{"login":{"password":"` + strings.Repeat("x", maxBody) + `"}}`},
	} {
		w := call(t, &service{}, true, "POST", r[0], r[1])
		if w.Code != http.StatusBadRequest || strings.Contains(w.Body.String(), "12345678") || strings.Contains(w.Body.String(), "password") {
			t.Errorf("%s: %d %s", r[0], w.Code, w.Body)
		}
	}
}

func TestRetry(t *testing.T) {
	s := &service{}
	w := call(t, s, true, "POST", "/home-vpn/retry", `{"login":{"user":"root","password":"sample-pass-22"}}`)
	if w.Code != http.StatusAccepted || s.user != "root" || s.login.Password.Reveal() != "sample-pass-22" {
		t.Errorf("%d, user %q", w.Code, s.user)
	}
	s = &service{err: domain.Fail(domain.CodeVPSLoginGone, nil, nil)}
	w = call(t, s, true, "POST", "/home-vpn/retry", `{}`)
	if w.Code != http.StatusConflict || !strings.Contains(w.Body.String(), `"code":"vps_login_gone"`) || !s.login.Empty() {
		t.Errorf("without a login: %d %s", w.Code, w.Body)
	}
}

func TestRefusals(t *testing.T) {
	verdict := func(l networkDomain.Level) error {
		return &usecase.Refused{Verdicts: []networkDomain.Verdict{{Rule: "r", Level: l, Message: "m", Field: "f"}}}
	}
	for name, c := range map[string]struct {
		err  error
		code int
		want string
	}{
		"a no":        {verdict(networkDomain.LevelReject), 400, `"field":"f"`},
		"needs a yes": {verdict(networkDomain.LevelConfirm), 409, `"level":"confirm"`},
		"problem":     {domain.Fail(domain.CodePortTaken, domain.Params{"port": 443, "holder": "nginx", "free": 8443}, nil), 409, `"free":8443`},
		"busy":        {domain.ErrBusy, 409, "being set up"},
		"stopping":    {domain.ErrStopping, 503, "stopping"},
		"network":     {domain.ErrNetworkBusy, 409, "network"},
		"internal":    {domain.Fail(domain.CodeInternal, nil, errors.New("/root/secret")), 500, broken},
		"unknown":     {errors.New("/root/secret"), 500, broken},
	} {
		w := call(t, &service{err: c.err}, true, "POST", "/home-vpn/set-up", `{"on":true}`)
		if w.Code != c.code || !strings.Contains(w.Body.String(), c.want) || strings.Contains(w.Body.String(), "/root/") {
			t.Errorf("%s: %d %s", name, w.Code, w.Body)
		}
	}
}

// The page shows why a site somebody typed doesn't fit.
func TestASiteThatDoesntFit(t *testing.T) {
	s := &service{err: domain.Fail(domain.CodeNoSite, nil, errors.New("dial /root/secret"))}
	w := call(t, siteOf{s}, true, "PUT", "/home-vpn/site", `{"name":"www.example.org"}`)
	if w.Code != http.StatusConflict || !strings.Contains(w.Body.String(), `"code":"no_site"`) || strings.Contains(w.Body.String(), "secret") {
		t.Errorf("%d %s", w.Code, w.Body)
	}
}

type siteOf struct{ *service }

func (s siteOf) SetSite(context.Context, string) (domain.View, error) { return domain.View{}, s.err }

// A field that is left out is a mistake, not a no.
func TestMissingFields(t *testing.T) {
	for _, r := range [][3]string{
		{"PUT", "/home-vpn/on", `{}`}, {"PUT", "/home-vpn/people/7", `{}`}, {"PUT", "/home-vpn/host", `{}`},
		{"PUT", "/home-vpn/site", `{"name":" "}`}, {"POST", "/home-vpn/people", `{}`}, {"PUT", "/network/panel-access", `{"confirmed":true}`},
		{"GET", "/home-vpn/first", ""}, {"PUT", "/home-vpn/people/x", `{"on":true}`}, {"DELETE", "/home-vpn", `{"vps":"burn"}`},
	} {
		if w := call(t, &service{}, true, r[0], r[1], r[2]); w.Code != http.StatusBadRequest {
			t.Errorf("%s %s %s: %d %s", r[0], r[1], r[2], w.Code, w.Body)
		}
	}
}

func TestHost(t *testing.T) {
	s := &service{verdicts: networkDomain.HomeVPNVerdicts([]domain.Finding{{Level: domain.LevelWarn, Field: domain.FieldHost, Message: domain.SayElsewhere}})}
	w := call(t, s, true, "PUT", "/home-vpn/host", `{"host":" vpn.example.org "}`)
	if w.Code != http.StatusOK || *s.host != "vpn.example.org" || !strings.Contains(w.Body.String(), domain.SayElsewhere) || !strings.Contains(w.Body.String(), `"data"`) {
		t.Errorf("%d %s", w.Code, w.Body)
	}
	s = &service{}
	if w = call(t, s, true, "PUT", "/home-vpn/host", `{"host":""}`); w.Code != http.StatusOK || *s.host != "" || strings.Contains(w.Body.String(), "verdicts") {
		t.Errorf("back to the address: %d %s", w.Code, w.Body)
	}
}

func TestPeople(t *testing.T) {
	s := &service{}
	w := call(t, s, true, "POST", "/home-vpn/people", `{"name":" Reza "}`)
	if w.Code != http.StatusCreated || !strings.Contains(w.Body.String(), `"name":"Reza"`) || !strings.Contains(w.Body.String(), `"link":"vless://sample"`) {
		t.Errorf("add: %d %s", w.Code, w.Body)
	}
	if w = call(t, s, true, "PUT", "/home-vpn/people/7", `{"on":false}`); w.Code != http.StatusOK || len(s.turned) != 1 || s.turned[7] {
		t.Errorf("off: %d %v", w.Code, s.turned)
	}
	if w = call(t, s, true, "DELETE", "/home-vpn/people/7", ""); w.Code != http.StatusNoContent || w.Body.Len() != 0 {
		t.Errorf("remove: %d %s", w.Code, w.Body)
	}
}

func TestRemove(t *testing.T) {
	for body, want := range map[string]domain.OnVPS{"": "", `{}`: "", `{"vps":"keep"}`: domain.VPSKeep} {
		s := &service{}
		if w := call(t, s, true, "DELETE", "/home-vpn", body); w.Code != http.StatusOK || s.removed == nil || *s.removed != want {
			t.Errorf("%q: %d %v", body, w.Code, s.removed)
		}
	}
}

func TestForgetLeft(t *testing.T) {
	s := &service{}
	if w := call(t, s, true, "DELETE", "/home-vpn/left", ""); w.Code != http.StatusNoContent || w.Body.Len() != 0 || !s.forgot || s.removed != nil {
		t.Errorf("%d %s", w.Code, w.Body)
	}
	s = &service{err: errors.New("/root/secret")}
	if w := call(t, s, true, "DELETE", "/home-vpn/left", ""); w.Code != http.StatusInternalServerError || strings.Contains(w.Body.String(), "/root/") {
		t.Errorf("a failure: %d %s", w.Code, w.Body)
	}
}

func TestLeaveRun(t *testing.T) {
	s := &service{}
	if w := call(t, s, true, "DELETE", "/home-vpn/run", ""); w.Code != http.StatusNoContent || w.Body.Len() != 0 || !s.left || s.removed != nil {
		t.Errorf("%d %s", w.Code, w.Body)
	}
	s = &service{err: domain.ErrBusy}
	if w := call(t, s, true, "DELETE", "/home-vpn/run", ""); w.Code != http.StatusConflict {
		t.Errorf("while it runs: %d %s", w.Code, w.Body)
	}
}

func TestPanelAccess(t *testing.T) {
	s := &service{}
	w := call(t, s, true, "PUT", "/network/panel-access", `{"home_only":true,"confirmed":true}`)
	if w.Code != http.StatusOK || !bytes.Contains(w.Body.Bytes(), []byte(`{"home_only":true}`)) || s.access != [2]bool{true, true} || s.from.Peer != "10.77.0.120" {
		t.Errorf("%d %s %v %+v", w.Code, w.Body, s.access, s.from)
	}
}

// What the page leaves out has to stay as it is.
func TestChangePerson(t *testing.T) {
	s := &service{}
	w := call(t, s, true, "PATCH", "/home-vpn/people/7", `{"limit_bytes":0,"ends_at":"2027-01-31T20:29:59Z"}`)
	if c := s.change; w.Code != http.StatusOK || c.Limit == nil || *c.Limit != 0 || c.EndsAt == nil || c.Name != nil || c.NoEnd || c.ResetUsed {
		t.Errorf("%d %+v", w.Code, c)
	}
	if w := call(t, &service{}, true, "PATCH", "/home-vpn/people/7", `{"ends_at":"tomorrow"}`); w.Code != http.StatusBadRequest {
		t.Errorf("no date: %d", w.Code)
	}
	w = call(t, s, true, "POST", "/home-vpn/people", `{"name":"Reza","limit_bytes":1024}`)
	if w.Code != http.StatusCreated || !strings.Contains(w.Body.String(), `"limit_bytes":1024`) {
		t.Errorf("%d %s", w.Code, w.Body)
	}
}
