package usecase

import (
	"context"
	"fmt"
	"testing"

	"github.com/nasnet-community/nasnet-panel-linux/internal/network/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/network/system"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/netmark"
)

func twoUplinks() []Uplink {
	return []Uplink{
		{IfName: "enp1s0", Table: 201, UplinkIndex: 1, Slot: domain.SlotDomestic, GroupIndex: 1},
		{IfName: "enp2s0", Table: 202, UplinkIndex: 2, Slot: domain.SlotSecondary, GroupIndex: 2},
	}
}

func find(rs []system.Rule, pref int) *system.Rule {
	for i := range rs {
		if rs[i].Pref == pref {
			return &rs[i]
		}
	}
	return nil
}

// A socket bound to an interface only matches routes on that device. resolved's
// per-link DNS, health probes and `ping -I` all need this.
func TestBaseRules_OifRulesPerUplink(t *testing.T) {
	rs := BaseRules(twoUplinks(), VPNRouteState{})

	r20 := find(rs, 20)
	if r20 == nil || r20.OifName != "enp1s0" || r20.Table != 201 {
		t.Fatalf("pref 20 = %+v, want oif enp1s0 -> table 201", r20)
	}
	r21 := find(rs, 21)
	if r21 == nil || r21.OifName != "enp2s0" || r21.Table != 202 {
		t.Fatalf("pref 21 = %+v, want oif enp2s0 -> table 202", r21)
	}
	if r20.FwMask != 0 || r21.FwMask != 0 {
		t.Error("oif rules must not match on a mark")
	}
}

// The suppressor is load-bearing: without it a marked packet bound for the LAN
// or an uplink subnet finds nothing in its group table and dies in a blackhole.
func TestBaseRules_MainSuppressorConsultsMainButRefusesADefault(t *testing.T) {
	r := find(BaseRules(twoUplinks(), VPNRouteState{}), RulePrefMainSuppress)
	if r == nil {
		t.Fatalf("no pref %d rule", RulePrefMainSuppress)
	}
	if !r.SuppressSet || r.SuppressPrefixLen != 0 {
		t.Errorf("suppressor = %+v, want suppress_prefixlength 0", r)
	}
	if r.Table != 254 {
		t.Errorf("suppressor table = %d, want 254 (main)", r.Table)
	}
	if r.Blackhole {
		t.Error("the suppressor must be a lookup, not a blackhole")
	}
}

// Tunnel first so the box's own traffic doesn't disclose the domestic address;
// domestic last so a box with no VPN can still fetch updates.
func TestBaseRules_OrderedFallbackTunnelThenDomesticThenDrop(t *testing.T) {
	rs := BaseRules(twoUplinks(), VPNRouteState{IfNames: []string{system.WGLinkName}})

	r0 := find(rs, 32000)
	if r0 == nil || r0.Table != system.WGTable {
		t.Fatalf("pref 32000 = %+v, want the tunnel's table", r0)
	}
	r1 := find(rs, 32001)
	if r1 == nil || r1.Table != 201 {
		t.Fatalf("pref 32001 = %+v, want the domestic uplink's table", r1)
	}
	r2 := find(rs, RulePrefFallbackBlackhole)
	if r2 == nil || !r2.Blackhole {
		t.Fatalf("pref %d = %+v, want a blackhole terminator", RulePrefFallbackBlackhole, r2)
	}
	for _, r := range []*system.Rule{r0, r1, r2} {
		if r.FwMask != 0 {
			t.Errorf("fallback rule at pref %d matches a mark; it must match everything", r.Pref)
		}
	}
}

// The kill switch as a routing invariant: nothing unmarked reaches table 202.
func TestBaseRules_FallbackNeverReachesTheRawSecondaryUplink(t *testing.T) {
	for _, vpn := range []VPNRouteState{{}, {IfNames: []string{system.WGLinkName}}} {
		for _, r := range BaseRules(twoUplinks(), vpn) {
			if r.Pref >= RulePrefFallbackBase && r.Table == 202 {
				t.Errorf("vpn active=%v: fallback rule at pref %d sends unmarked traffic "+
					"out the raw secondary uplink", vpn.Active(), r.Pref)
			}
		}
	}
}

