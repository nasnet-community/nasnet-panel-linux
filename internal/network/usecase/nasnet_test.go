package usecase

import (
	"context"
	"errors"
	"net/netip"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/nasnet-community/nasnet-panel-linux/internal/network/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/network/system"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/events"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/nasnetapi"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/netmark"
)

const testDeviceID = "6e6e7001-7631-6d6b-abcd-aaaabbbbcccc"

type fakeNasNetRepo struct {
	mu sync.Mutex
	st domain.NasNetVPN
}

func (f *fakeNasNetRepo) Get(context.Context) (*domain.NasNetVPN, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	st := f.st
	if st.Status == "" {
		st.Status = domain.NasNetNone
	}
	return &st, nil
}

func (f *fakeNasNetRepo) Save(_ context.Context, st *domain.NasNetVPN) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.st = *st
	return nil
}

// fakeNasNetAPI answers every line the same way unless told otherwise.
type fakeNasNetAPI struct {
	acc      *nasnetapi.Account
	err      error
	noLookup map[string]bool
	during   func(NasNetLine)

	asked []NasNetLine
}

func (f *fakeNasNetAPI) Resolve(_ context.Context, line NasNetLine) (netip.Addr, error) {
	if f.noLookup[line.Name] {
		f.asked = append(f.asked, line)
		return netip.Addr{}, errors.New("no answer")
	}
	return netip.MustParseAddr("203.0.113.7"), nil
}

func (f *fakeNasNetAPI) Account(_ context.Context, line NasNetLine, addr netip.Addr, id string) (*nasnetapi.Account, error) {
	f.asked = append(f.asked, line)
	if addr.String() != "203.0.113.7" || id != testDeviceID {
		return nil, errors.New("asked the wrong place for the wrong device")
	}
	if f.during != nil {
		f.during(line)
	}
	return f.acc, f.err
}

func (f *fakeNasNetAPI) names() []string {
	var out []string
	for _, l := range f.asked {
		out = append(out, l.Name)
	}
	return out
}

// hostDoH resolves only the names it knows.
type hostDoH map[string]string

func (h hostDoH) Resolve(_ context.Context, host string) (netip.Addr, error) {
	if a, err := netip.ParseAddr(host); err == nil {
		return a, nil // like the real one
	}
	if a := h[host]; a != "" {
		return netip.MustParseAddr(a), nil
	}
	return netip.Addr{}, errors.New("no such host")
}

func testAccount(address string) *nasnetapi.Account {
	return &nasnetapi.Account{
		Primary: "vpn1.example.com", Fallback1: "vpn2.example.com", Fallback2: "vpn3.example.com",
		WireGuard: &nasnetapi.WireGuard{PrivateKey: tPriv, PublicKey: tPub, Port: 51820, MTU: 1380, Keepalive: 25,
			Config: "[Interface]\nPrivateKey = " + tPriv + "\nAddress = " + address + "\nDNS = 1.1.1.1\n\n" +
				"[Peer]\nPublicKey = " + tPub + "\nAllowedIPs = 0.0.0.0/0, ::/0\nEndpoint = vpn1.example.com:51820\n"},
	}
}

type nasnetFixture struct {
	*vpnFixture
	api *fakeNasNetAPI
	st  *fakeNasNetRepo
}

