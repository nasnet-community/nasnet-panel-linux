package http

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/nasnet-community/nasnet-panel-linux/internal/network/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/network/system"
	"github.com/nasnet-community/nasnet-panel-linux/internal/network/usecase"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/events"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/feed"
)

type stubUsecase struct {
	domesticAddrs   []domain.DomesticAddr
	domesticListErr error
	deletedAddr     uint

	stubSetup
	stubDNS

	nasnetView   *usecase.NasNetVPNView
	nasnetErr    error
	nasnetClaims int
	nasnetStops  int

	planCalled  bool
	applyCalled bool
	confirmedID uint
	confirmErr  error
	planView    *usecase.PlanView
	applyErr    error

	portForwardVerdicts []domain.Verdict
	lanVerdicts         []domain.Verdict
	deletedPFID         uint

	historyHours int
	feedLimit    int
	retry        *usecase.VPNRetryView
	retryErr     error

	devices     *usecase.LANDeviceList
	devicesErr  error
	labelledMAC string
	labelledAs  string
	setLabelErr error

	radios        []usecase.RadioView
	radiosErr     error
	wifiVerdicts  []domain.Verdict
	wifiEnabled   *domain.WifiConfig
	wifiEnableErr error
	wifiDisabled  string
	wifiScanned   string
	wifiNets      []system.WifiNetwork
	wifiScanErr   error
	wifiConnected [3]string
	addedWifi     []usecase.WifiNetworkView
	savedWifi     *domain.WifiNetwork
	deletedWifi   uint
	wifiPassword  *usecase.WifiPasswordView
	wifiPassKey   string

	detectView  *usecase.DetectView
	detectErr   error
	detectForce bool
	detectPeer  string
	joined      [3]string
	joinErr     error
	left        int

	vpnProfiles   []usecase.VPNProfileView
	vpnCreated    *usecase.CreateVPNProfileRequest
	vpnCreateErr  error
	vpnDeletedID  uint
	vpnDeleteErr  error
	vpnParsed     string
	vpnParseErr   error
	vpnVerdicts   []domain.Verdict
	vpnEnabledID  uint
	vpnUsedID     uint
	vpnApplyView  *usecase.ApplyView
	vpnApplyErr   error
	vpnDisabledID uint
	vpnRoleID     uint
	vpnRolePrio   int
	vpnRoleWeight int
	vpnRoleErr    error
	vpnRole       domain.VPNRole
	vpnResetID    uint
	vpnResetErr   error

	vpnTransportID  uint
	vpnTransportKey string
	vpnTransportErr error

	poolStrategy    string
	poolStrategyErr error
	poolOrder       []uint
	poolOrderErr    error

	vpnStatus *usecase.VPNPoolStatusView

	flowView   *usecase.FlowView
	traceView  *usecase.TraceView
	traceErr   error
	connsView  *usecase.FlowConnsView
	flowEvents []events.Event
}

func (s *stubUsecase) GetLAN(context.Context) (*usecase.LANView, error) {
	return &usecase.LANView{
		LANConfig: domain.LANConfig{BridgeName: "lan0", CIDR: "10.77.0.1/24"},
	}, nil
}

func (s *stubUsecase) UpdateLAN(_ context.Context, _ domain.LANConfig) ([]domain.Verdict, *usecase.ApplyView, error) {
	if domain.Rejected(s.lanVerdicts) {
		return s.lanVerdicts, nil, nil
	}
	return s.lanVerdicts, &usecase.ApplyView{PlanID: 9, ConfirmDeadlineUnix: 1_800_000_090}, nil
}

func (s *stubUsecase) StartPortMapLoop(context.Context, time.Duration) {}

func (s *stubUsecase) PortMapStatus(context.Context) (*usecase.PortMapStatusView, error) {
	return &usecase.PortMapStatusView{}, nil
}