// No profile, so domestic is the whole list — the box still needs its updates.
func TestBaseRules_FallbackWithoutATunnelIsDomesticOnly(t *testing.T) {
	rs := BaseRules(twoUplinks(), VPNRouteState{})

	r0 := find(rs, 32000)
	if r0 == nil || r0.Table != 201 {
		t.Fatalf("pref 32000 = %+v, want the domestic uplink's table", r0)
	}
	if r := find(rs, 32001); r != nil && !r.Blackhole {
		t.Errorf("pref 32001 = %+v, want nothing between domestic and the terminator", r)
	}
	if r := find(rs, RulePrefFallbackBlackhole); r == nil || !r.Blackhole {
		t.Error("no fallback terminator")
	}
}

// A socket bound to the tunnel finds no route without this.
func TestBaseRules_TunnelGetsAnOifRuleOnlyWhenActive(t *testing.T) {
	active := BaseRules(twoUplinks(), VPNRouteState{IfNames: []string{system.WGLinkName}})
	var found *system.Rule
	for i := range active {
		if active[i].OifName == system.WGLinkName {
			found = &active[i]
		}
	}
	if found == nil || found.Table != system.WGTable {
		t.Fatalf("tunnel oif rule = %+v, want a lookup into table %d", found, system.WGTable)
	}
	if found.Pref >= RulePrefMainSuppress {
		t.Errorf("tunnel oif rule at pref %d, at or past the suppressor", found.Pref)
	}

	for _, r := range BaseRules(twoUplinks(), VPNRouteState{}) {
		if r.OifName == system.WGLinkName {
			t.Error("a tunnel oif rule with no active profile")
		}
	}
}

// A single-uplink box must still get a fallback, or it loses its own egress.
func TestBaseRules_SingleUplinkStillGetsAFallback(t *testing.T) {
	rs := BaseRules([]Uplink{
		{IfName: "enp1s0", Table: 201, UplinkIndex: 1, Slot: domain.SlotDomestic, GroupIndex: 1},
	}, VPNRouteState{})
	if find(rs, 32000) == nil {
		t.Error("no fallback rule on a single-uplink box")
	}
	if find(rs, RulePrefFallbackBlackhole) == nil {
		t.Error("no fallback terminator on a single-uplink box")
	}
}

func TestBaseRules_NoUplinksEmitsOnlyTheSuppressorAndTerminator(t *testing.T) {
	rs := BaseRules(nil, VPNRouteState{})
	if find(rs, RulePrefMainSuppress) == nil {
		t.Error("the suppressor must exist regardless")
	}
	if find(rs, RulePrefFallbackBlackhole) == nil {
		t.Error("the terminator must exist regardless")
	}
	if find(rs, 20) != nil || find(rs, 32000) != nil {
		t.Error("per-uplink rules emitted with no uplinks")
	}
}

// oif rules count up from 20, so enough of them would land on 30 and silently
// replace the suppressor — the one rule the whole policy depends on.
func TestBaseRules_OifRulesNeverReachTheSuppressorPref(t *testing.T) {
	var many []Uplink
	for i := 1; i <= 15; i++ {
		many = append(many, Uplink{
			IfName: fmt.Sprintf("eth%d", i), Table: 200 + i, UplinkIndex: uint32(i),
		})
	}
	rs := BaseRules(many, VPNRouteState{})

	sup := find(rs, RulePrefMainSuppress)
	if sup == nil || !sup.SuppressSet {
		t.Fatalf("pref %d is not the suppressor: %+v", RulePrefMainSuppress, sup)
	}
	for _, r := range rs {
		if r.OifName != "" && r.Pref >= RulePrefMainSuppress {
			t.Errorf("oif rule for %s landed at pref %d, at or past the suppressor", r.OifName, r.Pref)
		}
	}
}

