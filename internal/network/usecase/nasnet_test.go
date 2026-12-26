package usecase

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"net/netip"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/nasnet-community/nasnet-panel-linux/internal/network/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/network/system"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/events"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/logger"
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

// madeKey is another key for every word, and the same one each time.
func madeKey(word string) string {
	sum := sha256.Sum256([]byte(word))
	return base64.StdEncoding.EncodeToString(sum[:])
}

// testLogin is what the API gives for server n. Nothing in it fits another one.
func testLogin(n int, address string) nasnetapi.WireGuard {
	w := nasnetapi.WireGuard{Slot: []string{"primary", "backup1", "backup2"}[n-1],
		PrivateKey: madeKey("private " + address), PresharedKey: madeKey("shared " + address), PublicKey: madeKey(fmt.Sprint("server ", n)),
		Port: 51820, MTU: 1390 - 10*n, Keepalive: 26 - n}
	w.Config = fmt.Sprintf("[Interface]\nPrivateKey = %s\nAddress = %s\nDNS = 1.1.1.1\n\n"+
		"[Peer]\nPublicKey = %s\nAllowedIPs = 0.0.0.0/0, ::/0\nEndpoint = VPN%d.example.com:51820\n", w.PrivateKey, address, w.PublicKey, n)
	return w
}

// testAccount has three servers. address is the first one's, the others get the
// same in the networks next to it.
func testAccount(address string) *nasnetapi.Account {
	return &nasnetapi.Account{
		Primary: "vpn1.example.com", Fallback1: "vpn2.example.com", Fallback2: "vpn3.example.com",
		WireGuard: []nasnetapi.WireGuard{testLogin(1, address), testLogin(2, strings.Replace(address, ".0.", ".1.", 1)),
			testLogin(3, strings.Replace(address, ".0.", ".2.", 1))},
	}
}

