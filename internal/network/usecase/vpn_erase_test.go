package usecase

import (
	"bytes"
	"context"
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"testing"
	"time"

	homevpn "github.com/nasnet-community/nasnet-panel-linux/internal/homevpn/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/network/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/network/system"
)

// filesWith lists every file of the box that has the text: the database, the
// state folder and all of /etc.
func (b *setupBox) filesWith(text string) []string {
	b.t.Helper()
	var out []string
	for _, root := range []string{b.dir, filepath.Join(b.deps.Paths.StateDir, "../../..")} {
		err := filepath.WalkDir(root, func(path string, d fs.DirEntry, err error) error {
			if err != nil || d.IsDir() {
				return err
			}
			body, err := os.ReadFile(path)
			if bytes.Contains(body, []byte(text)) {
				out = append(out, filepath.Base(path))
			}
			return err
		})
		if err != nil {
			b.t.Fatal(err)
		}
	}
	return out
}

func (b *setupBox) gone(when string, keys ...string) {
	b.t.Helper()
	for _, key := range keys {
		if got := b.filesWith(key); got != nil {
			b.t.Errorf("%s: a key is still in %v", when, got)
		}
	}
}

// vpnWithKeys is a VPN with keys of its own.
func (b *setupBox) vpnWithKeys(name, address string) (id uint, private, preshared string) {
	b.t.Helper()
	private, _, err := domain.GenerateWGKeypair()
	if err != nil {
		b.t.Fatal(err)
	}
	if preshared, _, err = domain.GenerateWGKeypair(); err != nil {
		b.t.Fatal(err)
	}
	p, err := b.uc.CreateVPNProfile(context.Background(), CreateVPNProfileRequest{Name: name, Config: &domain.WireGuardConfig{
		PrivateKey: private, Address: address, Peer: domain.WGPeerConfig{PublicKey: tPub, PresharedKey: preshared,
			AllowedIPs: []string{"0.0.0.0/0"}, Endpoint: "192.0.2.50:51820"}}})
	if err != nil {
		b.t.Fatal(err)
	}
	return p.ID, private, preshared
}

func TestDeleteVPNProfile_KeptMeansTheKeysAreGone(t *testing.T) {
	b, _ := homeOf(t, "A")
	ctx := context.Background()
	id, private, preshared := b.vpnWithKeys("Mine", "10.8.9.2/32")
	b.chooseVPN(id)
	view, err := b.uc.DeleteVPNProfile(ctx, id)
	if err != nil {
		t.Fatal(err)
	}
	// The loop passes by while it can still be undone.
	b.uc.eraseDeletedVPNs(ctx)
	if len(b.filesWith(private)) == 0 {
		t.Fatal("nothing left to undo it with")
	}
	if err := b.uc.Confirm(ctx, view.PlanID); err != nil {
		t.Fatal(err)
	}
	b.gone("kept", private, preshared)
	if got := b.roles(); got != "A=primary" {
		t.Errorf("roles %s", got)
	}
}

func TestDeleteVPNProfile_OffIsErasedAtOnce(t *testing.T) {
	b := newSetupBox(t)
	id, private, preshared := b.vpnWithKeys("Mine", "10.8.9.2/32")
	if view, err := b.uc.DeleteVPNProfile(context.Background(), id); err != nil || view != nil {
		t.Fatalf("%+v %v", view, err)
	}
	b.gone("deleted", private, preshared)
}

// Turned off, but nobody has kept that yet: an undo would bring back half of a deleted
// VPN, so deleting waits.
func TestDeleteVPNProfile_OffWhileThatCanBeUndone(t *testing.T) {
	for _, undo := range []bool{true, false} {
		b, _ := homeOf(t, "A")
		ctx := context.Background()
		id, private, preshared := b.vpnWithKeys("Mine", "10.8.9.2/32")
		b.chooseVPN(id)
		_, view, err := b.uc.DisableVPNProfile(ctx, id)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := b.uc.DeleteVPNProfile(ctx, id); !errors.Is(err, homevpn.ErrNetworkBusy) {
			t.Fatalf("deleted while the undo can bring it back: %v", err)
		}
		if !undo {
			if err := b.uc.Confirm(ctx, view.PlanID); err != nil {
				t.Fatal(err)
			}
			if _, err := b.uc.DeleteVPNProfile(ctx, id); err != nil {
				t.Fatal(err)
			}
			b.gone("kept", private, preshared)
			continue
		}
		if err := b.uc.Rollback(ctx); err != nil {
			t.Fatal(err)
		}
		if got := b.roles(); got != "A=primary Mine=backup1" || b.wg.State("nasnet-wg1") == nil {
			t.Errorf("after the undo: %s", got)
		}
	}
}

