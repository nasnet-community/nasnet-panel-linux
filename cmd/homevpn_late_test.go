package cmd

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/glebarez/sqlite"
	homevpnHttp "github.com/nasnet-community/nasnet-panel-linux/internal/homevpn/delivery/http"
	homevpn "github.com/nasnet-community/nasnet-panel-linux/internal/homevpn/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/homevpn/homevpntest"
	"github.com/nasnet-community/nasnet-panel-linux/internal/homevpn/sites"
	homevpnUC "github.com/nasnet-community/nasnet-panel-linux/internal/homevpn/usecase"
	networkDomain "github.com/nasnet-community/nasnet-panel-linux/internal/network/domain"
	networkUsecase "github.com/nasnet-community/nasnet-panel-linux/internal/network/usecase"
	nodeUC "github.com/nasnet-community/nasnet-panel-linux/internal/node/usecase"
	settingDomain "github.com/nasnet-community/nasnet-panel-linux/internal/setting/domain"
	settingRepo "github.com/nasnet-community/nasnet-panel-linux/internal/setting/repository"
	"gorm.io/gorm"
)

type toldJob struct{ told []string }

func (j *toldJob) Hold(_ context.Context, id string, _ *networkDomain.VPNServerRequest) error {
	j.told = append(j.told, "hold "+id)
	return nil
}
func (j *toldJob) Begin(_ context.Context, id string) error {
	j.told = append(j.told, "begin "+id)
	return nil
}
func (j *toldJob) Drop(id string) { j.told = append(j.told, "drop "+id) }
func (j *toldJob) Answers(context.Context) (*networkDomain.VPNServerRequest, error) {
	return &networkDomain.VPNServerRequest{On: true}, nil
}
func (j *toldJob) NeedsLogin(homevpn.VPSRequest) bool { return false }
func (j *toldJob) Settled() bool                      { return true }

// The router starts before the VPN server does. A setup kept in between starts
// it later, and one that went back is not held forever.
func TestLateHomeVPN(t *testing.T) {
	ctx := context.Background()
	late := &lateHomeVPN{}
	if err := late.Hold(ctx, "a", &networkDomain.VPNServerRequest{On: true}); !errors.Is(err, homevpn.ErrNotReady) {
		t.Errorf("hold too early: %v", err)
	}
	if err := late.Begin(ctx, "a"); err == nil {
		t.Error("began with nobody there, so it never starts")
	}
	if now, err := late.Answers(ctx); now != nil || err != nil || !late.NeedsLogin(homevpn.VPSRequest{}) || late.Settled() {
		t.Errorf("too early: %+v %v", now, err)
	}
	late.Drop("a")

	job := &toldJob{}
	late.Use(job)
	if err := errors.Join(late.Hold(ctx, "b", nil), late.Begin(ctx, "b")); err != nil {
		t.Fatal(err)
	}
	late.Drop("b")
	if want := []string{"drop a", "hold b", "begin b", "drop b"}; !slices.Equal(job.told, want) {
		t.Errorf("told %v, want %v", job.told, want)
	}
	if now, _ := late.Answers(ctx); now == nil || late.NeedsLogin(homevpn.VPSRequest{}) || !late.Settled() {
		t.Error("the real one isn't asked")
	}

	src := readSource(t, "root.go")
	last := 0
	for _, line := range []string{
		"homeVPN.Use(vpnServer)", "HomeVPN:    homeVPN,", "uc.Node.SetPortCheck(", "vpnServer.Start(bgCtx, homeVPNParts(db, uc, networkUC, setup.Server, httpFactory))",
		"homevpnUC.Kept(uc.Node, vpnServer), uc.SNI", "homevpnUC.Kept(uc.Node, vpnServer),\n", "homevpnHttp.NewHandler(vpnServer, cfg.Router.Enabled)",
		"vpnServer.Stop()", "uc.NodePools.Stop()", "HomeVPN:      deps.HomeVPN,", "HomeVPNState: deps.HomeVPN,",
	} {
		at := strings.Index(src, line)
		if at < last {
			t.Errorf("root.go has %q at %d, after %d", line, at, last)
		}
		last = max(at, last)
	}
}

type login struct {
	networkUsecase.NetworkUsecase
	verdicts []networkDomain.Verdict
	err      error
	from     networkDomain.Caller
}

func (l *login) SetPanelAccess(_ context.Context, homeOnly, confirmed bool, from networkDomain.Caller) (homevpn.PanelAccess, []networkDomain.Verdict, error) {
	l.from = from
	if l.err != nil || (len(l.verdicts) > 0 && !confirmed) {
		return homevpn.PanelAccess{}, l.verdicts, l.err
	}
	return homevpn.PanelAccess{HomeOnly: homeOnly}, nil, nil
}

// wholeRouter is the login's answers with a quiet home around them.
type wholeRouter struct {
	*login
	*homevpntest.Home
}

// Both have one, the login's own is the one to ask.
func (r *wholeRouter) SetPanelAccess(ctx context.Context, homeOnly, confirmed bool, from networkDomain.Caller) (homevpn.PanelAccess, []networkDomain.Verdict, error) {
	return r.login.SetPanelAccess(ctx, homeOnly, confirmed, from)
}

