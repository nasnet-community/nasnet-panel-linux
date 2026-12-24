package http

import (
	"context"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/glebarez/sqlite"
	"gorm.io/gorm"

	coreDomain "github.com/nasnet-community/nasnet-panel-linux/internal/core/domain"
	networkDomain "github.com/nasnet-community/nasnet-panel-linux/internal/network/domain"
	nodeDomain "github.com/nasnet-community/nasnet-panel-linux/internal/node/domain"
	settingDomain "github.com/nasnet-community/nasnet-panel-linux/internal/setting/domain"
	settingRepo "github.com/nasnet-community/nasnet-panel-linux/internal/setting/repository"
	"github.com/nasnet-community/nasnet-panel-linux/internal/setup/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/setup/system"
	"github.com/nasnet-community/nasnet-panel-linux/internal/setup/usecase"
	sniDomain "github.com/nasnet-community/nasnet-panel-linux/internal/sni/domain"
)

type confirmer struct {
	token string
	kept  bool
	fail  error
	home  string // the one device at home, when it matters
}

func (f *confirmer) ConfirmByToken(ctx context.Context, token string) error {
	switch {
	case f.fail != nil:
		return f.fail
	case f.token == "":
		return networkDomain.ErrNothingWaiting
	case subtle.ConstantTimeCompare([]byte(token), []byte(f.token)) != 1:
		return networkDomain.ErrWrongToken
	}
	if from, _ := networkDomain.CallerFrom(ctx); f.home != "" && from.Peer != f.home {
		return networkDomain.ErrKeepFromHome
	}
	f.token, f.kept = "", true
	return nil
}

func setup(t *testing.T, confirm domain.Confirmer) (*gin.Engine, *Handler) {
	t.Helper()
	gin.SetMode(gin.TestMode)
	db, err := gorm.Open(sqlite.Open(filepath.Join(t.TempDir(), "panel.db")), &gorm.Config{})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if c, err := db.DB(); err == nil {
			c.Close()
		}
	})
	if err := db.AutoMigrate(&settingDomain.Setting{}); err != nil {
		t.Fatal(err)
	}
	repo := settingRepo.NewSettingRepository(db)
	if err := usecase.Seed(context.Background(), repo, nil); err != nil {
		t.Fatal(err)
	}
	state := usecase.NewStateService(usecase.StateDeps{Repo: repo, Role: domain.RoleServer})
	h := NewHandler(state, usecase.NewServerSetup(usecase.ServerDeps{Role: domain.RoleServer}), nil, confirm)
	h.floor = 20 * time.Millisecond
	r := gin.New()
	h.RegisterRoutes(r.Group("/admin"))
	h.RegisterPublicRoutes(r.Group(""))
	return r, h
}

func call(r http.Handler, method, path, body, from string) *httptest.ResponseRecorder {
	req := httptest.NewRequest(method, path, strings.NewReader(body))
	if from != "" {
		req.RemoteAddr = from + ":4000"
	}
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)
	return w
}

func TestConfirm(t *testing.T) {
	c := &confirmer{token: "right-token"}
	r, _ := setup(t, c)
	w := call(r, "POST", "/setup/confirm", `{"token":"wrong"}`, "")
	if w.Code != http.StatusForbidden || c.kept {
		t.Fatalf("wrong token: %d %s", w.Code, w.Body)
	}
	refused := w.Body.String()
	for _, body := range []string{"", "{}", `{"token":""}`, `{"token":7}`, "[", `{"token":"` + strings.Repeat("x", 5000) + `"}`} {
		r, _ := setup(t, &confirmer{token: "right-token"})
		if w := call(r, "POST", "/setup/confirm", body, ""); w.Code != http.StatusForbidden || w.Body.String() != refused {
			t.Errorf("body %.20q: %d %s", body, w.Code, w.Body)
		}
	}
	w = call(r, "POST", "/setup/confirm", `{"token":"right-token"}`, "")
	if w.Code != http.StatusOK || w.Body.String() != `{"success":true,"data":{"kept":true}}` || !c.kept {
		t.Fatalf("right token: %d %s", w.Code, w.Body)
	}
	// It proves nothing about who asks, so it must not log anyone in.
	if w.Header().Get("Set-Cookie") != "" || w.Header().Get("Authorization") != "" {
		t.Fatalf("headers %v", w.Header())
	}
	if w = call(r, "POST", "/setup/confirm", `{"token":"right-token"}`, ""); w.Code != http.StatusGone || w.Body.String() != refused {
		t.Fatalf("a second time: %d %s", w.Code, w.Body)
	}
}

