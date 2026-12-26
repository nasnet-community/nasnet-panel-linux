package nft

import (
	"context"
	"net/netip"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func routed() Ruleset {
	return Ruleset{Connmark: true, LANClassify: &LANClassify{BridgeName: "lan0", DomesticV4Set: "ir_v4"}, Sets: []Set{{Name: "ir_v4", Family: "ipv4_addr", Interval: true}},
		IngressPins: []Pin{{IfName: "enp1s0", Index: 1}},
		WifiRoutes:  &WifiRoutes{BridgeName: "lan0", VPNPorts: []string{"nswifi2-1"}, DomesticPorts: []string{"nswifi2-3", "nswifi4-3"}, DomesticLines: []string{"enp1s0"}},
		Names:       []NamesView{{BridgeName: "lan0", Port: 5401}, {BridgeName: "lan0", Group: 2, Port: 5404}, {BridgeName: "lan0", Group: 3, Port: 5405}}}
}

func TestWifiRoutes_MarkAtThePort(t *testing.T) {
	got := routed().Render()
	for _, want := range []string{
		"table bridge nasnet {",
		"type filter hook prerouting priority -300; policy accept;",
		`iifname { "nswifi2-1" } meta mark set 0x20000`,
		`iifname { "nswifi2-3", "nswifi4-3" } meta mark set 0x30000`,
		// whatever server was asked, and those held to one way out before the rest
		"0x20000 meta l4proto { tcp, udp } th dport 53 redirect to :5404\n" +
			"\t\tiifname \"lan0\" ct mark and 0xff0000 == 0x30000 meta l4proto { tcp, udp } th dport 53 redirect to :5405\n" +
			"\t\tiifname \"lan0\" meta l4proto { tcp, udp } th dport 53 redirect to :5401\n",
	} {
		if !strings.Contains(got, want) {
			t.Errorf("missing %q in:\n%s", want, got)
		}
	}
	// Before conntrack's mark comes back and before the address is looked at, or an
	// Iranian address would leave over the domestic line
	keep := strings.Index(got, `iifname "lan0" ct direction original meta mark and 0xff0000 != 0x0 ct mark set meta mark and 0xfffffff accept`)
	if keep < 0 || keep > strings.Index(got, "ct mark != 0x0 meta mark set") || keep > strings.Index(got, "@ir_v4") || keep > strings.Index(got, homeLineRanges) {
		t.Errorf("the port's mark comes too late:\n%s", got)
	}
	if names := strings.Join(routed().ChainNames(), " "); !strings.Contains(names, "nat_pre") {
		t.Errorf("chains = %s", names)
	}
}

// "Domestic only" is a promise: with the home line down, its table leads into the VPN.
func TestWifiRoutes_DomesticOnlyNeverLeavesAnotherWay(t *testing.T) {
	rs := routed()
	rs.FilterForward = &FilterForward{BridgeName: "lan0", UplinkNames: []string{"enp1s0", "nasnet-wg0"}}
	rs.Guest = &GuestNet{BridgeName: "nsguest0", Addr: netip.MustParsePrefix("10.78.0.1/24")}
	const drop = `meta mark and 0xff0000 == 0x30000 oifname != { "lo", "lan0", "nsguest0", "enp1s0" } drop`
	got := rs.Render()
	_, fwd, _ := strings.Cut(got, "chain filter_fwd {")
	// Open connections too, so before anything is accepted
	if at := strings.Index(fwd, drop); at < 0 || at > strings.Index(fwd, "accept\n") {
		t.Errorf("devices:\n%s", fwd)
	}
	if _, out, _ := strings.Cut(got, "chain homeline_out {"); !strings.Contains(out, "hook output") || !strings.Contains(out, drop) {
		t.Errorf("the names asked for them:\n%s", got)
	}
	if !strings.Contains(strings.Join(rs.ChainNames(), " "), "homeline_out") {
		t.Error("nobody would miss the chain")
	}
	// No home line at all: nothing is let out
	rs.WifiRoutes.DomesticLines = nil
	if got := rs.Render(); !strings.Contains(got, `oifname != { "lo", "lan0", "nsguest0" } drop`) {
		t.Errorf("without a line:\n%s", got)
	}
	rs.WifiRoutes.DomesticPorts, rs.Names = nil, nil
	if got := rs.Render(); strings.Contains(got, "0x30000") {
		t.Errorf("rules nobody needs:\n%s", got)
	}
}

func TestWifiRoutes_NothingWithoutThem(t *testing.T) {
	for _, w := range []*WifiRoutes{nil, {BridgeName: "lan0"}} {
		rs := routed()
		rs.WifiRoutes, rs.Names = w, nil
		if got := rs.Render(); strings.Contains(got, "bridge") || strings.Contains(got, "ct direction") || strings.Contains(got, "nat_pre") {
			t.Errorf("%+v rendered:\n%s", w, got)
		}
		if !(Ruleset{WifiRoutes: w}).IsZero() {
			t.Errorf("%+v counts as rules", w)
		}
	}
}

// Not every kernel has the bridge family, so it is named only while it's needed and
// once more to take it away.
func TestCmdApplier_TakesTheBridgeTableAway(t *testing.T) {
	dir := t.TempDir()
	log := filepath.Join(dir, "log")
	bin := filepath.Join(dir, "nft")
	if err := os.WriteFile(bin, []byte("#!/bin/sh\necho \"$@\" >> "+log+"\ncat > /dev/null\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	a, ctx := NewCmdApplier(bin), context.Background()
	plain := routed()
	plain.WifiRoutes = nil
	for _, rs := range []Ruleset{plain, plain, routed(), plain, plain} {
		if err := a.Apply(ctx, rs.Render()); err != nil {
			t.Fatal(err)
		}
	}
	b, _ := os.ReadFile(log)
	if n := strings.Count(string(b), "delete table bridge nasnet"); n != 2 {
		t.Errorf("deleted %d times, want once at the start and once after it was used:\n%s", n, b)
	}
}