func (s *stubUsecase) ForcePortMapProbe(context.Context) {}
func (s *stubUsecase) StopPortMap(context.Context)       {}

func (s *stubUsecase) ListPortMapRules(context.Context) ([]domain.PortMapRule, error) {
	return nil, nil
}

func (s *stubUsecase) CreatePortMapRule(context.Context, domain.PortMapRule, bool) ([]domain.Verdict, error) {
	return nil, nil
}

func (s *stubUsecase) UpdatePortMapRule(context.Context, domain.PortMapRule, bool) ([]domain.Verdict, error) {
	return nil, nil
}

func (s *stubUsecase) DeletePortMapRule(context.Context, uint) error { return nil }

func (s *stubUsecase) ListPortForwards(context.Context) ([]domain.PortForward, error) {
	return []domain.PortForward{}, nil
}

func (s *stubUsecase) ListDevices(context.Context) (*usecase.LANDeviceList, error) {
	return s.devices, s.devicesErr
}

func (s *stubUsecase) Overview(context.Context) (*usecase.OverviewView, error) {
	return &usecase.OverviewView{State: "working"}, nil
}

func (s *stubUsecase) History(_ context.Context, hours int) (*usecase.HistoryView, error) {
	s.historyHours = hours
	return &usecase.HistoryView{}, nil
}

func (s *stubUsecase) EventsFeed(_ context.Context, limit int) ([]feed.Event, error) {
	s.feedLimit = limit
	return []feed.Event{}, nil
}

func (s *stubUsecase) RetryVPN(context.Context) (*usecase.VPNRetryView, error) {
	return s.retry, s.retryErr
}

func (s *stubUsecase) FlushTraffic(context.Context) {}

func (s *stubUsecase) StopSetup(context.Context) error { return nil }

func (s *stubUsecase) PanelAnswers(context.Context) error { return nil }

func (s *stubUsecase) SetDeviceLabel(_ context.Context, mac, label string) error {
	s.labelledMAC, s.labelledAs = mac, label
	return s.setLabelErr
}

func (s *stubUsecase) ListVPNProfiles(context.Context) ([]usecase.VPNProfileView, error) {
	return s.vpnProfiles, nil
}

func (s *stubUsecase) CreateVPNProfile(_ context.Context, req usecase.CreateVPNProfileRequest) (*usecase.VPNProfileView, error) {
	s.vpnCreated = &req
	if s.vpnCreateErr != nil {
		return nil, s.vpnCreateErr
	}
	return &usecase.VPNProfileView{ID: 1, Name: req.Name}, nil
}

func (s *stubUsecase) UpdateVPNProfile(_ context.Context, id uint, req usecase.CreateVPNProfileRequest) (
	*usecase.VPNProfileView, []domain.Verdict, *usecase.ApplyView, error) {
	s.vpnCreated = &req
	if s.vpnCreateErr != nil {
		return nil, nil, nil, s.vpnCreateErr
	}
	return &usecase.VPNProfileView{ID: id, Name: req.Name}, s.vpnVerdicts, s.vpnApplyView, nil
}

func (s *stubUsecase) DeleteVPNProfile(_ context.Context, id uint) (*usecase.ApplyView, error) {
	s.vpnDeletedID = id
	return s.vpnApplyView, s.vpnDeleteErr
}

func (s *stubUsecase) ResetVPNTraffic(_ context.Context, id uint) error {
	s.vpnResetID = id
	return s.vpnResetErr
}

func (s *stubUsecase) SetVPNRole(_ context.Context, id uint, role domain.VPNRole) error {
	s.vpnRoleID, s.vpnRole = id, role
	return s.vpnRoleErr
}

func (s *stubUsecase) ParseVPNInput(_ context.Context, raw string) (*domain.WireGuardConfig, []domain.Verdict, error) {
	s.vpnParsed = raw
	if s.vpnParseErr != nil {
		return nil, nil, s.vpnParseErr
	}
	return &domain.WireGuardConfig{Address: "10.66.0.2/32"}, s.vpnVerdicts, nil
}