func TestConfirmWithoutARouter(t *testing.T) {
	r, _ := setup(t, nil)
	if w := call(r, "POST", "/setup/confirm", `{"token":"any"}`, ""); w.Code != http.StatusGone {
		t.Fatalf("%d %s", w.Code, w.Body)
	}
}

// Another error says nothing about the token or the inside.
func TestConfirmHidesOtherErrors(t *testing.T) {
	r, _ := setup(t, &confirmer{fail: errors.New("nft: secret path")})
	if w := call(r, "POST", "/setup/confirm", `{"token":"any"}`, ""); w.Code != http.StatusInternalServerError || strings.Contains(w.Body.String(), "secret") {
		t.Fatalf("%d %s", w.Code, w.Body)
	}
}

// Opened too early, the link isn't too late and not a guess: it works in a moment.
func TestConfirmWhileTheSetupStillRuns(t *testing.T) {
	c := &confirmer{token: "right-token", fail: networkDomain.ErrStillApplying}
	r, _ := setup(t, c)
	for i := range 8 {
		w := call(r, "POST", "/setup/confirm", `{"token":"right-token"}`, "198.51.100.7")
		if w.Code != http.StatusConflict || strings.Contains(w.Body.String(), confirmRefused) {
			t.Fatalf("try %d: %d %s", i, w.Code, w.Body)
		}
	}
	c.fail = nil
	if w := call(r, "POST", "/setup/confirm", `{"token":"right-token"}`, "198.51.100.7"); w.Code != http.StatusOK || !c.kept {
		t.Fatalf("when it is done: %d %s", w.Code, w.Body)
	}
}

// A page that was open before keeps its connection, also where the panel is
// closed now. Its yes doesn't count, and it isn't a guess either.
func TestConfirmHasToComeFromHome(t *testing.T) {
	c := &confirmer{token: "right-token", home: "10.77.0.120"}
	r, _ := setup(t, c)
	for i := range 8 {
		req := httptest.NewRequest("POST", "/setup/confirm", strings.NewReader(`{"token":"right-token"}`))
		req.RemoteAddr = "198.51.100.7:4000"
		req.Header.Set("X-Forwarded-For", c.home) // anybody can write this
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)
		if w.Code != http.StatusConflict || c.kept || !strings.Contains(w.Body.String(), "from the home network") {
			t.Fatalf("try %d from outside: %d %s", i, w.Code, w.Body)
		}
	}
	if w := call(r, "POST", "/setup/confirm", `{"token":"right-token"}`, c.home); w.Code != http.StatusOK || !c.kept {
		t.Fatalf("from home: %d %s", w.Code, w.Body)
	}
}

func TestConfirmIsLimitedPerCaller(t *testing.T) {
	c := &confirmer{token: "right-token"}
	r, _ := setup(t, c)
	try := func(token, from, forwarded string) int {
		req := httptest.NewRequest("POST", "/setup/confirm", strings.NewReader(`{"token":"`+token+`"}`))
		req.RemoteAddr = from + ":4000"
		if forwarded != "" {
			req.Header.Set("X-Forwarded-For", forwarded)
		}
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)
		return w.Code
	}
	for i := range 5 {
		// A made-up header doesn't make a new caller.
		if got := try("guess", "198.51.100.7", "10.0.0."+string(rune('1'+i))); got != http.StatusForbidden {
			t.Fatalf("guess %d: %d", i, got)
		}
	}
	if got := try("right-token", "198.51.100.7", "10.0.0.9"); got != http.StatusTooManyRequests || c.kept {
		t.Fatalf("after five guesses: %d", got)
	}
	// Someone guessing must not keep the owner out.
	if got := try("right-token", "198.51.100.8", ""); got != http.StatusOK {
		t.Fatalf("another caller: %d", got)
	}
	// Behind a proxy on this machine everybody comes from 127.0.0.1.
	r, _ = setup(t, &confirmer{token: "right-token"})
	for range 5 {
		try("guess", "127.0.0.1", "198.51.100.7")
	}
	if got := try("right-token", "127.0.0.1", "198.51.100.8"); got != http.StatusOK {
		t.Fatalf("behind a proxy: %d", got)
	}
}

func TestRefusedConfirmsTakeTheSameTime(t *testing.T) {
	for name, c := range map[string]domain.Confirmer{"wrong": &confirmer{token: "right-token"}, "nothing waits": &confirmer{}, "no router": nil} {
		r, h := setup(t, c)
		h.floor = 80 * time.Millisecond
		start := time.Now()
		call(r, "POST", "/setup/confirm", `{"token":"guess"}`, "")
		if took := time.Since(start); took < h.floor {
			t.Errorf("%s answered after %v", name, took)
		}
	}
}

