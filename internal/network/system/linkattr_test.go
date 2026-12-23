package system

import (
	"context"
	"strings"
	"testing"

	"github.com/nasnet-community/nasnet-panel-linux/internal/network/domain"
)

func TestRenderUplink_PacketSizeAndMAC(t *testing.T) {
	in := domain.NetworkInterface{IfName: "enp1s0", PermMAC: "aa:bb:cc:dd:ee:01",
		Slot: domain.SlotDomestic, Method: domain.MethodDHCP4}
	if got := RenderUplink(in, 201).Content; strings.Contains(got, "[Link]") {
		t.Errorf("an automatic line got a [Link] section:\n%s", got)
	}
	in.LinkMTU, in.LinkMAC = 1492, "02:11:22:33:44:55"
	got := RenderUplink(in, 201).Content
	for _, want := range []string{"[Link]\n", "MTUBytes=1492\n", "MACAddress=02:11:22:33:44:55\n",
		// Still matched by the card's own address, or the file stops applying
		"PermanentMACAddress=aa:bb:cc:dd:ee:01\n"} {
		if !strings.Contains(got, want) {
			t.Errorf("missing %q in:\n%s", want, got)
		}
	}
}

// networkd never puts a card's old values back, so the rollback has to.
func TestSnapshot_RestoresPacketSizeAndMAC(t *testing.T) {
	ctx := context.Background()
	before := LinkAttr{MTU: 1500, MAC: "aa:bb:cc:dd:ee:01"}
	f := &FakeLinkTuner{Links: map[string]LinkAttr{"enp1s0": before}}
	s := &Snapshotter{Backend: NewFakeBackend(), Paths: tmpPaths(t), Links: f,
		Restart: func(context.Context) error { return nil }}

	snap, err := s.Capture(ctx, nil)
	if err != nil {
		t.Fatal(err)
	}
	path := t.TempDir() + "/snap.json"
	if err := s.Save(snap, path); err != nil {
		t.Fatal(err)
	}
	if err := f.SetLinkAttr(ctx, "enp1s0", LinkAttr{MTU: 1400, MAC: "02:00:00:00:00:07"}); err != nil {
		t.Fatal(err)
	}
	loaded, err := LoadSnapshot(path)
	if err != nil {
		t.Fatal(err)
	}
	if err := s.Restore(ctx, loaded); err != nil {
		t.Fatal(err)
	}
	if got := f.Links["enp1s0"]; got != before {
		t.Errorf("card = %+v, want %+v", got, before)
	}
}
