package usecase

import (
	"context"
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