// The power goes in the undo window. The panel comes back, nobody keeps the
// change, and the timer brings the VPN back with its keys.
func TestDeleteVPNProfile_PowerCutBeforeItIsKept(t *testing.T) {
	b, _ := homeOf(t, "A")
	ctx := context.Background()
	id, private, preshared := b.vpnWithKeys("Mine", "10.8.9.2/32")
	b.chooseVPN(id)
	if _, err := b.uc.DeleteVPNProfile(ctx, id); err != nil {
		t.Fatal(err)
	}
	b.restart(&kernelNft{}, true)
	b.uc.eraseDeletedVPNs(ctx)
	if did, err := b.timer(time.Now().Add(time.Hour)); !did || err != nil {
		t.Fatalf("undo: %v %v", did, err)
	}
	b.uc.eraseDeletedVPNs(ctx)
	p, err := b.deps.VPNRepo.Get(ctx, id)
	if err != nil {
		t.Fatal(err)
	}
	cfg, err := decodeWGConfig(p)
	if err != nil || !p.Enabled || cfg.PrivateKey != private || cfg.Peer.PresharedKey != preshared {
		t.Errorf("on %v, %v: not the VPN it was", p.Enabled, err)
	}
	if got := b.filesWith(private); slices.ContainsFunc(got, func(name string) bool { return name[0] == 's' }) {
		t.Errorf("the snapshot outlived the undo: %v", got)
	}
}

// The power goes right after it was kept: the next start finishes the job.
func TestDeleteVPNProfile_PowerCutBeforeTheKeysAreErased(t *testing.T) {
	b, _ := homeOf(t, "A")
	ctx := context.Background()
	id, private, preshared := b.vpnWithKeys("Mine", "10.8.9.2/32")
	b.chooseVPN(id)
	view, err := b.uc.DeleteVPNProfile(ctx, id)
	if err != nil {
		t.Fatal(err)
	}
	a := &system.Applier{Repo: b.deps.ApplyRepo, Paths: b.deps.Paths}
	if err := a.Confirm(ctx, view.PlanID); err != nil {
		t.Fatal(err)
	}
	b.restart(&kernelNft{}, true)
	b.uc.eraseDeletedVPNs(ctx)
	b.gone("after the restart", private, preshared)
}

func TestDeleteVPNProfile_NasNetsLoginsGoToo(t *testing.T) {
	b := newSetupBox(t)
	ctx := context.Background()
	v, err := b.uc.ClaimNasNetVPNNow(ctx)
	if err != nil {
		t.Fatal(err)
	}
	b.chooseVPN(v.ID)
	view, err := b.uc.DeleteVPNProfile(ctx, v.ID)
	if err != nil {
		t.Fatal(err)
	}
	if err := b.uc.Confirm(ctx, view.PlanID); err != nil {
		t.Fatal(err)
	}
	var keys []string
	for _, login := range b.api.acc.WireGuard {
		keys = append(keys, login.PrivateKey, login.PresharedKey)
	}
	keys = slices.DeleteFunc(keys, func(k string) bool { return k == "" })
	if len(keys) < 3 {
		t.Fatalf("%d keys to look for", len(keys))
	}
	b.gone("kept", keys...)

	again, err := b.uc.ClaimNasNetVPNNow(ctx)
	if err != nil || again.ID == v.ID {
		t.Fatalf("again: %+v %v", again, err)
	}
	b.chooseVPN(again.ID)
	if b.endpointOf("nasnet-wg0") != "192.0.2.1:51820" {
		t.Errorf("to %s", b.endpointOf("nasnet-wg0"))
	}
}

// An answer in under a millisecond is an answer.
func TestTickSample_AFastAnswerHasAPing(t *testing.T) {
	s := tickSample(time.Now(), []ProbeResult{{OK: true, RTT: 400 * time.Microsecond}, {OK: true, RTT: 300 * time.Microsecond}})
	if s.RTTms != 1 {
		t.Errorf("%d ms, want 1", s.RTTms)
	}
}