func (s *stubUsecase) GenerateVPNKeypair() (string, string, error) {
	return "private", "public", nil
}

func (s *stubUsecase) EnableVPNProfile(_ context.Context, id uint, role domain.VPNRole) ([]domain.Verdict, *usecase.ApplyView, error) {
	s.vpnEnabledID, s.vpnRole = id, role
	return s.vpnVerdicts, s.vpnApplyView, s.vpnApplyErr
}

func (s *stubUsecase) UseVPNProfile(_ context.Context, id uint) ([]domain.Verdict, *usecase.ApplyView, error) {
	s.vpnUsedID = id
	return s.vpnVerdicts, s.vpnApplyView, s.vpnApplyErr
}

func (s *stubUsecase) DisableVPNProfile(_ context.Context, id uint) ([]domain.Verdict, *usecase.ApplyView, error) {
	s.vpnDisabledID = id
	return s.vpnVerdicts, s.vpnApplyView, s.vpnApplyErr
}

func (s *stubUsecase) SetVPNProfileRole(_ context.Context, id uint, priority, weight int) error {
	s.vpnRoleID, s.vpnRolePrio, s.vpnRoleWeight = id, priority, weight
	return s.vpnRoleErr
}

func (s *stubUsecase) SetVPNProfileTransport(_ context.Context, id uint, uplinkKey string) error {
	s.vpnTransportID, s.vpnTransportKey = id, uplinkKey
	return s.vpnTransportErr
}

func (s *stubUsecase) SetPoolStrategy(_ context.Context, strategy string) error {
	s.poolStrategy = strategy
	return s.poolStrategyErr
}

func (s *stubUsecase) SetPoolOrder(_ context.Context, ids []uint) error {
	s.poolOrder = ids
	return s.poolOrderErr
}

func (s *stubUsecase) NasNetVPN(context.Context) (*usecase.NasNetVPNView, error) {
	return s.nasnetView, s.nasnetErr
}
func (s *stubUsecase) ClaimNasNetVPN(context.Context) (*usecase.NasNetVPNView, error) {
	s.nasnetClaims++
	return s.nasnetView, s.nasnetErr
}
func (s *stubUsecase) ClaimNasNetVPNNow(context.Context) (*usecase.VPNProfileView, error) {
	return nil, s.nasnetErr
}
func (s *stubUsecase) StopNasNetVPN(context.Context) error {
	s.nasnetStops++
	return s.nasnetErr
}
func (s *stubUsecase) StartNasNetLoop(context.Context) {}

func (s *stubUsecase) VPNStatus(context.Context) (*usecase.VPNPoolStatusView, error) {
	if s.vpnStatus == nil {
		return &usecase.VPNPoolStatusView{Tunnels: []usecase.TunnelStatusView{}, KillSwitch: true}, nil
	}
	return s.vpnStatus, nil
}

func (s *stubUsecase) FlowGraph(context.Context) (*usecase.FlowView, error) {
	if s.flowView != nil {
		return s.flowView, nil
	}
	return &usecase.FlowView{
		Nodes: []usecase.FlowNode{}, Edges: []usecase.FlowEdge{},
		Mismatches: []usecase.FlowMismatch{},
		Counters:   map[string]usecase.FlowCounter{},
	}, nil
}

func (s *stubUsecase) TraceFlow(_ context.Context, req usecase.TraceRequest) (*usecase.TraceView, error) {
	if s.traceErr != nil {
		return nil, s.traceErr
	}
	if s.traceView != nil {
		return s.traceView, nil
	}
	return &usecase.TraceView{Dest: req.Dest, Source: req.Source}, nil
}