func TestReconcileRules_AddsWantedAndRemovesStale(t *testing.T) {
	ctx := context.Background()
	be := system.NewFakeBackend()

	// A stale rule left by a previous configuration.
	stale := system.Rule{Pref: 150, Table: 202}
	if err := be.RuleAdd(ctx, stale); err != nil {
		t.Fatal(err)
	}

	want := BaseRules(twoUplinks(), VPNRouteState{})
	if err := ReconcileRules(ctx, be, want); err != nil {
		t.Fatal(err)
	}

	got, _ := be.RuleList(ctx)
	if len(got) != len(want) {
		t.Fatalf("got %d rules, want %d: %+v", len(got), len(want), got)
	}
	for _, w := range want {
		if find(got, w.Pref) == nil {
			t.Errorf("wanted rule at pref %d is missing", w.Pref)
		}
	}
	if find(got, 150) != nil {
		t.Error("stale rule survived reconciliation")
	}
}

// Runs at boot and after every change; twice must produce no churn.
func TestReconcileRules_Idempotent(t *testing.T) {
	ctx := context.Background()
	be := system.NewFakeBackend()
	want := BaseRules(twoUplinks(), VPNRouteState{})
	for i := 0; i < 3; i++ {
		if err := ReconcileRules(ctx, be, want); err != nil {
			t.Fatalf("pass %d: %v", i, err)
		}
	}
	got, _ := be.RuleList(ctx)
	if len(got) != len(want) {
		t.Errorf("got %d rules after three passes, want %d", len(got), len(want))
	}
}

// Stock rules at pref 0 and >= 32766 belong to the kernel.
func TestReconcileRules_LeavesStockRulesAlone(t *testing.T) {
	ctx := context.Background()
	be := system.NewFakeBackend()
	for _, p := range []int{0, 32766, 32767} {
		if err := be.RuleAdd(ctx, system.Rule{Pref: p, Table: 254}); err != nil {
			t.Fatal(err)
		}
	}
	if err := ReconcileRules(ctx, be, BaseRules(twoUplinks(), VPNRouteState{})); err != nil {
		t.Fatal(err)
	}
	got, _ := be.RuleList(ctx)
	for _, p := range []int{0, 32766, 32767} {
		if find(got, p) == nil {
			t.Errorf("stock rule at pref %d was deleted", p)
		}
	}
}

// An oif rule's pref is its position in the pool list. Ordering that list by
// tier would move every rule on a tier edit, and nothing reinstalls them.
func TestOifRulePrefsSurviveATierEdit(t *testing.T) {
	before := AllRules(nil, twoUplinks(), VPNRouteState{
		IfNames: []string{"nasnet-wg0", "nasnet-wg1"},
	})
	prefOf := func(rules []system.Rule, ifName string) int {
		for _, r := range rules {
			if r.OifName == ifName {
				return r.Pref
			}
		}
		t.Fatalf("no oif rule for %s", ifName)
		return 0
	}
	if got, want := prefOf(before, "nasnet-wg0"), RulePrefOifBase+2; got != want {
		t.Fatalf("wg0 pref = %d, want %d", got, want)
	}
	if got, want := prefOf(before, "nasnet-wg1"), RulePrefOifBase+3; got != want {
		t.Fatalf("wg1 pref = %d, want %d", got, want)
	}
}

func TestSlotIdentitiesForEverySecondary(t *testing.T) {
	wantTable := map[domain.UplinkSlot]int{
		domain.SlotDomestic: 201, domain.SlotSecondary: 202,
		domain.SlotSecondary2: 204, domain.SlotSecondary3: 205, domain.SlotSecondary4: 206,
	}
	wantIndex := map[domain.UplinkSlot]uint32{
		domain.SlotDomestic: 1, domain.SlotSecondary: 2,
		domain.SlotSecondary2: 3, domain.SlotSecondary3: 4, domain.SlotSecondary4: 5,
	}
	for slot, table := range wantTable {
		if got := tableFor(slot); got != table {
			t.Fatalf("tableFor(%q) = %d, want %d", slot, got, table)
		}
		if got := uplinkIndexFor(slot); got != wantIndex[slot] {
			t.Fatalf("uplinkIndexFor(%q) = %d, want %d", slot, got, wantIndex[slot])
		}
	}
	for _, s := range domain.SecondarySlots() {
		if groupIndexFor(s) != netmark.GroupForeign {
			t.Fatalf("%q must belong to the foreign group", s)
		}
	}
}