func TestStateRoutes(t *testing.T) {
	r, _ := setup(t, nil)
	get := func(w *httptest.ResponseRecorder) map[string]any {
		t.Helper()
		var out struct {
			Success bool
			Data    map[string]any
			Error   string
		}
		if err := json.Unmarshal(w.Body.Bytes(), &out); err != nil {
			t.Fatal(err)
		}
		if out.Success != (w.Code < 300) || out.Success == (out.Error != "") {
			t.Fatalf("%d %s", w.Code, w.Body)
		}
		return out.Data
	}
	v := get(call(r, "GET", "/admin/setup", "", ""))
	for _, key := range []string{"role", "mode", "wizard", "step", "setup", "new_install", "finished_at", "default_password"} {
		if _, ok := v[key]; !ok {
			t.Errorf("no %q in %v", key, v)
		}
	}
	if v["role"] != "server" || v["mode"] != "easy" || v["wizard"] != "not_started" || v["finished_at"] != nil {
		t.Fatalf("%v", v)
	}
	if v := get(call(r, "PUT", "/admin/setup/mode", `{"mode":"advanced"}`, "")); v["mode"] != "advanced" {
		t.Fatalf("%v", v)
	}
	if v := get(call(r, "PUT", "/admin/setup/wizard", `{"wizard":"in_progress","step":"address"}`, "")); v["wizard"] != "in_progress" || v["step"] != "address" {
		t.Fatalf("%v", v)
	}
	for _, c := range []struct {
		path, body string
		want       int
	}{
		{"/admin/setup/mode", `{"mode":"expert"}`, 400},
		{"/admin/setup/mode", `nonsense`, 400},
		{"/admin/setup/wizard", `{"wizard":"later"}`, 400},
		{"/admin/setup/wizard", `{"wizard":"done"}`, 409},
	} {
		w := call(r, "PUT", c.path, c.body, "")
		if get(w); w.Code != c.want {
			t.Errorf("%s %s: %d %s", c.path, c.body, w.Code, w.Body)
		}
	}
}

func TestServerRoutes(t *testing.T) {
	r, _ := setup(t, nil)
	if w := call(r, "GET", "/admin/setup/server/run", "", ""); w.Body.String() != `{"success":true,"data":{"id":"","phase":"idle","steps":[],"error":null,"result":null}}` {
		t.Fatalf("%s", w.Body)
	}
	for _, q := range []string{"", "?subscription_id=0", "?subscription_id=x"} {
		if w := call(r, "GET", "/admin/setup/server/first"+q, "", ""); w.Code != http.StatusBadRequest {
			t.Errorf("first%s: %d", q, w.Code)
		}
	}
	for _, p := range []string{"domain", "plan", "apply", "certificate"} {
		if w := call(r, "POST", "/admin/setup/server/"+p, "nonsense", ""); w.Code != http.StatusBadRequest {
			t.Errorf("%s: %d", p, w.Code)
		}
	}
}

type (
	someNodes   struct{ usecase.Nodes }
	someTunnels struct{ usecase.Tunnels }
	noFirewall  struct{ usecase.Firewall }
)

func (someNodes) LocalNodeID() uint { return 1 }
func (someNodes) GetInbound(_ context.Context, id uint) (*nodeDomain.Inbound, error) {
	switch id {
	case 12:
		return &nodeDomain.Inbound{ID: id, NodeID: 1, Protocol: "vless", Port: 443}, nil
	case 13:
		return &nodeDomain.Inbound{ID: id, NodeID: 2, Protocol: "vless", Port: 443}, nil
	case 14:
		return nil, errors.New("disk I/O error in /opt/panel.db")
	}
	return nil, gorm.ErrRecordNotFound
}
func (someTunnels) GetInbound(_ context.Context, id uint) (*coreDomain.CoreInbound, error) {
	if id == 3 {
		return &coreDomain.CoreInbound{ID: id, NodeID: 1, Port: 8443}, nil
	}
	return nil, gorm.ErrRecordNotFound
}
func (noFirewall) Detect(context.Context) system.Tool { return system.ToolNone }