func (s *stubUsecase) FlowConns(context.Context) (*usecase.FlowConnsView, error) {
	if s.connsView != nil {
		return s.connsView, nil
	}
	return &usecase.FlowConnsView{Flows: []usecase.FlowConn{}}, nil
}

func (s *stubUsecase) RecentNetworkEvents(context.Context) ([]events.Event, error) {
	return s.flowEvents, nil
}

func (s *stubUsecase) CreatePortForward(_ context.Context, _ domain.PortForward, confirmed bool) ([]domain.Verdict, error) {
	return s.portForwardVerdicts, stubVerdictErr(s.portForwardVerdicts, confirmed)
}

func (s *stubUsecase) UpdatePortForward(_ context.Context, _ domain.PortForward, confirmed bool) ([]domain.Verdict, error) {
	return s.portForwardVerdicts, stubVerdictErr(s.portForwardVerdicts, confirmed)
}

func (s *stubUsecase) DeletePortForward(_ context.Context, id uint) error {
	s.deletedPFID = id
	return nil
}

func (s *stubUsecase) OnInboundsChanged(context.Context) error     { return nil }
func (s *stubUsecase) RefreshDomesticRanges(context.Context) error { return nil }

func (s *stubUsecase) DomesticList(context.Context) (*usecase.DomesticListView, error) {
	return &usecase.DomesticListView{Own: s.domesticAddrs}, nil
}
func (s *stubUsecase) UpdateDomesticList(context.Context) error { return s.domesticListErr }
func (s *stubUsecase) SaveDomesticAddr(_ context.Context, a domain.DomesticAddr) error {
	s.domesticAddrs = append(s.domesticAddrs, a)
	return s.domesticListErr
}
func (s *stubUsecase) DeleteDomesticAddr(_ context.Context, id uint) error {
	s.deletedAddr = id
	return s.domesticListErr
}

func (s *stubUsecase) IsDomesticAddr(context.Context, netip.Addr) bool { return false }
func (s *stubUsecase) DomesticPrefixes(context.Context) []netip.Prefix { return nil }
func (s *stubUsecase) StartRangesRefreshLoop(context.Context)          {}

func stubVerdictErr(vs []domain.Verdict, confirmed bool) error {
	if domain.Rejected(vs) {
		return usecase.ErrValidationFailed
	}
	for _, v := range vs {
		if v.Level == domain.LevelConfirm && !confirmed {
			return usecase.ErrConfirmRequired
		}
	}
	return nil
}

func (s *stubUsecase) Enumerate(context.Context) ([]usecase.InterfaceView, error) {
	return []usecase.InterfaceView{{Role: "wan", Slot: "domestic"}}, nil
}

func (s *stubUsecase) State(context.Context) (*usecase.StateView, error) {
	return &usecase.StateView{RouterMode: true, TakeoverDone: false,
		Warnings: []string{"network not managed by nasnet yet — assign roles to finish setup"}}, nil
}

func (s *stubUsecase) Plan(_ context.Context, _ domain.ChangeRequest) (*usecase.PlanView, error) {
	s.planCalled = true
	if s.planView != nil {
		return s.planView, nil
	}
	return &usecase.PlanView{Ops: []string{"move netplan configuration aside"}}, nil
}

func (s *stubUsecase) Apply(_ context.Context, _ domain.ChangeRequest) (*usecase.ApplyView, error) {
	s.applyCalled = true
	if s.applyErr != nil {
		return nil, s.applyErr
	}
	return &usecase.ApplyView{PlanID: 7, ConfirmDeadlineUnix: 1_800_000_090}, nil
}

func (s *stubUsecase) Confirm(ctx context.Context, id uint) error {
	s.confirmedID = id
	s.confirmedBy, _ = domain.CallerFrom(ctx)
	return s.confirmErr
}
func (s *stubUsecase) RollbackPlan(context.Context, uint) error       { return nil }
func (s *stubUsecase) Rollback(context.Context) error                 { return nil }
func (s *stubUsecase) Reconcile(context.Context) error                { return nil }
func (s *stubUsecase) StartHealthLoop(context.Context, time.Duration) {}

