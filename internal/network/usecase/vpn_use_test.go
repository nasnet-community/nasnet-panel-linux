package usecase

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"testing"
	"time"

	"github.com/nasnet-community/nasnet-panel-linux/internal/network/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/network/system"
)

func (b *setupBox) endpointOf(ifName string) string {
	st := b.wg.State(ifName)
	if st == nil || st.Applied == nil {
		return ""
	}
	return st.Applied.Endpoint.String()
}

// One provider gives every config the same address, so they can't be on together.
func TestUseVPNProfile_SwapsTwoWithTheSameAddress(t *testing.T) {
	b := newSetupBox(t)
	ctx := context.Background()
	b.chooseVPN(b.ownVPN("Old", "192.0.2.7:51820"))
	next := b.ownVPN("New", "own.example.net:51820")

	vs, view, err := b.uc.EnableVPNProfile(ctx, next, "")
	if err != nil || view != nil || !hasVerdict(vs, "V36") {
		t.Fatalf("both on at once: %+v %v", vs, err)
	}
	vs, view, err = b.uc.UseVPNProfile(ctx, next)
	if err != nil || view == nil || domain.Rejected(vs) {
		t.Fatalf("%+v %v", vs, err)
	}
	if on := b.enabledVPNs(); !slices.Equal(on, []string{"New"}) || b.endpointOf("nasnet-wg0") != "192.0.2.9:51820" {
		t.Errorf("on = %v, the tunnel goes to %s", on, b.endpointOf("nasnet-wg0"))
	}
	if m, _ := system.ReadMarker(b.deps.Paths); m == nil || m.PlanID != view.PlanID || !m.VPNChosen {
		t.Errorf("marker %+v", m)
	}

	if did, err := b.timer(time.Now().Add(2 * system.ConfirmWindow)); !did || err != nil {
		t.Fatalf("undo: %v %v", did, err)
	}
	if on := b.enabledVPNs(); !slices.Equal(on, []string{"Old"}) || b.endpointOf("nasnet-wg0") != "192.0.2.7:51820" {
		t.Errorf("after the undo: on = %v, the tunnel goes to %s", on, b.endpointOf("nasnet-wg0"))
	}
}

func TestUseVPNProfile_TurnsTheOthersOff(t *testing.T) {
	b := newSetupBox(t)
	ctx := context.Background()
	ids := map[string]uint{}
	for i, name := range []string{"A", "B", "C"} {
		p, err := b.uc.CreateVPNProfile(ctx, CreateVPNProfileRequest{Name: name, Config: &domain.WireGuardConfig{
			PrivateKey: tPriv, Address: fmt.Sprintf("10.8.%d.2/32", i),
			Peer: domain.WGPeerConfig{PublicKey: tPub, AllowedIPs: []string{"0.0.0.0/0"}, Endpoint: fmt.Sprintf("192.0.2.%d:51820", 20+i)}}})
		if err != nil {
			t.Fatal(err)
		}
		ids[name] = p.ID
		b.chooseVPN(p.ID)
	}
	_, view, err := b.uc.UseVPNProfile(ctx, ids["B"]) // on already, but not alone
	if err != nil || view == nil {
		t.Fatal(err)
	}
	if on := b.enabledVPNs(); !slices.Equal(on, []string{"B"}) || b.endpointOf("nasnet-wg0") != "" || b.endpointOf("nasnet-wg2") != "" {
		t.Errorf("on = %v, tunnels %q and %q", on, b.endpointOf("nasnet-wg0"), b.endpointOf("nasnet-wg2"))
	}
	if err := b.uc.Rollback(ctx); err != nil {
		t.Fatal(err)
	}
	if on := b.enabledVPNs(); !slices.Equal(on, []string{"A", "B", "C"}) {
		t.Errorf("after the undo: %v", on)
	}
}

func TestUseVPNProfile_AlreadyAlone(t *testing.T) {
	b := newSetupBox(t)
	id := b.ownVPN("Mine", "192.0.2.7:51820")
	b.chooseVPN(id)
	vs, view, err := b.uc.UseVPNProfile(context.Background(), id)
	if err != nil || view != nil || vs == nil || len(vs) != 0 {
		t.Errorf("%+v %+v %v", vs, view, err)
	}
	if m, _ := system.ReadMarker(b.deps.Paths); m != nil {
		t.Errorf("something waits to be kept: %+v", m)
	}
}

// What goes off can't be in the way: not its port, not its slot.
func TestUseVPNProfile_NeedsNoFreeSlotOrPort(t *testing.T) {
	f := newVPNFixture(t)
	f.uc.Paths = testPaths(t)
	f.uc.applier = testApplier(t, f.uc.Paths)
	port := wgConfigJSON(t, func(c *domain.WireGuardConfig) { c.ListenPort = 51821 })
	for i := range domain.MaxEnabledProfiles {
		f.repo.rows = append(f.repo.rows, domain.VPNProfile{ID: uint(i + 1), Name: fmt.Sprint(i), Enabled: true,
			Weight: 1, WGSlot: slotOf(i), Config: port})
	}
	f.repo.rows = append(f.repo.rows, domain.VPNProfile{ID: 20, Name: "new", Weight: 1, Config: port})
	vs, view, err := f.uc.UseVPNProfile(context.Background(), 20)
	if err != nil || view == nil {
		t.Fatalf("%+v %v", vs, err)
	}
	if on, _ := f.repo.Enabled(context.Background()); len(on) != 1 || on[0].ID != 20 {
		t.Errorf("on = %+v", on)
	}
}

// A VPN that can't work must not cost the one that does.
func TestUseVPNProfile_ARefusalTurnsNothingOff(t *testing.T) {
	b := newSetupBox(t)
	ctx := context.Background()
	b.chooseVPN(b.ownVPN("Old", "192.0.2.7:51820"))
	lost := b.ownVPN("Lost", "gone.example.net:51820")
	if vs, view, err := b.uc.UseVPNProfile(ctx, lost); err != nil || view != nil || !hasVerdict(vs, "V34") {
		t.Errorf("no such server: %+v %v", vs, err)
	}
	next := b.ownVPN("New", "own.example.net:51820")
	b.wg.EnsureErr = errors.New("no room")
	if _, view, err := b.uc.UseVPNProfile(ctx, next); err == nil || view != nil {
		t.Error("a tunnel that didn't come up passed")
	}
	b.wg.EnsureErr = nil
	if on := b.enabledVPNs(); !slices.Equal(on, []string{"Old"}) {
		t.Errorf("on = %v", on)
	}
}