func TestOifWindowHoldsFiveUplinksAndEightTunnels(t *testing.T) {
	var ups []Uplink
	slots := append([]domain.UplinkSlot{domain.SlotDomestic}, domain.SecondarySlots()...)
	for i, s := range slots {
		ups = append(ups, Uplink{IfName: fmt.Sprintf("wan%d", i), Table: tableFor(s),
			UplinkIndex: uplinkIndexFor(s), Slot: s, GroupIndex: groupIndexFor(s)})
	}
	vpn := VPNRouteState{IfNames: []string{
		"nasnet-wg0", "nasnet-wg1", "nasnet-wg2", "nasnet-wg3",
		"nasnet-wg4", "nasnet-wg5", "nasnet-wg6", "nasnet-wg7"}}
	rules := BaseRules(ups, vpn)
	oif := 0
	for _, r := range rules {
		if r.OifName != "" {
			oif++
		}
		if r.SuppressSet && r.Pref != RulePrefMainSuppress {
			t.Fatalf("suppressor at %d, want %d", r.Pref, RulePrefMainSuppress)
		}
	}
	if oif != 13 {
		t.Fatalf("13 oif rules must fit, got %d", oif)
	}
}

func TestFallbackNeverWalksAnySecondary(t *testing.T) {
	var ups []Uplink
	for _, s := range append([]domain.UplinkSlot{domain.SlotDomestic}, domain.SecondarySlots()...) {
		ups = append(ups, Uplink{IfName: string(s), Table: tableFor(s),
			UplinkIndex: uplinkIndexFor(s), Slot: s})
	}
	for _, table := range fallbackTables(ups, VPNRouteState{}) {
		for _, s := range domain.SecondarySlots() {
			if table == tableFor(s) {
				t.Fatalf("fallback reached secondary table %d - that is the leak", table)
			}
		}
	}
}

// Every slot needs a table and a pin nobody else holds; the pool's 203 and its
// 207-210 slices are spoken for.
func TestSlotIdentitiesForEveryDomestic(t *testing.T) {
	wantTable := map[domain.UplinkSlot]int{
		domain.SlotDomestic: 201, domain.SlotDomestic2: 211,
		domain.SlotDomestic3: 212, domain.SlotDomestic4: 213,
	}
	wantIndex := map[domain.UplinkSlot]uint32{
		domain.SlotDomestic: 1, domain.SlotDomestic2: 6,
		domain.SlotDomestic3: 7, domain.SlotDomestic4: 8,
	}
	for slot, table := range wantTable {
		if got := tableFor(slot); got != table {
			t.Errorf("tableFor(%s) = %d, want %d", slot, got, table)
		}
		if got := uplinkIndexFor(slot); got != wantIndex[slot] {
			t.Errorf("uplinkIndexFor(%s) = %d, want %d", slot, got, wantIndex[slot])
		}
		if got := groupIndexFor(slot); got != netmark.GroupDomestic {
			t.Errorf("groupIndexFor(%s) = %d, want the domestic group", slot, got)
		}
	}
	seenTable, seenIndex := map[int]domain.UplinkSlot{}, map[uint32]domain.UplinkSlot{}
	for _, s := range append(domain.DomesticSlots(), domain.SecondarySlots()...) {
		if prev, dup := seenTable[tableFor(s)]; dup {
			t.Errorf("%s and %s share table %d", prev, s, tableFor(s))
		}
		if prev, dup := seenIndex[uplinkIndexFor(s)]; dup {
			t.Errorf("%s and %s share uplink index %d", prev, s, uplinkIndexFor(s))
		}
		seenTable[tableFor(s)], seenIndex[uplinkIndexFor(s)] = s, s
		if uplinkIndexFor(s) >= netmark.PinPortmap {
			t.Errorf("%s takes pin %d, which collides with the mapper or the probe", s, uplinkIndexFor(s))
		}
	}
	for _, s := range domain.DomesticSlots() {
		if tb := tableFor(s); tb == system.WGTable || (tb >= vpnViaTableFor(2) && tb <= vpnViaTableFor(5)) {
			t.Errorf("%s took table %d from the pool", s, tb)
		}
	}
}

