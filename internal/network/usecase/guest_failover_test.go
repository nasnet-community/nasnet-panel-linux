package usecase

import (
	"context"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/nasnet-community/nasnet-panel-linux/internal/network/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/network/system"
)

// guestsFollowTheVPN: the guests' traffic gets the home's marks and may leave by the
// same interfaces, so whatever carries the home carries them.
func (b *setupBox) guestsFollowTheVPN(when string) {
	b.t.Helper()
	rs := b.deps.Nft.Snapshot()
	if rs.Guest == nil || rs.FilterForward == nil || rs.LANClassify == nil {
		b.t.Fatalf("%s: rules missing: %+v", when, rs)
	}
	for _, tn := range b.uc.vpnPoolNow(context.Background()).Tunnels {
		if !slices.Contains(rs.FilterForward.UplinkNames, tn.IfName) {
			b.t.Errorf("%s: guests can't leave through %s", when, tn.IfName)
		}
	}
	both := `iifname { "` + system.LANBridgeName + `", "` + domain.GuestBridgeName + `" }`
	text := rs.Render()
	if !strings.Contains(text, both+" meta mark and ") || !strings.Contains(text, both+" oifname {") {
		b.t.Errorf("%s: guests aren't sorted like the home:\n%s", when, text)
	}
}

func TestGuests_FollowTheVPNsThroughChangesAndUndo(t *testing.T) {
	b := wifiHome(t, 4)
	ctx := context.Background()
	if rule := b.save(visitors(domain.WifiSplit)); rule != "" {
		t.Fatal(rule)
	}
	b.keepWifi()
	first := b.carries()
	b.guestsFollowTheVPN("one VPN")

	mine, private, _ := b.vpnWithKeys("Mine", "10.8.9.2/32")
	b.chooseVPN(mine)
	b.guestsFollowTheVPN("a backup joined")
	if err := b.uc.SetVPNRole(ctx, mine, domain.VPNPrimary); err != nil {
		t.Fatal(err)
	}
	if now := b.carries(); now == first || now == "" {
		t.Errorf("%s still carries", now)
	}
	b.guestsFollowTheVPN("the other one carries")

	// Undoing a VPN change leaves the guests alone
	if _, err := b.uc.DeleteVPNProfile(ctx, mine); err != nil {
		t.Fatal(err)
	}
	b.guestsFollowTheVPN("one deleted")
	if did, err := b.timer(time.Now().Add(95 * time.Second)); err != nil || !did {
		t.Fatalf("timer: %v %v", did, err)
	}
	b.uc = b.start()
	if err := b.uc.Reconcile(ctx); err != nil {
		t.Fatal(err)
	}
	if !b.guestsUp() || !strings.Contains(b.wifiConf("nasnet-ap.conf"), domain.GuestBridgeName) || len(b.enabledVPNs()) != 2 {
		t.Errorf("after the undo: guests %v, VPNs %v", b.guestsUp(), b.enabledVPNs())
	}
	b.guestsFollowTheVPN("after the undo")

	// And the other way round: the VPNs stay when a Wi-Fi change is undone
	if _, err := b.uc.DeleteWifiNetwork(ctx, 1); err != nil {
		t.Fatal(err)
	}
	roles := b.roles()
	if err := b.uc.Rollback(ctx); err != nil {
		t.Fatal(err)
	}
	if b.roles() != roles || !b.guestsUp() {
		t.Errorf("roles %s, want %s; guests %v", b.roles(), roles, b.guestsUp())
	}
	b.guestsFollowTheVPN("a Wi-Fi change undone")

	// Kept, so the password of a deleted Wi-Fi goes like the key of a deleted VPN
	if _, err := b.uc.DeleteWifiNetwork(ctx, 1); err != nil {
		t.Fatal(err)
	}
	b.keepWifi()
	if _, err := b.uc.DeleteVPNProfile(ctx, mine); err != nil {
		t.Fatal(err)
	}
	b.keepWifi()
	b.gone("kept", guestPSK, private)
}

// The clearing up after a kept change has the network for a moment, and so has a
// health check. No page may fail for that.
func TestEveryChange_WaitsForTheNetwork(t *testing.T) {
	b := wifiHome(t, 4)
	ctx := context.Background()
	id, _, _ := b.vpnWithKeys("Mine", "10.8.9.2/32")
	lan, err := b.deps.LANRepo.Get(ctx)
	if err != nil {
		t.Fatal(err)
	}
	for what, change := range map[string]func() error{
		"VPN": func() error { _, _, err := b.uc.EnableVPNProfile(ctx, id, ""); return err },
		"LAN": func() error { _, _, err := b.uc.UpdateLAN(ctx, *lan); return err },
		"WAN": func() error {
			row := b.row("home0")
			_, err := b.uc.Apply(ctx, domain.ChangeRequest{InterfaceID: row.ID, Role: row.Role, Slot: row.Slot, Confirmed: true})
			return err
		},
	} {
		unlock, err := system.TryNetworkLock(b.deps.Paths)
		if err != nil {
			t.Fatal(err)
		}
		time.AfterFunc(300*time.Millisecond, unlock)
		if err := change(); err != nil {
			t.Errorf("%s: %v", what, err)
			continue
		}
		b.keepWifi()
	}
}
