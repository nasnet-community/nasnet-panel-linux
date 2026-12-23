package usecase

import (
	"context"
	"testing"

	"github.com/nasnet-community/nasnet-panel-linux/internal/network/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/network/system"
)

const cardMAC = "aa:bb:cc:dd:ee:01"

func lineRow(mtu int, mac string) []domain.NetworkInterface {
	return []domain.NetworkInterface{{ID: 1, Key: cardMAC, IfName: "enp1s0", PermMAC: cardMAC,
		Source: "eth_pci", Present: true, Role: domain.RoleWAN, Slot: domain.SlotDomestic,
		LinkMTU: mtu, LinkMAC: mac}}
}

func linkAttrUsecase(t *testing.T, live system.LinkAttr) (*networkUsecase, *system.FakeLinkTuner) {
	t.Helper()
	f := &system.FakeLinkTuner{Links: map[string]system.LinkAttr{"enp1s0": live}}
	return &networkUsecase{Deps: Deps{Paths: testPaths(t), Links: f}}, f
}

func TestApplyLinkAttrs_SetsAndGoesBackToWhatTheCardHad(t *testing.T) {
	ctx := context.Background()
	// 1450 is what this card came with; automatic means that, not 1500
	u, f := linkAttrUsecase(t, system.LinkAttr{MTU: 1450, MAC: cardMAC})

	if err := u.applyLinkAttrs(ctx, lineRow(1400, "02:00:00:00:00:07")); err != nil {
		t.Fatal(err)
	}
	if got := f.Links["enp1s0"]; got != (system.LinkAttr{MTU: 1400, MAC: "02:00:00:00:00:07"}) {
		t.Fatalf("card = %+v", got)
	}
	sets := f.Sets
	if err := u.applyLinkAttrs(ctx, lineRow(1400, "02:00:00:00:00:07")); err != nil {
		t.Fatal(err)
	}
	if f.Sets != sets {
		t.Error("a settled card was written again")
	}

	if err := u.applyLinkAttrs(ctx, lineRow(0, "")); err != nil {
		t.Fatal(err)
	}
	if got := f.Links["enp1s0"]; got != (system.LinkAttr{MTU: 1450, MAC: cardMAC}) {
		t.Fatalf("back to automatic = %+v", got)
	}
}

// Dropping only the MAC keeps the packet size
func TestApplyLinkAttrs_OneFieldAtATime(t *testing.T) {
	ctx := context.Background()
	u, f := linkAttrUsecase(t, system.LinkAttr{MTU: 1500, MAC: cardMAC})
	if err := u.applyLinkAttrs(ctx, lineRow(1492, "02:00:00:00:00:07")); err != nil {
		t.Fatal(err)
	}
	if err := u.applyLinkAttrs(ctx, lineRow(1492, "")); err != nil {
		t.Fatal(err)
	}
	if got := f.Links["enp1s0"]; got != (system.LinkAttr{MTU: 1492, MAC: cardMAC}) {
		t.Fatalf("card = %+v", got)
	}
}

// The port becomes a home port: its old line's values must not follow it
func TestApplyLinkAttrs_ALostRoleGivesTheCardBack(t *testing.T) {
	ctx := context.Background()
	u, f := linkAttrUsecase(t, system.LinkAttr{MTU: 1500, MAC: cardMAC})
	rows := lineRow(1400, "02:00:00:00:00:07")
	if err := u.applyLinkAttrs(ctx, rows); err != nil {
		t.Fatal(err)
	}
	rows[0].Role = domain.RoleLANMember
	if err := u.applyLinkAttrs(ctx, rows); err != nil {
		t.Fatal(err)
	}
	if got := f.Links["enp1s0"]; got != (system.LinkAttr{MTU: 1500, MAC: cardMAC}) {
		t.Fatalf("card = %+v", got)
	}
}

func TestApplyLinkAttrs_LeavesAnAutomaticCardAlone(t *testing.T) {
	u, f := linkAttrUsecase(t, system.LinkAttr{MTU: 1450, MAC: cardMAC})
	if err := u.applyLinkAttrs(context.Background(), lineRow(0, "")); err != nil {
		t.Fatal(err)
	}
	if f.Sets != 0 {
		t.Error("an automatic card was touched")
	}
}