func (s *stubUsecase) SetHealthConfig(usecase.HealthConfig) {}

func (s *stubUsecase) HealthState(context.Context) (*usecase.HealthView, error) {
	return &usecase.HealthView{}, nil
}

func (s *stubUsecase) SetUplinkForce(context.Context, string, string) error { return nil }
func (s *stubUsecase) Groups(context.Context) ([]domain.WANGroup, error) {
	return []domain.WANGroup{{Name: "domestic"}}, nil
}
func (s *stubUsecase) SetLabel(context.Context, string, string) error { return nil }
func (s *stubUsecase) IngressUplinkIfName() string                    { return "enp1s0" }

func (s *stubUsecase) RouterWANs(context.Context) []usecase.RouterWANView { return nil }

func newRouter(t *testing.T, uc usecase.NetworkUsecase, routerMode bool) *gin.Engine {
	t.Helper()
	gin.SetMode(gin.TestMode)
	r := gin.New()
	NewHandler(uc, routerMode).RegisterRoutes(r.Group("/api/v1"))
	return r
}

func do(t *testing.T, r *gin.Engine, method, path, body string) *httptest.ResponseRecorder {
	t.Helper()
	req := httptest.NewRequest(method, path, strings.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)
	return w
}

// 404, not 500 and not an empty 200 — that's what hides the section in the UI.
func TestRoutes_404WhenRouterModeIsOff(t *testing.T) {
	r := newRouter(t, &stubUsecase{}, false)
	for _, path := range []string{
		"/api/v1/network/interfaces", "/api/v1/network/state", "/api/v1/network/groups",
	} {
		if w := do(t, r, "GET", path, ""); w.Code != http.StatusNotFound {
			t.Errorf("GET %s = %d, want 404", path, w.Code)
		}
	}
	if w := do(t, r, "POST", "/api/v1/network/apply", "{}"); w.Code != http.StatusNotFound {
		t.Errorf("POST apply = %d, want 404", w.Code)
	}
}