func TestOpenPortRoute(t *testing.T) {
	gin.SetMode(gin.TestMode)
	r := gin.New()
	server := usecase.NewServerSetup(usecase.ServerDeps{Role: domain.RoleServer, Nodes: someNodes{}, Tunnels: someTunnels{}, Firewall: noFirewall{}})
	NewHandler(nil, server, nil, nil).RegisterRoutes(r.Group("/admin"))
	for _, c := range []struct {
		body string
		want int
		says string
	}{
		{`{"inbound_id":12}`, 200, `{"success":true,"data":{"state":"no_firewall","port":443,"protos":["tcp"],"detail":""}}`},
		{`{"tunnel_id":3,"port":22}`, 200, `{"success":true,"data":{"state":"no_firewall","port":8443,"protos":["tcp"],"detail":""}}`},
		{`{"inbound_id":12,"tunnel_id":3}`, 400, ""},
		{`{}`, 400, ""},
		{`{"inbound_id":0}`, 400, ""},
		{`{"inbound_id":-1}`, 400, ""},
		{`nonsense`, 400, ""},
		{`{"inbound_id":99}`, 404, ""},
		{`{"tunnel_id":99}`, 404, ""},
		{`{"inbound_id":13}`, 409, ""},
		{`{"inbound_id":14}`, 500, ""},
	} {
		w := call(r, "POST", "/admin/setup/server/open-port", c.body, "")
		if w.Code != c.want || c.says != "" && w.Body.String() != c.says || strings.Contains(w.Body.String(), "/opt") {
			t.Errorf("%s: %d %s", c.body, w.Code, w.Body)
		}
	}
}

type someCerts struct {
	usecase.Certificates
	during func()
}

func (s someCerts) GetByDomain(_ context.Context, name string) (*sniDomain.SNI, error) {
	switch name {
	case "vpn.example.com":
		s.during()
		return &sniDomain.SNI{ID: 4, ExpiresAt: time.Date(2027, 3, 18, 0, 0, 0, 0, time.UTC)}, nil
	case "file.example.com":
		return &sniDomain.SNI{ID: 6}, nil
	}
	return nil, gorm.ErrRecordNotFound
}

type noPort80 struct{ usecase.Firewall }

func (noPort80) Detect(context.Context) system.Tool { return system.ToolUFW }
func (noPort80) Missing(context.Context, system.Tool, system.Port) ([]system.Rule, error) {
	return nil, system.ErrDenied
}

type freePorts struct{ usecase.Ports }

func (freePorts) Holder(system.Port) (string, bool) { return "", false }

func TestCertificateRoute(t *testing.T) {
	gin.SetMode(gin.TestMode)
	db, err := gorm.Open(sqlite.Open(filepath.Join(t.TempDir(), "panel.db")), &gorm.Config{})
	if err != nil {
		t.Fatal(err)
	}
	if err := db.AutoMigrate(&settingDomain.Setting{}); err != nil {
		t.Fatal(err)
	}
	repo := settingRepo.NewSettingRepository(db)
	here := netip.MustParseAddr("203.0.113.24")
	address := usecase.NewAddressService(usecase.AddressDeps{
		Settings: repo,
		Local:    func(bool) netip.Addr { return here },
		Addrs:    func() []netip.Addr { return []netip.Addr{here} },
		Proxied:  func(netip.Addr) bool { return false },
		Resolve:  func(context.Context, string) ([]netip.Addr, error) { return []netip.Addr{here}, nil },
	})
	r := gin.New()
	ask := func(body string) *httptest.ResponseRecorder {
		return call(r, "POST", "/admin/setup/server/certificate", body, "")
	}
	server := usecase.NewServerSetup(usecase.ServerDeps{
		Role: domain.RoleServer, Repo: repo, Address: address, Firewall: noPort80{}, Ports: freePorts{},
		Certs: someCerts{during: func() {
			if w := ask(`{"domain":"vpn.example.com"}`); w.Code != http.StatusConflict {
				t.Errorf("a second one: %d %s", w.Code, w.Body)
			}
		}},
	})
	NewHandler(nil, server, nil, nil).RegisterRoutes(r.Group("/admin"))
	for _, c := range []struct {
		body string
		want int
		says string
	}{
		{`{"domain":"vpn.example.com"}`, 200, `{"success":true,"data":{"certificate_id":4,"expires_at":"2027-03-18T00:00:00Z"}}`},
		{`{"domain":"file.example.com"}`, 200, `{"success":true,"data":{"certificate_id":6,"expires_at":null}}`},
		{`{"domain":"new.example.com"}`, 400, `"key":"portDeniedCertificate","params":{"domain":"new.example.com","port":80}`},
		{`{"domain":"my server"}`, 400, `"error":"This isn't a domain name people can open.","key":"","params":{}`},
		{`{}`, 400, `"key":""`},
		{`nonsense`, 400, `"key":""`},
	} {
		if w := ask(c.body); w.Code != c.want || !strings.Contains(w.Body.String(), c.says) {
			t.Errorf("%s: %d %s", c.body, w.Code, w.Body)
		}
	}
}