// serveHomeVPN is the VPN server as root.go puts it together.
func serveHomeVPN(t *testing.T, router bool, network networkUsecase.NetworkUsecase) *homevpnHttp.Handler {
	t.Helper()
	if !router {
		return homevpnHttp.NewHandler(newHomeVPN(t.Context(), false, repositoryBundle{}, usecaseBundle{}, nil), false)
	}
	db, err := gorm.Open(sqlite.Open(filepath.Join(t.TempDir(), "panel.db")), &gorm.Config{})
	if err != nil {
		t.Fatal(err)
	}
	if err := db.AutoMigrate(&settingDomain.Setting{}); err != nil {
		t.Fatal(err)
	}
	nodes := nodeUC.NewNodeUsecase(nil, nil, nil, nil, nil, nil, nil, nil, nil, nil)
	s := homevpnUC.New(t.Context(), homevpnUC.Deps{Rows: settingRepo.NewSettingRepository(db), Nodes: nodes, Xray: homevpntest.New().Xray})
	whole := &wholeRouter{network.(*login), homevpntest.New().Home}
	s.Start(t.Context(), homeVPNParts(db, usecaseBundle{Node: nodes}, whole, nil, nil))
	t.Cleanup(s.Stop)
	return homevpnHttp.NewHandler(s, true)
}

func TestHomeVPNStartsEmpty(t *testing.T) {
	gin.SetMode(gin.TestMode)
	e := gin.New()
	serveHomeVPN(t, true, &login{}).RegisterRoutes(e.Group("/"))
	for _, c := range []struct {
		method, path, body string
		code               int
		has                string
	}{
		{"GET", "/home-vpn", "", 200, `"state":"not_set_up"`},
		{"GET", "/home-vpn/run", "", 200, `"phase":"idle"`},
		{"POST", "/home-vpn/set-up", `{"on":true,"way":"public_ip"}`, 400, homevpn.Rule},
	} {
		w := httptest.NewRecorder()
		e.ServeHTTP(w, httptest.NewRequest(c.method, c.path, strings.NewReader(c.body)))
		if w.Code != c.code || !strings.Contains(w.Body.String(), c.has) {
			t.Errorf("%s %s: %d %s", c.method, c.path, w.Code, w.Body)
		}
	}
}

func TestPanelAccessOverHTTP(t *testing.T) {
	gin.SetMode(gin.TestMode)
	put := func(router bool, network networkUsecase.NetworkUsecase, body string) *httptest.ResponseRecorder {
		e := gin.New()
		serveHomeVPN(t, router, network).RegisterRoutes(e.Group("/"))
		w := httptest.NewRecorder()
		r := httptest.NewRequest(http.MethodPut, "/network/panel-access", strings.NewReader(body))
		r.RemoteAddr = "192.168.1.20:50000"
		r.Header.Set("X-Forwarded-For", "10.77.0.120")
		e.ServeHTTP(w, r)
		return w
	}
	ask := func(l networkDomain.Level) []networkDomain.Verdict {
		return []networkDomain.Verdict{{Rule: homevpn.Rule, Level: l, Field: homevpn.FieldHome, Message: homevpn.SayHomeOnly}}
	}
	const on, yes = `{"home_only":true,"confirmed":false}`, `{"home_only":true,"confirmed":true}`
	for name, c := range map[string]struct {
		router  bool
		network networkUsecase.NetworkUsecase
		body    string
		code    int
		has     string
	}{
		"on":                   {true, &login{}, on, 200, `"home_only":true`},
		"needs a yes":          {true, &login{verdicts: ask(networkDomain.LevelConfirm)}, on, 409, homevpn.SayHomeOnly},
		"with a yes":           {true, &login{verdicts: ask(networkDomain.LevelConfirm)}, yes, 200, `"home_only":true`},
		"no way in from home":  {true, &login{verdicts: ask(networkDomain.LevelReject)}, on, 400, `"level":"reject"`},
		"while a change waits": {true, &login{err: homevpn.ErrNetworkBusy}, on, 409, "being changed right now"},
		"unreadable":           {true, &login{}, `{`, 400, ""},
		"no router":            {false, nil, on, 404, ""},
	} {
		if w := put(c.router, c.network, c.body); w.Code != c.code || !strings.Contains(w.Body.String(), c.has) {
			t.Errorf("%s: %d %s", name, w.Code, w.Body)
		}
	}
	// The connection counts. A header can say anything.
	l := &login{}
	put(true, l, on)
	if l.from.Peer != "192.168.1.20" {
		t.Errorf("asked by %+v", l.from)
	}
}

// root.go asks the real services for these and would stop the panel without them.
func TestHomeVPNPartsAreThere(t *testing.T) {
	if _, ok := networkUsecase.NewNetworkUsecase(networkUsecase.Deps{}).(homeVPNRouter); !ok {
		t.Error("the router's network lacks a part")
	}
	nodes := nodeUC.NewNodeUsecase(nil, nil, nil, nil, nil, nil, nil, nil, nil, nil)
	if _, ok := nodes.(homevpnUC.XrayConfig); !ok {
		t.Error("nodes can't build its config")
	}
	if _, ok := nodes.(sites.Nodes); !ok {
		t.Error("nodes can't look for sites")
	}
}
