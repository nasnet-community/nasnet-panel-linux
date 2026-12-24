package nft

import (
	"context"
	"encoding/json"
	"errors"
	"reflect"
	"slices"
	"strings"
	"testing"
)

func guardOn(names ...string) Ruleset {
	return Ruleset{PanelGuard: &PanelGuard{Ports: []int{9761}, IfNames: names}}
}

func TestRender_PanelGuardMatchesTheGoldenFiles(t *testing.T) {
	for file, names := range map[string][]string{
		"panel_guard_one.nft":  {"enp1s0"},
		"panel_guard_two.nft":  {"enp1s0", "enp2s0"},
		"panel_guard_five.nft": {"enp1s0", "enp2s0", "nasnet-wg0", "ppp0", "wlan0"},
	} {
		if got, want := guardOn(names...).Render(), golden(t, file); got != want {
			t.Errorf("%s\n--- got ---\n%s\n--- want ---\n%s", file, got, want)
		}
	}
}

// filter_in accepts established and local traffic first, so the guard can't
// count on what it does, and it may be off.
func TestRender_PanelGuardComesBeforeTheInputFirewall(t *testing.T) {
	rs := lanRuleset()
	rs.PanelGuard = &PanelGuard{Ports: []int{9761}, IfNames: []string{"enp1s0", "enp2s0"}}
	got := rs.Render()
	if want := golden(t, "lan_guarded.nft"); got != want {
		t.Errorf("render mismatch\n--- got ---\n%s\n--- want ---\n%s", got, want)
	}
	if guard, in := strings.Index(got, "chain panel_guard {"), strings.Index(got, "chain filter_in {"); guard < 0 || guard > in {
		t.Errorf("panel_guard at %d, filter_in at %d", guard, in)
	}
	if !strings.Contains(got, "hook input priority filter - 10; policy accept;") {
		t.Error("the guard has to run before filter_in and let everything else by")
	}
	if strings.Count(got, "\tchain ") != len(rs.ChainNames()) || !slices.Contains(rs.ChainNames(), "panel_guard") {
		t.Errorf("ChainNames = %v", rs.ChainNames())
	}
}

// An empty set aborts the whole load, and with it every other rule.
func TestRender_PanelGuardWithNothingToCloseIsNoChain(t *testing.T) {
	for name, g := range map[string]*PanelGuard{
		"off":      nil,
		"no lines": {Ports: []int{9761}},
		"no port":  {IfNames: []string{"enp1s0"}},
	} {
		rs := Ruleset{PanelGuard: g}
		if got := rs.Render(); strings.Contains(got, "panel_guard") || len(rs.ChainNames()) != 0 {
			t.Errorf("%s: %v\n%s", name, rs.ChainNames(), got)
		}
	}
}

func TestPanelGuard_IsPartOfTheRuleset(t *testing.T) {
	rs := guardOn("enp1s0")
	if rs.IsZero() {
		t.Error("a ruleset with only the guard counts as empty")
	}
	// A rollback restores what the snapshot file holds.
	b, err := json.Marshal(rs)
	if err != nil {
		t.Fatal(err)
	}
	var back Ruleset
	if err := json.Unmarshal(b, &back); err != nil || !reflect.DeepEqual(back, rs) {
		t.Errorf("back from the file: %+v, %v", back, err)
	}
	var older Ruleset
	if err := json.Unmarshal([]byte(`{"Connmark":true}`), &older); err != nil || older.PanelGuard != nil {
		t.Errorf("an older file: %+v, %v", older, err)
	}
}

type failingApplier struct{ noWrite }

func (failingApplier) Apply(context.Context, string) error { return errors.New("nft said no") }

// The manager's copy is what the next write starts from.
func TestPanelGuard_AFailedWriteKeepsTheOldRules(t *testing.T) {
	m := NewManager(failingApplier{})
	m.Seed(guardOn("enp1s0"))
	if err := m.Update(context.Background(), func(rs *Ruleset) { rs.PanelGuard = nil }); err == nil {
		t.Fatal("no error")
	}
	if m.Snapshot().PanelGuard == nil {
		t.Error("the guard is forgotten although the kernel still has it")
	}
}
