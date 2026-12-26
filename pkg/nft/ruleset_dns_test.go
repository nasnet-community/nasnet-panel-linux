package nft

import (
	"strings"
	"testing"
)

func TestRender_HomeDNS(t *testing.T) {
	rs := lanRuleset()
	rs.HomeDNS = &HomeDNS{BridgeName: "lan0"}
	got := rs.Render()
	if want := golden(t, "lan_dns.nft"); got != want {
		t.Errorf("render mismatch\n--- got ---\n%s\n--- want ---\n%s", got, want)
	}
	// The last word: a domestic address must not take encrypted DNS home.
	if strings.LastIndex(got, "dport 853") < strings.LastIndex(got, "192.168.0.0/16 }") {
		t.Error("a domestic set still decides over port 853")
	}
	// Without a port forward the chain is there all the same, and closes.
	alone := Ruleset{HomeDNS: &HomeDNS{BridgeName: "lan0"}}.Render()
	if got := (Ruleset{HomeDNS: &HomeDNS{BridgeName: "lan0"}}).ChainNames(); len(got) != 1 || got[0] != "nat_pre" {
		t.Errorf("chains = %v", got)
	}
	if strings.Count(alone, "{") != strings.Count(alone, "}") || !strings.Contains(alone, "redirect\n\t}\n") {
		t.Errorf("alone:\n%s", alone)
	}
}