func newNasNetFixture(t *testing.T) *nasnetFixture {
	t.Helper()
	f := &nasnetFixture{vpnFixture: newVPNFixture(t), st: &fakeNasNetRepo{},
		api: &fakeNasNetAPI{acc: testAccount("10.9.0.77/32")}}
	f.uc.NasNetRepo, f.uc.NasNetAPI = f.st, f.api
	f.uc.NasNetDeviceID = func() (string, error) { return testDeviceID, nil }
	f.uc.DoH = hostDoH{"vpn1.example.com": "192.0.2.1", "vpn2.example.com": "192.0.2.2", "vpn3.example.com": "192.0.2.3"}
	f.uc.IfRepo = &stubIfRepo{rows: []domain.NetworkInterface{
		{ID: 1, Key: "k-dom", IfName: "enp1s0", Label: "home", Role: domain.RoleWAN,
			Slot: domain.SlotDomestic, Present: true, Healthy: true, DNSServer: "192.0.2.53"},
		{ID: 2, Key: "k-sec", IfName: "enp2s0", Label: "dish", Role: domain.RoleWAN,
			Slot: domain.SlotSecondary, Present: true, Healthy: true},
	}}
	uplinks, err := f.uc.uplinks(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if err := ApplyKillSwitchState(context.Background(), f.nft, uplinks, nil, nil); err != nil {
		t.Fatal(err)
	}
	return f
}

func (f *nasnetFixture) apiIPs() []string { return f.nft.Snapshot().KillSwitch.APIIPs }

func (f *nasnetFixture) config(t *testing.T, id uint) *domain.WireGuardConfig {
	t.Helper()
	p, err := f.repo.Get(context.Background(), id)
	if err != nil {
		t.Fatal(err)
	}
	cfg, err := decodeWGConfig(p)
	if err != nil {
		t.Fatal(err)
	}
	return cfg
}

// enable puts the claimed profile in the pool the way an apply leaves it.
func (f *nasnetFixture) enable(t *testing.T) {
	t.Helper()
	i := len(f.repo.rows) - 1
	f.repo.rows[i].Enabled, f.repo.rows[i].WGSlot = true, slotOf(i)
	if err := f.uc.applyVPNDevices(context.Background()); err != nil {
		t.Fatal(err)
	}
}

func (f *nasnetFixture) retryIn(t *testing.T) time.Duration {
	t.Helper()
	if f.st.st.NextTryAt == nil {
		t.Fatal("no next try")
	}
	return time.Until(*f.st.st.NextTryAt).Round(time.Second)
}

func TestClaimNasNet_MakesOneProfileAndLeavesItOff(t *testing.T) {
	ctx := context.Background()
	f := newNasNetFixture(t)
	v, err := f.uc.ClaimNasNetVPNNow(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if v.Name != domain.NasNetProfileName || v.Source != domain.VPNSourceNasNet || v.Enabled {
		t.Errorf("profile = %+v", v)
	}
	if v.Server != "vpn1.example.com" ||
		!slices.Equal(v.Servers, []string{"vpn1.example.com", "vpn2.example.com", "vpn3.example.com"}) {
		t.Errorf("servers = %q of %v", v.Server, v.Servers)
	}
	c := v.Config
	if c.Address != "10.9.0.77/32" || c.MTU != 1380 || c.Peer.PersistentKeepalive != 25 ||
		!slices.Equal(c.Peer.AllowedIPs, []string{"0.0.0.0/0"}) {
		t.Errorf("config = %+v", c)
	}
	st, err := f.uc.NasNetVPN(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if st.Status != domain.NasNetReady || st.ProfileID != v.ID || st.Enabled || st.Reason != "" || st.RefreshedAt == nil {
		t.Errorf("status = %+v", st)
	}
	if got := f.retryIn(t); got != nasnetRefreshEvery {
		t.Errorf("next refresh in %v, want %v", got, nasnetRefreshEvery)
	}
}

func TestClaimNasNet_AgainUpdatesInPlace(t *testing.T) {
	ctx := context.Background()
	f := newNasNetFixture(t)
	// Someone's own VPN with our name is still theirs.
	own := wgConfigJSON(t, nil)
	f.repo.rows = []domain.VPNProfile{{ID: 1, Name: domain.NasNetProfileName, Weight: 1, Config: own}}
	f.repo.nextID = 1
	if _, err := f.uc.ClaimNasNetVPNNow(ctx); err != nil {
		t.Fatal(err)
	}
	if _, err := f.uc.UpdateVPNProfile(ctx, 2, CreateVPNProfileRequest{Name: "Free one"}); err != nil {
		t.Fatal(err)
	}
	f.uc.saveServer(ctx, 2, "vpn2.example.com:51820", "192.0.2.2")

	f.api.acc = testAccount("10.9.0.88/32")
	v, err := f.uc.ClaimNasNetVPNNow(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if len(f.repo.rows) != 2 || v.ID != 2 {
		t.Fatalf("%d profiles, claimed %d; want the same two", len(f.repo.rows), v.ID)
	}
	if v.Name != "Free one" || v.Config.Address != "10.9.0.88/32" {
		t.Errorf("profile = %+v", v)
	}
	if v.Server != "vpn2.example.com" || v.Config.PinnedEndpointIP != "192.0.2.2" {
		t.Errorf("a refresh moved a working tunnel to %q", v.Server)
	}
	if f.repo.rows[0].Config != own {
		t.Error("the claim touched someone's own VPN")
	}
}

func TestClaimNasNet_AnAccountWithoutWireGuardFailsAndRetries(t *testing.T) {
	ctx := context.Background()
	f := newNasNetFixture(t)
	f.api.acc = &nasnetapi.Account{Primary: "vpn1.example.com"}
	for i, want := range []time.Duration{nasnetFirstRetry, nasnetRetryEvery, nasnetRetryEvery} {
		var err error
		if i == 0 {
			_, err = f.uc.ClaimNasNetVPNNow(ctx)
		} else {
			_, err = f.uc.tryNasNet(ctx, false)
		}
		if !errors.Is(err, errNoWireGuard) {
			t.Fatalf("err = %v", err)
		}
		if got := f.retryIn(t); got != want {
			t.Errorf("try %d: next in %v, want %v", i+1, got, want)
		}
	}
	v, _ := f.uc.NasNetVPN(ctx)
	if v.Status != domain.NasNetFailed || v.Reason != "NasNet has no WireGuard VPN for this router." || v.NextTryAt == nil {
		t.Errorf("status = %+v", v)
	}
	if len(f.repo.rows) != 0 {
		t.Error("stored a profile with nothing in it")
	}
}

func TestClaimNasNet_ABuildWithoutTheSecretAsksNobody(t *testing.T) {
	ctx := context.Background()
	f := newNasNetFixture(t)
	f.uc.NasNetDeviceID = func() (string, error) { return "", nasnetapi.ErrNoSecret }
	if _, err := f.uc.ClaimNasNetVPN(ctx); !errors.Is(err, nasnetapi.ErrNoSecret) {
		t.Errorf("err = %v", err)
	}
	if len(f.api.asked) != 0 || f.st.st.Wanted {
		t.Error("it went ahead anyway")
	}
	v, err := f.uc.NasNetVPN(ctx)
	if err != nil || v.Supported || v.Status != domain.NasNetNone || v.Reason == "" {
		t.Errorf("status = %+v, %v", v, err)
	}
}

func TestNasNetLoop_OnlyRunsWhatSomeoneAskedFor(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	f := newNasNetFixture(t)
	if _, err := f.uc.tryNasNet(ctx, true); err != nil || len(f.api.asked) != 0 {
		t.Fatalf("asked %v with no claim made, err %v", f.api.names(), err)
	}

	answer := make(chan struct{})
	f.api.during = func(NasNetLine) { <-answer }
	f.uc.StartNasNetLoop(ctx)
	v, err := f.uc.ClaimNasNetVPN(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if v.Status != domain.NasNetGetting {
		t.Errorf("status = %q right after the claim", v.Status)
	}
	close(answer)
	deadline := time.Now().Add(5 * time.Second)
	for {
		if st, _ := f.st.Get(ctx); st.Status == domain.NasNetReady {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("the loop never brought it")
		}
		time.Sleep(5 * time.Millisecond)
	}
}

func TestDeleteNasNetProfile_StopsTheRetries(t *testing.T) {
	ctx := context.Background()
	f := newNasNetFixture(t)
	v, err := f.uc.ClaimNasNetVPNNow(ctx)
	if err != nil {
		t.Fatal(err)
	}
	// Deleted while a refresh is waiting for its answer.
	f.api.during = func(NasNetLine) {
		if err := f.uc.DeleteVPNProfile(ctx, v.ID); err != nil {
			t.Error(err)
		}
	}
	if _, err := f.uc.tryNasNet(ctx, false); !errors.Is(err, errNasNetStopped) {
		t.Errorf("err = %v, want the stop", err)
	}
	if len(f.repo.rows) != 0 {
		t.Fatal("the answer brought the deleted VPN back")
	}
	if st := f.st.st; st.Wanted || st.Status != domain.NasNetNone || st.NextTryAt != nil {
		t.Errorf("still wanted: %+v", st)
	}
}

func TestStopNasNet_OnlyWhileThereIsNothingToDelete(t *testing.T) {
	ctx := context.Background()
	f := newNasNetFixture(t)
	f.api.err = &nasnetapi.APIError{Status: 503}
	if _, err := f.uc.ClaimNasNetVPNNow(ctx); err == nil {
		t.Fatal("no error")
	}
	if len(f.apiIPs()) == 0 {
		t.Fatal("the exemption closed between retries, so each one re-renders the table twice")
	}
	if err := f.uc.StopNasNetVPN(ctx); err != nil || f.st.st.Wanted {
		t.Fatalf("err = %v, wanted = %v", err, f.st.st.Wanted)
	}
	if len(f.apiIPs()) != 0 {
		t.Error("the exemption outlived the claim")
	}

	f.api.err = nil
	if _, err := f.uc.ClaimNasNetVPNNow(ctx); err != nil {
		t.Fatal(err)
	}
	if err := f.uc.StopNasNetVPN(ctx); !errors.Is(err, ErrValidationFailed) || !f.st.st.Wanted {
		t.Errorf("err = %v, want a pointer to the list", err)
	}
}

func TestNasNetLines_SecondaryThenVPNThenDomestic(t *testing.T) {
	ctx := context.Background()
	f := newNasNetFixture(t)
	f.repo.rows = []domain.VPNProfile{{ID: 1, Name: "own", Enabled: true, Weight: 1, WGSlot: slotOf(0),
		Config: wgConfigJSON(t, func(c *domain.WireGuardConfig) { c.Peer.Endpoint = "192.0.2.9:51820" })}}
	if err := f.uc.applyVPNDevices(ctx); err != nil {
		t.Fatal(err)
	}
	f.wg.State("nasnet-wg0").Stat = &system.WGStatus{LastHandshake: time.Now()}

	if len(f.apiIPs()) != 0 {
		t.Error("the exemption is open before anyone asked")
	}
	f.api.err = errors.New("timeout")
	f.api.during = func(l NasNetLine) {
		if l.KillSwitched && len(f.apiIPs()) == 0 {
			t.Errorf("%s asks while the kill switch still drops it", l.Name)
		}
	}
	if _, _, err := f.uc.askNasNet(ctx); !errors.Is(err, errNasNetUnreachable) {
		t.Errorf("err = %v", err)
	}
	if got := f.api.names(); !slices.Equal(got, []string{"dish", "the VPN", "home"}) {
		t.Fatalf("asked over %v", got)
	}
	for i, want := range []uint32{netmark.PinMark(2), netmark.GroupMark(netmark.GroupForeign), netmark.PinMark(1)} {
		if f.api.asked[i].Mark != want {
			t.Errorf("%s: mark 0x%08x, want 0x%08x", f.api.asked[i].Name, f.api.asked[i].Mark, want)
		}
	}
	if dns := f.api.asked[2].DNS; !slices.Equal(dns, []string{"192.0.2.53"}) {
		t.Errorf("the domestic line looks up through %v, want its own server", dns)
	}
	if got := f.apiIPs(); !slices.Equal(got, []string{"203.0.113.7"}) {
		t.Errorf("exempted %v", got)
	}

	// A reconcile in the middle keeps it, and an answer closes it.
	uplinks, _ := f.uc.uplinks(ctx)
	if err := ApplyKillSwitchState(ctx, f.nft, uplinks, nil, nil); err != nil {
		t.Fatal(err)
	}
	if len(f.apiIPs()) == 0 {
		t.Error("a reconcile cut the claim off")
	}
	f.api.err, f.api.during = nil, nil
	if _, err := f.uc.ClaimNasNetVPNNow(ctx); err != nil {
		t.Fatal(err)
	}
	if len(f.apiIPs()) != 0 {
		t.Error("the exemption outlived the claim")
	}
}

func TestNasNetLines_SkipsLinesThatAreDown(t *testing.T) {
	ctx := context.Background()
	f := newNasNetFixture(t)
	rows := f.uc.IfRepo.(*stubIfRepo).rows
	names := func() []string {
		lines, err := f.uc.nasnetLines(ctx)
		if err != nil {
			t.Fatal(err)
		}
		var out []string
		for _, l := range lines {
			out = append(out, l.Name)
		}
		return out
	}
	rows[0].Healthy = false
	if got := names(); !slices.Equal(got, []string{"dish"}) {
		t.Errorf("lines = %v", got)
	}
	// Nothing is measured yet just after boot.
	rows[1].Healthy = false
	if got := names(); !slices.Equal(got, []string{"dish", "home"}) {
		t.Errorf("lines = %v", got)
	}
	f.uc.IfRepo = &stubIfRepo{}
	if got := names(); !slices.Equal(got, []string{"the default route"}) {
		t.Errorf("lines = %v", got)
	}
}

// The API's own answer explains more than the timeouts around it.
func TestAskNasNet_AnAnswerBeatsATimeout(t *testing.T) {
	f := newNasNetFixture(t)
	f.api.noLookup = map[string]bool{"home": true}
	f.api.err = &nasnetapi.APIError{Status: 403}
	_, _, err := f.uc.askNasNet(context.Background())
	if got := nasnetReason(err); got != "NasNet didn't accept this router." {
		t.Errorf("reason = %q", got)
	}
	if got := f.api.names(); !slices.Equal(got, []string{"dish", "home"}) {
		t.Errorf("asked over %v, want every line tried", got)
	}
}

func TestNasNetRefresh_AFailureDoesNotTakeAWorkingVPNAway(t *testing.T) {
	ctx := context.Background()
	f := newNasNetFixture(t)
	if _, err := f.uc.ClaimNasNetVPNNow(ctx); err != nil {
		t.Fatal(err)
	}
	f.api.err = errors.New("timeout")
	_, _ = f.uc.tryNasNet(ctx, false)
	v, _ := f.uc.NasNetVPN(ctx)
	if v.Status != domain.NasNetReady || v.Reason == "" || v.NextTryAt == nil {
		t.Errorf("status = %+v", v)
	}
	if got := f.retryIn(t); got != nasnetLateRefresh {
		t.Errorf("next try in %v, want %v", got, nasnetLateRefresh)
	}
}

// Two machines on one account would fight over one tunnel address.
func TestNasNet_AnotherMachineGetsItsOwnAccount(t *testing.T) {
	ctx := context.Background()
	f := newNasNetFixture(t)
	if _, err := f.uc.ClaimNasNetVPNNow(ctx); err != nil {
		t.Fatal(err)
	}
	f.uc.checkNasNetMachine(ctx)
	if f.uc.nasnetDue(ctx) {
		t.Fatal("the same machine asks again on every start")
	}
	f.uc.NasNetDeviceID = func() (string, error) { return "6e6e7001-7631-6d6b-abcd-ba9876543210", nil }
	f.uc.checkNasNetMachine(ctx)
	if !f.uc.nasnetDue(ctx) {
		t.Error("a restored backup keeps the other machine's account")
	}
	if strings.Contains(f.st.st.DeviceHash, testDeviceID) {
		t.Error("the device ID itself is stored")
	}
}

func TestNasNet_PublishesChangesNotRetries(t *testing.T) {
	ctx := context.Background()
	f := newNasNetFixture(t)
	bus := events.NewEventBus()
	t.Cleanup(bus.Close)
	seen := 0
	bus.OnPublish = func(string) { seen++ }
	f.uc.EventBus = bus

	f.api.err = errors.New("timeout")
	_, _ = f.uc.ClaimNasNetVPNNow(ctx)
	if seen != 2 {
		t.Fatalf("%d events, want getting and failed", seen)
	}
	_, _ = f.uc.tryNasNet(ctx, false)
	if seen != 2 {
		t.Errorf("a retry published %d more", seen-2)
	}
	f.api.err = nil
	_, _ = f.uc.tryNasNet(ctx, false)
	if seen != 3 {
		t.Errorf("%d events, want ready too", seen)
	}
}

func TestUpdateNasNetProfile_OnlyTheName(t *testing.T) {
	ctx := context.Background()
	f := newNasNetFixture(t)
	v, err := f.uc.ClaimNasNetVPNNow(ctx)
	if err != nil {
		t.Fatal(err)
	}
	cfg := v.Config
	cfg.Peer.Endpoint = "192.0.2.99:51820"
	if _, err := f.uc.UpdateVPNProfile(ctx, v.ID, CreateVPNProfileRequest{Name: "x", Config: &cfg}); !errors.Is(err, ErrValidationFailed) {
		t.Errorf("err = %v, want a refusal", err)
	}
	if got := f.config(t, v.ID).Peer.Endpoint; got != "vpn1.example.com:51820" {
		t.Errorf("endpoint = %q", got)
	}
}

// Endpoints make a profile NasNet's to move, so a form can't bring them.
func TestCreateVPNProfile_DropsServersFromAForm(t *testing.T) {
	f := newNasNetFixture(t)
	v, err := f.uc.CreateVPNProfile(context.Background(), CreateVPNProfileRequest{Name: "own",
		Config: &domain.WireGuardConfig{PrivateKey: tPriv, Address: "10.66.0.2/32", Endpoints: []string{"a.example.com:1"},
			Peer: domain.WGPeerConfig{PublicKey: tPub, AllowedIPs: []string{"0.0.0.0/0"}, Endpoint: "192.0.2.9:51820"}}})
	if err != nil {
		t.Fatal(err)
	}
	if v.Source != domain.VPNSourceOwn || len(v.Servers) != 0 || len(v.Config.Endpoints) != 0 {
		t.Errorf("profile = %+v", v)
	}
}

func TestEnableNasNetProfile_PassesOverAServerThatDoesNotResolve(t *testing.T) {
	ctx := context.Background()
	f := newNasNetFixture(t)
	f.uc.Paths = testPaths(t)
	f.uc.applier = testApplier(t, f.uc.Paths)
	f.uc.DoH = hostDoH{"vpn3.example.com": "192.0.2.3"}
	v, err := f.uc.ClaimNasNetVPNNow(ctx)
	if err != nil {
		t.Fatal(err)
	}
	// The apply itself is proved elsewhere; this fixture's rows can't render.
	f.uc.IfRepo = &stubIfRepo{}
	verdicts, view, err := f.uc.EnableVPNProfile(ctx, v.ID)
	if err != nil || domain.Rejected(verdicts) || view == nil {
		t.Fatalf("err=%v verdicts=%+v view=%v", err, verdicts, view)
	}
	if got := f.wg.State("nasnet-wg0").Endpoint.String(); got != "192.0.2.3:51820" {
		t.Errorf("endpoint = %s, want the one server that resolves", got)
	}
	if cfg := f.config(t, v.ID); cfg.Peer.Endpoint != "vpn3.example.com:51820" || len(cfg.Endpoints) != 3 {
		t.Errorf("stored %q of %v", cfg.Peer.Endpoint, cfg.Endpoints)
	}
}