// One lookup per member in slot order, then the terminator: the kernel walks
// to the next member itself when a table yields no route.
func TestGroupRules_DomesticMembersWalkInSlotOrder(t *testing.T) {
	ups := []Uplink{
		{IfName: "enp2s0", Table: 211, UplinkIndex: 6, Slot: domain.SlotDomestic2, GroupIndex: 1},
		{IfName: "enp1s0", Table: 201, UplinkIndex: 1, Slot: domain.SlotDomestic, GroupIndex: 1},
	}
	rs := GroupRules(flowGroups(), ups, VPNRouteState{})
	if r := find(rs, 110); r == nil || r.Table != 201 {
		t.Fatalf("pref 110 = %+v, want lookup 201 first", r)
	}
	if r := find(rs, 111); r == nil || r.Table != 211 {
		t.Fatalf("pref 111 = %+v, want lookup 211 second", r)
	}
	if r := find(rs, 149); r == nil || !r.Blackhole {
		t.Fatalf("pref 149 = %+v, want the group terminator", r)
	}
}

// With two slots before the terminator the second domestic never got an
// unmarked-fallback rule, so a box with no VPN lost its backup line.
func TestBaseRules_FallbackWalksEveryDomesticBeforeTheTerminator(t *testing.T) {
	ups := append(twoUplinks(),
		Uplink{IfName: "enp4s0", Table: 211, UplinkIndex: 6, Slot: domain.SlotDomestic2, GroupIndex: 1})
	rs := BaseRules(ups, VPNRouteState{IfNames: []string{system.WGLinkName}})
	for i, table := range []int{system.WGTable, 201, 211} {
		r := find(rs, RulePrefFallbackBase+i)
		if r == nil || r.Table != table {
			t.Fatalf("pref %d = %+v, want lookup %d", RulePrefFallbackBase+i, r, table)
		}
	}
	if r := find(rs, RulePrefFallbackBlackhole); r == nil || !r.Blackhole {
		t.Fatalf("pref %d = %+v, want the terminator", RulePrefFallbackBlackhole, r)
	}
	if RulePrefFallbackBlackhole-RulePrefFallbackBase < 1+len(domain.DomesticSlots()) {
		t.Fatal("the fallback window cannot hold the tunnel plus every domestic slot")
	}
}

// With the home line down, or with Starlink alone, the domestic group walks into the
// VPN. A Wi-Fi network that is held to the home lines never does.
func TestAllRules_HomeLineOnlyHasNoWayIntoTheVPN(t *testing.T) {
	starlink := Uplink{IfName: "star0", Slot: domain.SlotSecondary, UplinkIndex: 2, Table: 202, Setup: domain.SetupStarlinkOnly}
	for name, uplinks := range map[string][]Uplink{"two lines": twoUplinks(), "Starlink only": {starlink}, "none": nil} {
		end := false
		for _, r := range AllRules(nil, uplinks, VPNRouteState{IfNames: []string{system.WGLinkName}}) {
			if r.FwMark != netmark.GroupMark(netmark.GroupHomeLine) {
				continue
			}
			if r.Table == system.WGTable || r.Table == 202 || r.FwMask != netmark.MaskGroup {
				t.Errorf("%s: %+v", name, r)
			}
			end = end || r.Blackhole
		}
		if !end {
			t.Errorf("%s: it falls through to the rules after", name)
		}
	}
}