func TestGetInterfaces(t *testing.T) {
	w := do(t, newRouter(t, &stubUsecase{}, true), "GET", "/api/v1/network/interfaces", "")
	if w.Code != http.StatusOK {
		t.Fatalf("code = %d, body = %s", w.Code, w.Body.String())
	}
	var resp struct {
		Success bool                    `json:"success"`
		Data    []usecase.InterfaceView `json:"data"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
		t.Fatal(err)
	}
	if !resp.Success || len(resp.Data) != 1 || resp.Data[0].Slot != "domestic" {
		t.Errorf("resp = %+v", resp)
	}
}

// The plan endpoint is a dry run and must never apply.
func TestPostPlan_IsADryRun(t *testing.T) {
	uc := &stubUsecase{}
	w := do(t, newRouter(t, uc, true), "POST", "/api/v1/network/plan",
		`{"interface_id":1,"role":"wan","slot":"domestic"}`)
	if w.Code != http.StatusOK {
		t.Fatalf("code = %d, body = %s", w.Code, w.Body.String())
	}
	if !uc.planCalled {
		t.Error("Plan was not called")
	}
	if uc.applyCalled {
		t.Error("the dry-run endpoint applied the change")
	}
}

// A rejected plan is a 400 carrying the verdicts, so the UI names the rule.
func TestPostApply_RejectedPlanReturnsTheVerdicts(t *testing.T) {
	uc := &stubUsecase{planView: &usecase.PlanView{Verdicts: []domain.Verdict{
		{Rule: "V8", Level: domain.LevelReject, Message: "enp1s0 already holds the lan role"},
	}}}
	w := do(t, newRouter(t, uc, true), "POST", "/api/v1/network/apply",
		`{"interface_id":2,"role":"lan"}`)
	if w.Code != http.StatusBadRequest {
		t.Fatalf("code = %d, body = %s", w.Code, w.Body.String())
	}
	if !strings.Contains(w.Body.String(), "V8") {
		t.Errorf("response does not name the failing rule: %s", w.Body.String())
	}
	if uc.applyCalled {
		t.Error("a rejected plan was applied anyway")
	}
}

func TestPostApply_ReturnsThePlanIDAndDeadline(t *testing.T) {
	w := do(t, newRouter(t, &stubUsecase{}, true), "POST", "/api/v1/network/apply",
		`{"interface_id":1,"role":"wan","slot":"domestic"}`)
	if w.Code != http.StatusOK {
		t.Fatalf("code = %d, body = %s", w.Code, w.Body.String())
	}
	if !strings.Contains(w.Body.String(), "1800000090") {
		t.Errorf("response has no confirm deadline: %s", w.Body.String())
	}
}

// An unprivileged panel can't take the apply lock; the toast must say how to fix it.
func TestPostApply_PermissionDeniedNamesTheRepair(t *testing.T) {
	lockErr := &fs.PathError{Op: "mkdir", Path: "/var/lib/nasnet", Err: syscall.EACCES}
	uc := &stubUsecase{applyErr: lockErr}
	w := do(t, newRouter(t, uc, true), "POST", "/api/v1/network/apply",
		`{"interface_id":1,"role":"wan","slot":"domestic"}`)
	if w.Code != http.StatusInternalServerError {
		t.Fatalf("code = %d, body = %s", w.Code, w.Body.String())
	}
	body := w.Body.String()
	if !strings.Contains(body, "permission denied") || !strings.Contains(body, "run nasnet on the router") {
		t.Errorf("error does not explain the repair: %s", body)
	}

	uc.applyErr = errors.New("op failed")
	if body := do(t, newRouter(t, uc, true), "POST", "/api/v1/network/apply",
		`{"interface_id":1,"role":"wan","slot":"domestic"}`).Body.String(); strings.Contains(body, "run nasnet") {
		t.Errorf("an unrelated failure got the repair hint: %s", body)
	}
}

// The box may re-address itself mid-apply, so the UI can't always know the id.
func TestPostConfirm_AcceptsAnEmptyBody(t *testing.T) {
	uc := &stubUsecase{}
	if w := do(t, newRouter(t, uc, true), "POST", "/api/v1/network/confirm", ""); w.Code != http.StatusOK {
		t.Fatalf("code = %d, body = %s", w.Code, w.Body.String())
	}
	if uc.confirmedID != 0 {
		t.Errorf("confirmedID = %d, want 0 for an empty body", uc.confirmedID)
	}
}

// "Not yet" isn't "no": the page asks again.
func TestConfirm_TooEarlyIsAConflict(t *testing.T) {
	for err, want := range map[error]int{
		domain.ErrStillApplying: http.StatusConflict, errors.New("nothing to confirm"): http.StatusBadRequest,
	} {
		uc := &stubUsecase{confirmErr: err}
		if w := do(t, newRouter(t, uc, true), "POST", "/api/v1/network/confirm", ""); w.Code != want {
			t.Errorf("%v: code = %d, want %d", err, w.Code, want)
		}
	}
}

// State must work pre-takeover so the UI can show the finish-setup banner.
func TestGetState_ReportsPreTakeover(t *testing.T) {
	w := do(t, newRouter(t, &stubUsecase{}, true), "GET", "/api/v1/network/state", "")
	if w.Code != http.StatusOK {
		t.Fatalf("code = %d", w.Code)
	}
	if !strings.Contains(w.Body.String(), "finish setup") {
		t.Errorf("state does not carry the finish-setup warning: %s", w.Body.String())
	}
}

func (s *stubUsecase) Radios(context.Context) ([]usecase.RadioView, error) {
	return s.radios, s.radiosErr
}

func (s *stubUsecase) EnableAP(_ context.Context, cfg domain.WifiConfig) ([]domain.Verdict, *usecase.ApplyView, error) {
	if s.wifiEnableErr != nil {
		return nil, nil, s.wifiEnableErr
	}
	s.wifiEnabled = &cfg
	if domain.Rejected(s.wifiVerdicts) {
		return s.wifiVerdicts, nil, nil
	}
	return s.wifiVerdicts, &usecase.ApplyView{PlanID: 11, ConfirmDeadlineUnix: 1_800_000_090}, nil
}

func (s *stubUsecase) ListWifiNetworks(context.Context) ([]usecase.WifiNetworkView, error) {
	return s.addedWifi, nil
}

func (s *stubUsecase) SaveWifiNetwork(_ context.Context, n domain.WifiNetwork) ([]domain.Verdict, *usecase.ApplyView, error) {
	s.savedWifi = &n
	return nil, &usecase.ApplyView{}, nil
}

func (s *stubUsecase) DeleteWifiNetwork(_ context.Context, id uint) (*usecase.ApplyView, error) {
	s.deletedWifi = id
	return &usecase.ApplyView{}, nil
}

func (s *stubUsecase) WifiNetworkPassword(context.Context, uint) (*usecase.WifiPasswordView, error) {
	return s.wifiPassword, nil
}

func (s *stubUsecase) WifiClients(context.Context) ([]usecase.WifiClient, error) { return nil, nil }

func (s *stubUsecase) WifiPassword(_ context.Context, key string) (*usecase.WifiPasswordView, error) {
	s.wifiPassKey = key
	if s.wifiPassword == nil {
		return nil, errors.New("wlp3s0 has no home network yet")
	}
	return s.wifiPassword, nil
}

func (s *stubUsecase) StartDetect(_ context.Context, force bool, peer string) (*usecase.DetectView, error) {
	s.detectForce, s.detectPeer = force, peer
	return s.detectView, s.detectErr
}

func (s *stubUsecase) DetectState(_ context.Context, peer string) (*usecase.DetectView, error) {
	s.detectPeer = peer
	return s.detectView, s.detectErr
}

func (s *stubUsecase) StopDetect(context.Context) error  { return nil }
func (s *stubUsecase) CleanDetect(context.Context) error { return nil }

func (s *stubUsecase) ScanSetupWifi(_ context.Context, id uint) ([]usecase.SetupWifiNetwork, error) {
	if id != 2 {
		return nil, errors.New("no such card")
	}
	return []usecase.SetupWifiNetwork{{SSID: "STARLINK", Signal: "strong", Secure: true, StarlinkLike: true}}, nil
}

func (s *stubUsecase) JoinSetupWifi(_ context.Context, id uint, ssid, psk, _ string) (*usecase.DetectView, error) {
	s.joined = [3]string{fmt.Sprint(id), ssid, psk}
	return s.detectView, s.joinErr
}

func (s *stubUsecase) LeaveSetupWifi(context.Context) error { s.left++; return nil }

func (s *stubUsecase) DisableHomeWifi(ctx context.Context) (*usecase.ApplyView, error) {
	return s.DisableWifi(ctx, "all")
}

func (s *stubUsecase) DisableWifi(_ context.Context, key string) (*usecase.ApplyView, error) {
	s.wifiDisabled = key
	return &usecase.ApplyView{PlanID: 12}, nil
}

func (s *stubUsecase) ScanWifi(_ context.Context, key string) ([]system.WifiNetwork, error) {
	s.wifiScanned = key
	return s.wifiNets, s.wifiScanErr
}

func (s *stubUsecase) ConnectWifi(_ context.Context, key, ssid, psk string) (*usecase.ApplyView, error) {
	s.wifiConnected = [3]string{key, ssid, psk}
	return &usecase.ApplyView{PlanID: 13}, nil
}
