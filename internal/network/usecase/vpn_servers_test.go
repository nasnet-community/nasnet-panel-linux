package usecase

import (
	"context"
	"encoding/json"
	"errors"
	"reflect"
	"slices"
	"testing"
	"time"

	"github.com/nasnet-community/nasnet-panel-linux/internal/network/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/network/system"
)

// silentFixture is a NasNet tunnel that is on and never shook hands.
func silentFixture(t *testing.T) (*nasnetFixture, uint) {
	t.Helper()
	f := newNasNetFixture(t)
	v, err := f.uc.ClaimNasNetVPNNow(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	f.enable(t)
	f.uc.checkVPNHealth(context.Background()) // starts the first server's clock
	return f, v.ID
}

func (f *nasnetFixture) silentFor(id uint, d time.Duration) {
	s := f.uc.serverTries[id]
	s.since = time.Now().Add(-d)
	f.uc.serverTries[id] = s
	f.uc.checkVPNHealth(context.Background())
}

func (f *nasnetFixture) live() string { return f.wg.State("nasnet-wg0").Endpoint.String() }

func TestNasNetServers_ASilentOneHandsOverInOrder(t *testing.T) {
	f, id := silentFixture(t)
	if got := f.live(); got != "192.0.2.1:51820" {
		t.Fatalf("started on %s", got)
	}
	f.silentFor(id, serverPatience/2)
	if got := f.live(); got != "192.0.2.1:51820" {
		t.Fatalf("gave up on the first server early, for %s", got)
	}
	for _, want := range []string{"192.0.2.2:51820", "192.0.2.3:51820", "192.0.2.1:51820"} {
		f.silentFor(id, serverPatience+time.Second)
		if got := f.live(); got != want {
			t.Errorf("on %s, want %s", got, want)
		}
	}
	// Everyone had a turn: slow down, and remember where a reboot should start.
	f.silentFor(id, serverPatience+time.Second)
	if got := f.live(); got != "192.0.2.1:51820" {
		t.Errorf("still going round at full speed: %s", got)
	}
	f.silentFor(id, serverPatienceAfterLap+time.Second)
	if cfg := f.config(t, id); f.live() != "192.0.2.2:51820" || cfg.Peer.Endpoint != "vpn2.example.com:51820" ||
		cfg.PinnedEndpointIP != "192.0.2.2" {
		t.Errorf("on %s, stored %q at %s", f.live(), cfg.Peer.Endpoint, cfg.PinnedEndpointIP)
	}
}

// A server drops whoever comes with another one's key, so a move takes the key,
// the peer and the address along, in the row too.
func TestNasNetServers_AMoveTakesTheWholeLogin(t *testing.T) {
	f, id := silentFixture(t)
	f.onServer(t, id, 1, f.api.acc.WireGuard[0])
	walls := f.nft.Snapshot()
	for _, n := range []int{2, 3, 1} {
		was := f.wg.EnsureCalls()
		f.silentFor(id, serverPatience+time.Second)
		f.onServer(t, id, n, f.api.acc.WireGuard[n-1])
		if got := f.wg.EnsureCalls() - was; got != 1 {
			t.Errorf("the tunnel was written %d times", got)
		}
	}
	if !reflect.DeepEqual(walls, f.nft.Snapshot()) {
		t.Error("the moves changed the firewall, and the kill switch is in there")
	}
}

func TestNasNetServers_AMoveThatFailsIsNotStored(t *testing.T) {
	f, id := silentFixture(t)
	f.wg.EnsureErr = errors.New("busy")
	f.silentFor(id, serverPatience+time.Second)
	f.onServer(t, id, 1, f.api.acc.WireGuard[0])
	f.wg.EnsureErr = nil
	f.silentFor(id, serverPatience+time.Second)
	f.onServer(t, id, 2, f.api.acc.WireGuard[1])
}

// With its line gone the tunnel has no mark to be written with.
func TestNasNetServers_NoMoveWithoutALine(t *testing.T) {
	f, id := silentFixture(t)
	f.uc.IfRepo.(*stubIfRepo).rows[1].Present = false
	was := f.wg.EnsureCalls()
	f.silentFor(id, time.Hour)
	if f.wg.EnsureCalls() != was {
		t.Error("the tunnel was written for a line that is gone")
	}
	f.onServer(t, id, 1, f.api.acc.WireGuard[0])
}

// The keys can change while the panel is on a backup server.
func TestNasNetServers_ARefreshStaysWithTheNewLogin(t *testing.T) {
	ctx := context.Background()
	f, id := silentFixture(t)
	f.silentFor(id, serverPatience+time.Second)
	old := f.api.acc.WireGuard[1]
	f.onServer(t, id, 2, old)

	f.api.acc = testAccount("10.9.0.99/32")
	if f.api.acc.WireGuard[1].PrivateKey == old.PrivateKey {
		t.Fatal("the refresh changes nothing, so this proves nothing")
	}
	if _, err := f.uc.tryNasNet(ctx, false); err != nil {
		t.Fatal(err)
	}
	f.uc.checkVPNHealth(ctx)
	f.onServer(t, id, 2, f.api.acc.WireGuard[1])

	// A refresh in the middle of a move: the row has new logins, the mover an old copy.
	f.api.acc = testAccount("10.9.0.55/32")
	stale := f.uc.vpnPoolNow(ctx).Tunnels[0]
	if _, err := f.uc.tryNasNet(ctx, false); err != nil {
		t.Fatal(err)
	}
	f.uc.serverTries[id] = serverTry{since: time.Now().Add(-time.Hour)}
	f.uc.tryNextServer(ctx, stale)
	f.uc.checkVPNHealth(ctx)
	f.onServer(t, id, 3, f.api.acc.WireGuard[2])
}

// A row from before the update has the servers and one login for all of them.
func TestNasNetServers_AnOldRowKeepsWorking(t *testing.T) {
	ctx := context.Background()
	f, id := silentFixture(t)
	first := f.api.acc.WireGuard[0]
	cfg := f.config(t, id)
	cfg.Logins = nil
	blob, err := json.Marshal(cfg)
	if err != nil {
		t.Fatal(err)
	}
	f.repo.rows[0].Config = string(blob)
	if err := f.uc.applyVPNDevices(ctx); err != nil {
		t.Fatal(err)
	}
	f.onServer(t, id, 1, first)
	f.silentFor(id, serverPatience+time.Second)
	f.onServer(t, id, 2, first)

	// The next refresh brings the login this server wants.
	if _, err := f.uc.tryNasNet(ctx, false); err != nil {
		t.Fatal(err)
	}
	f.uc.checkVPNHealth(ctx)
	f.onServer(t, id, 2, f.api.acc.WireGuard[1])
	f.silentFor(id, serverPatience+time.Second)
	f.onServer(t, id, 3, f.api.acc.WireGuard[2])
}

// Undoing a change puts back the row as it was, so server and login fit there too.
func TestNasNetServers_AnUndoBringsServerAndLoginBack(t *testing.T) {
	ctx := context.Background()
	f, id := silentFixture(t)
	before := slices.Clone(f.repo.rows)
	f.silentFor(id, serverPatience+time.Second)
	f.onServer(t, id, 2, f.api.acc.WireGuard[1])
	if err := f.uc.restorePool(ctx, before); err != nil {
		t.Fatal(err)
	}
	f.onServer(t, id, 1, f.api.acc.WireGuard[0])
}

// A row without a looked up address passes over a dead name, login and all.
func TestNasNetServers_PinningPassesOverWithTheLogin(t *testing.T) {
	ctx := context.Background()
	f, id := silentFixture(t)
	f.uc.DoH = hostDoH{"vpn3.example.com": "192.0.2.3"}
	cfg := f.config(t, id)
	cfg.PinnedEndpointIP = ""
	blob, err := json.Marshal(cfg)
	if err != nil {
		t.Fatal(err)
	}
	f.repo.rows[0].Config = string(blob)
	if err := f.uc.applyVPNDevices(ctx); err != nil {
		t.Fatal(err)
	}
	f.onServer(t, id, 3, f.api.acc.WireGuard[2])
}

// It can move to that address any time, so it is taken now.
func TestEnableVPNProfile_ABackupServersAddressIsTakenToo(t *testing.T) {
	f, _ := silentFixture(t)
	f.repo.rows = append(f.repo.rows, domain.VPNProfile{ID: 9, Name: "own", Weight: 1,
		Config: wgConfigJSON(t, func(c *domain.WireGuardConfig) { c.Address = "10.9.2.77/32" })})
	vs, view, err := f.uc.EnableVPNProfile(context.Background(), 9, "")
	if err != nil || view != nil || !hasVerdict(vs, "V36") {
		t.Errorf("verdicts = %+v, %v, %v, want a V36 reject", vs, view, err)
	}
}

func TestNasNetServers_ATunnelThatWentStaleMovesAtOnce(t *testing.T) {
	f, id := silentFixture(t)
	f.wg.State("nasnet-wg0").Stat = &system.WGStatus{LastHandshake: time.Now()}
	f.silentFor(id, time.Hour)
	if got := f.live(); got != "192.0.2.1:51820" {
		t.Fatalf("a server that answers was left for %s", got)
	}
	// Three minutes of silence are over by the time it reads as down.
	f.wg.State("nasnet-wg0").Stat.LastHandshake = time.Now().Add(-system.StaleHandshakeAfter - time.Second)
	f.silentFor(id, system.StaleHandshakeAfter)
	if got := f.live(); got != "192.0.2.2:51820" {
		t.Errorf("still on %s", got)
	}
}

// Over a dead line every server is silent, so moving says nothing about them.
func TestNasNetServers_StayPutWhileTheLineIsDown(t *testing.T) {
	f, id := silentFixture(t)
	f.uc.lastTransport = map[string]string{"nasnet-wg0": "enp2s0"}
	f.uc.lastEffective["enp2s0"] = false
	f.silentFor(id, time.Hour)
	if got := f.live(); got != "192.0.2.1:51820" {
		t.Errorf("moved to %s with the line down", got)
	}
}

func TestNasNetServers_AllSilentAsksForAFreshAccount(t *testing.T) {
	ctx := context.Background()
	f, id := silentFixture(t)
	lap := func() {
		for range 3 {
			f.silentFor(id, serverPatienceAfterLap+time.Second)
		}
	}
	lap()
	if f.uc.nasnetDue(ctx) {
		t.Fatal("asked again minutes after the last answer")
	}
	old := time.Now().Add(-nasnetSilentEvery - time.Second)
	f.st.st.LastTryAt = &old
	lap()
	if !f.uc.nasnetDue(ctx) {
		t.Fatal("a whole silent lap asked nobody")
	}

	// The new account reaches the live tunnel, and no other one.
	f.api.acc = testAccount("10.9.0.99/32")
	if _, err := f.uc.tryNasNet(ctx, true); err != nil {
		t.Fatal(err)
	}
	if got := f.wg.State("nasnet-wg0").Applied.Address.String(); got != "10.9.0.77/32" {
		t.Fatalf("the refresh wrote the device itself, outside the plan lock: %s", got)
	}
	before := f.wg.EnsureCalls()
	f.uc.checkVPNHealth(ctx)
	if got := f.wg.State("nasnet-wg0").Applied.Address.String(); got != "10.9.0.99/32" {
		t.Errorf("the tunnel still has %s", got)
	}
	f.uc.checkVPNHealth(ctx)
	if n := f.wg.EnsureCalls() - before; n != 1 {
		t.Errorf("the tunnel was written %d times, want once", n)
	}
}

func TestNasNetServers_ARefreshLeavesOwnTunnelsAlone(t *testing.T) {
	ctx := context.Background()
	f := newNasNetFixture(t)
	f.repo.nextID = 1
	f.repo.rows = []domain.VPNProfile{{ID: 1, Name: "own", Enabled: true, Weight: 1, WGSlot: slotOf(0),
		Config: wgConfigJSON(t, func(c *domain.WireGuardConfig) { c.Peer.Endpoint = "192.0.2.9:51820" })}}
	if _, err := f.uc.ClaimNasNetVPNNow(ctx); err != nil {
		t.Fatal(err)
	}
	f.enable(t)
	f.wg.State("nasnet-wg0").Applied = &system.WGApplyConfig{}
	f.api.acc = testAccount("10.9.0.99/32")
	if _, err := f.uc.ClaimNasNetVPNNow(ctx); err != nil {
		t.Fatal(err)
	}
	f.uc.checkVPNHealth(ctx)
	if got := f.wg.State("nasnet-wg1").Applied.Address.String(); got != "10.9.0.99/32" {
		t.Errorf("the NasNet tunnel still has %s", got)
	}
	if f.wg.State("nasnet-wg0").Applied.Address.IsValid() {
		t.Error("the person's own tunnel was written again, which makes it reconnect")
	}
}