// oneLoginAccount is the reply from before: the first server's login for all.
func oneLoginAccount(address string) *nasnetapi.Account {
	acc := testAccount(address)
	for i, s := range acc.Servers() {
		acc.WireGuard[i] = testLogin(1, address)
		acc.WireGuard[i].Server = s
	}
	return acc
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

// onServer checks that the live tunnel and the stored row are both on server n,
// with the whole of login w.
func (f *nasnetFixture) onServer(t *testing.T, id uint, n int, w nasnetapi.WireGuard) {
	t.Helper()
	file, err := domain.ParseWireGuardConf(w.Config)
	if err != nil {
		t.Fatal(err)
	}
	addr := fmt.Sprintf("192.0.2.%d", n)
	want := fmt.Sprintln(addr+":51820", file.Address, w.PrivateKey, w.PublicKey, w.PresharedKey, w.MTU, w.Keepalive)

	st := f.wg.State("nasnet-wg0")
	a := st.Applied
	if got := fmt.Sprintln(a.Endpoint, a.Address, a.PrivateKey, a.PeerPublicKey, a.PresharedKey, a.MTU, int(a.Keepalive.Seconds())); got != want || st.Endpoint != a.Endpoint {
		t.Errorf("the tunnel has %swant       %s", got, want)
	}
	if want := netmark.PinMark(2); a.FirewallMark != want {
		t.Errorf("mark %#x, want its line's %#x", a.FirewallMark, want)
	}
	c := f.config(t, id)
	if got := fmt.Sprintln(c.PinnedEndpointIP+":51820", c.Address, c.PrivateKey, c.Peer.PublicKey, c.Peer.PresharedKey, c.MTU, c.Peer.PersistentKeepalive); got != want ||
		c.Peer.Endpoint != fmt.Sprintf("vpn%d.example.com:51820", n) {
		t.Errorf("stored %s %swant   %s", c.Peer.Endpoint, got, want)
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
	if _, _, _, err := f.uc.UpdateVPNProfile(ctx, 2, CreateVPNProfileRequest{Name: "Free one"}); err != nil {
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
	if v.Name != "Free one" || v.Config.Address != "10.9.1.88/32" {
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
		if _, err := f.uc.DeleteVPNProfile(ctx, v.ID); err != nil {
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
	if _, _, _, err := f.uc.UpdateVPNProfile(ctx, v.ID, CreateVPNProfileRequest{Name: "x", Config: &cfg}); !errors.Is(err, ErrValidationFailed) {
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
			Logins: []domain.WGLogin{{Endpoint: "192.0.2.9:51820"}},
			Peer:   domain.WGPeerConfig{PublicKey: tPub, AllowedIPs: []string{"0.0.0.0/0"}, Endpoint: "192.0.2.9:51820"}}})
	if err != nil {
		t.Fatal(err)
	}
	if v.Source != domain.VPNSourceOwn || len(v.Servers) != 0 || len(v.Config.Endpoints) != 0 || len(f.config(t, v.ID).Logins) != 0 {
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
	verdicts, view, err := f.uc.EnableVPNProfile(ctx, v.ID, "")
	if err != nil || domain.Rejected(verdicts) || view == nil {
		t.Fatalf("err=%v verdicts=%+v view=%v", err, verdicts, view)
	}
	if got := f.wg.State("nasnet-wg0").Endpoint.String(); got != "192.0.2.3:51820" {
		t.Errorf("endpoint = %s, want the one server that resolves", got)
	}
	if cfg := f.config(t, v.ID); cfg.Peer.Endpoint != "vpn3.example.com:51820" || len(cfg.Endpoints) != 3 {
		t.Errorf("stored %q of %v", cfg.Peer.Endpoint, cfg.Endpoints)
	}
	f.onServer(t, v.ID, 3, f.api.acc.WireGuard[2])
}

func TestNasNetConfig_ALoginPerServer(t *testing.T) {
	acc := testAccount("10.9.0.77/32")
	slices.Reverse(acc.WireGuard) // the account's order counts, not the list's
	cfg, err := nasnetConfig(acc)
	if err != nil {
		t.Fatal(err)
	}
	want := []string{"vpn1.example.com:51820", "vpn2.example.com:51820", "vpn3.example.com:51820"}
	if !slices.Equal(cfg.Endpoints, want) || len(cfg.Logins) != 3 {
		t.Fatalf("servers = %v with %d logins", cfg.Endpoints, len(cfg.Logins))
	}
	seen := map[string]bool{}
	for i, l := range cfg.Logins {
		if l.Endpoint != want[i] || l.PrivateKey != acc.WireGuard[2-i].PrivateKey {
			t.Errorf("login %d is not that of %s", i, want[i])
		}
		for _, v := range []string{l.PrivateKey, l.Address, l.PublicKey, l.PresharedKey} {
			if v == "" || seen[v] {
				t.Errorf("login %d shares %q with another server", i, v)
			}
			seen[v] = true
		}
	}
	if cfg.Login() != cfg.Logins[0] {
		t.Error("it doesn't start on the first server's login")
	}
}

func TestNasNetConfig_OneLoginForAllServers(t *testing.T) {
	cfg, err := nasnetConfig(oneLoginAccount("10.9.0.77/32"))
	if err != nil {
		t.Fatal(err)
	}
	if len(cfg.Endpoints) != 3 || len(cfg.Logins) != 3 {
		t.Fatalf("servers = %v with %d logins", cfg.Endpoints, len(cfg.Logins))
	}
	key := cfg.PrivateKey
	for i, e := range cfg.Endpoints {
		if cfg.UseServer(e, ""); cfg.PrivateKey != key || cfg.Address != "10.9.0.77/32" || cfg.Peer.Endpoint != testServer(i) {
			t.Errorf("server %d: %s with %s", i, cfg.Peer.Endpoint, cfg.Address)
		}
	}
}

func testServer(i int) string { return fmt.Sprintf("vpn%d.example.com:51820", i+1) }

// logged is everything written to the log while f runs.
func logged(f func()) string {
	var out bytes.Buffer
	log := logger.GetLogger()
	was := log.Out
	log.SetOutput(&out)
	defer log.SetOutput(was)
	f()
	return out.String()
}

func TestNasNetConfig_PassesOverABrokenServer(t *testing.T) {
	for name, spoil := range map[string]func(*nasnetapi.WireGuard){
		"no config": func(w *nasnetapi.WireGuard) { w.Config = "" },
		"no server": func(w *nasnetapi.WireGuard) { w.Config, _, _ = strings.Cut(w.Config, "Endpoint") },
		"a script": func(w *nasnetapi.WireGuard) {
			w.Config = "[Interface]\nPostUp = echo " + w.PrivateKey + "\n" + w.Config
		},
		"no address":      func(w *nasnetapi.WireGuard) { w.Config = strings.Replace(w.Config, "Address", "Adress", 1) },
		"a cut key":       func(w *nasnetapi.WireGuard) { w.PrivateKey = w.PrivateKey[:40] },
		"half the routes": func(w *nasnetapi.WireGuard) { w.Config = strings.Replace(w.Config, "0.0.0.0/0", "10.0.0.0/8", 1) },
	} {
		t.Run(name, func(t *testing.T) {
			acc := testAccount("10.9.0.77/32")
			keys := []string{}
			for _, w := range acc.WireGuard {
				keys = append(keys, w.PrivateKey[:40], w.PresharedKey[:40])
			}
			clean := func(where, text string) {
				for _, k := range keys {
					if strings.Contains(text, k) {
						t.Errorf("a key is in the %s: %s", where, text)
					}
				}
			}
			spoil(&acc.WireGuard[0])
			var cfg *domain.WireGuardConfig
			var err error
			log := logged(func() { cfg, err = nasnetConfig(acc) })
			if err != nil {
				t.Fatal(err)
			}
			if !slices.Equal(cfg.Endpoints, []string{testServer(1), testServer(2)}) || cfg.PrivateKey != acc.WireGuard[1].PrivateKey {
				t.Errorf("servers = %v", cfg.Endpoints)
			}
			if strings.Count(log, "passed over") != 1 || !strings.Contains(log, "primary") {
				t.Errorf("log = %q", log)
			}
			clean("log", log)

			spoil(&acc.WireGuard[1])
			spoil(&acc.WireGuard[2])
			log = logged(func() { cfg, err = nasnetConfig(acc) })
			if err == nil || cfg != nil {
				t.Fatal("an account with no usable server was taken")
			}
			clean("log", log)
			clean("error", err.Error())
			clean("reason", nasnetReason(err))
		})
	}
}

// Every way out of the panel that shows a VPN, looked through for its keys.
func TestNasNet_NoKeyLeavesTheRouter(t *testing.T) {
	ctx := context.Background()
	f := newOverviewFixture(t, flowOpts{vpnActive: true, wgFresh: true})
	acc := testAccount("10.9.0.77/32")
	f.NasNetRepo, f.NasNetAPI = &fakeNasNetRepo{}, &fakeNasNetAPI{acc: acc}
	f.NasNetDeviceID = func() (string, error) { return testDeviceID, nil }
	f.DoH = hostDoH{"vpn1.example.com": "192.0.2.1", "vpn2.example.com": "192.0.2.2", "vpn3.example.com": "192.0.2.3"}
	bus := events.NewEventBus()
	t.Cleanup(bus.Close)
	seen := bus.Subscribe("test")
	f.EventBus = bus

	look := map[string]string{}
	add := func(name string, v any, err error) {
		t.Helper()
		text, jsonErr := json.Marshal(v)
		if err != nil || jsonErr != nil {
			t.Fatalf("%s: %v %v", name, err, jsonErr)
		}
		look[name] = string(text)
	}
	look["log"] = logged(func() {
		repo := f.VPNRepo.(*fakeVPNRepo)
		repo.rows, repo.nextID = nil, 0
		claimed, err := f.ClaimNasNetVPNNow(ctx)
		add("claim", claimed, err)
		renamed, _, _, err := f.UpdateVPNProfile(ctx, claimed.ID, CreateVPNProfileRequest{Name: "Free one"})
		add("rename", renamed, err)
		repo.rows[0].Enabled, repo.rows[0].WGSlot = true, slotOf(0)
		if err := f.applyVPNDevices(ctx); err != nil {
			t.Fatal(err)
		}
		f.run(3)
		f.WG.(*system.FakeWGDevice).EnsureErr = errors.New("no such device")
		f.serverTries[claimed.ID] = serverTry{}
		f.handshake(time.Now().Add(-time.Hour))
		f.run(2) // a move that fails, for the log

		list, err := f.ListVPNProfiles(ctx)
		add("list", list, err)
		state, err := f.NasNetVPN(ctx)
		add("state", state, err)
		status, err := f.VPNStatus(ctx)
		add("status", status, err)
		flow, err := f.FlowGraph(ctx)
		add("flow page", flow, err)
		overview, err := f.Overview(ctx)
		add("overview", overview, err)
	})
	for len(seen) > 0 {
		text, _ := json.Marshal(<-seen)
		look["events"] += string(text)
	}
	for where, text := range look {
		if text == "" {
			t.Errorf("nothing to look through in the %s", where)
		}
		for i, w := range acc.WireGuard {
			if strings.Contains(text, w.PrivateKey) || strings.Contains(text, w.PresharedKey) {
				t.Errorf("a key of server %d is in the %s: %s", i+1, where, text)
			}
		}
		if strings.Contains(text, "logins") {
			t.Errorf("the logins are in the %s", where)
		}
	}
	if !strings.Contains(look["flow page"], "10.9.") || !strings.Contains(look["log"], "could not move") ||
		!strings.Contains(look["list"], "vpn3.example.com") || look["events"] == "" {
		t.Errorf("the test looked at nothing: %+v", look)
	}
}
