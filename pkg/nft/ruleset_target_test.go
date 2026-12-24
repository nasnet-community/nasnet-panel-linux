package nft

import (
	"encoding/json"
	"slices"
	"strings"
	"testing"
)

func TestRender_TargetWaitsMatchesTheGoldenFiles(t *testing.T) {
	router := lanRuleset()
	router.PanelGuard = &PanelGuard{Ports: []int{9761}, IfNames: []string{"enp1s0", "enp2s0"}}
	router.TargetWaits = true
	for file, rs := range map[string]Ruleset{"target_waits.nft": {TargetWaits: true}, "lan_target_waits.nft": router} {
		got := rs.Render()
		if want := golden(t, file); got != want {
			t.Errorf("%s\n--- got ---\n%s\n--- want ---\n%s", file, got, want)
		}
		if strings.Count(got, "\tchain ") != len(rs.ChainNames()) || !slices.Contains(rs.ChainNames(), "target_out") {
			t.Errorf("%s: ChainNames = %v", file, rs.ChainNames())
		}
	}
}

// A VPN server's table has no such rule, and a snapshot brings back the router's.
func TestTargetWaits_IsPartOfTheRuleset(t *testing.T) {
	if got := (Ruleset{Connmark: true}).Render(); strings.Contains(got, HomeVPNTarget) {
		t.Errorf("not asked for:\n%s", got)
	}
	rs := Ruleset{TargetWaits: true}
	if rs.IsZero() {
		t.Error("a ruleset with only this rule counts as empty")
	}
	b, err := json.Marshal(rs)
	if err != nil {
		t.Fatal(err)
	}
	var back Ruleset
	if err := json.Unmarshal(b, &back); err != nil || !back.TargetWaits {
		t.Errorf("back from the file: %+v, %v", back, err)
	}
}
