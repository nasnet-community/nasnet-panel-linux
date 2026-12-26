package nft

import (
	"net/netip"
	"slices"
	"strings"
	"testing"
)

func withGuests() Ruleset {
	rs := routed()
	rs.FilterForward = &FilterForward{BridgeName: "lan0", UplinkNames: []string{"enp1s0", "nasnet-wg0"}}
	rs.FilterInput = &FilterInput{LocalIfNames: []string{"lo", "lan0"}}
	rs.Names = []NamesView{{BridgeName: "nsguest0", Port: 5401}, {BridgeName: "nsguest0", Group: 2, Port: 5402}}
	rs.HomeDNS = &HomeDNS{BridgeName: "lan0"}
	rs.Guest = &GuestNet{BridgeName: "nsguest0", Addr: netip.MustParsePrefix("10.79.0.1/24")}
	return rs
}

func chainOf(t *testing.T, rs, name string) string {
	t.Helper()
	_, rest, ok := strings.Cut(rs, "\tchain "+name+" {\n")
	if !ok {
		t.Fatalf("no chain %s in:\n%s", name, rs)
	}
	body, _, _ := strings.Cut(rest, "\n\t}\n")
	return body
}

func TestGuest_GetsAddressNamesAndInternetOnly(t *testing.T) {
	got := withGuests().Render()
	for chain, want := range map[string][]string{
		"guest_pre": {"hook prerouting priority raw", `iifname != "nsguest0" accept`, "ip saddr 0.0.0.0 udp sport 68 udp dport 67 accept", "ip saddr 10.79.0.0/24 accept", "drop"},
		"guest_in":  {"hook input priority filter - 5", `iifname != "nsguest0" accept`, "udp dport 67 accept", "meta l4proto { tcp, udp } ct status dnat ct original proto-dst 53 accept", "drop"},
		"guest_fwd": {"hook forward priority filter - 5",
			`iifname "nsguest0" ip daddr { 10.0.0.0/8, 100.64.0.0/10, 169.254.0.0/16, 172.16.0.0/12, 192.168.0.0/16 } drop`,
			`iifname "nsguest0" oifname { "enp1s0", "nasnet-wg0" } accept`, `iifname "nsguest0" drop`,
			`oifname "nsguest0" iifname { "enp1s0", "nasnet-wg0" } ct state established,related accept`, `oifname "nsguest0" drop`},
		"guest_out":   {"hook output priority filter - 5", `oifname != "nsguest0" accept`, "udp sport 67 accept", "ct state established,related accept", "drop"},
		"guest_apart": {"hook forward priority filter", `meta ibrname "nsguest0" drop`},
	} {
		at, body := 0, chainOf(t, got, chain)
		for _, w := range want {
			i := strings.Index(body[at:], w)
			if i < 0 {
				t.Errorf("%s: %q is missing or in the wrong place:\n%s", chain, w, body)
				break
			}
			at += i + len(w)
		}
		if !strings.HasSuffix(body, "drop") {
			t.Errorf("%s ends open:\n%s", chain, body)
		}
	}
	// What the home's own chains do for a guest too
	for _, w := range []string{
		`iifname { "lan0", "nsguest0" } ct direction original meta mark`,
		`iifname { "lan0", "nsguest0" } ip daddr @ir_v4`,
		`iifname "nsguest0" ct mark and 0xff0000 == 0x20000 meta l4proto { tcp, udp } th dport 53 redirect to :5402`,
		`iifname "nsguest0" meta l4proto { tcp, udp } th dport 53 redirect to :5401`,
		`iifname { "lan0", "nsguest0" } meta l4proto { tcp, udp } th dport 853 meta mark set mark and`,
		`iifname { "lan0", "nsguest0" } oifname { "enp1s0", "nasnet-wg0" } accept`,
		`iifname { "lo", "lan0", "nsguest0" } accept`,
	} {
		if !strings.Contains(got, w) {
			t.Errorf("missing %q", w)
		}
	}
	if names := withGuests().ChainNames(); !slices.Contains(names, "guest_pre") || !slices.Contains(names, "guest_out") {
		t.Errorf("chains = %v", names)
	}
}

func TestGuest_NoExitMeansNoWayOut(t *testing.T) {
	rs := withGuests()
	rs.FilterForward.UplinkNames, rs.WifiRoutes = nil, nil
	got := rs.Render()
	if fwd := chainOf(t, got, "guest_fwd"); strings.Contains(fwd, "\t\tiifname \"nsguest0\" accept") || strings.Count(fwd, "drop") != 2 || strings.Contains(fwd, "ct state") {
		t.Errorf("guest_fwd:\n%s", fwd)
	}
	if !HasBridgeTable(got) || strings.Contains(got, "wifi_in") {
		t.Errorf("the bridge table is for the guests alone:\n%s", got)
	}
}

func TestGuest_NothingWithoutOne(t *testing.T) {
	rs := withGuests()
	rs.Guest, rs.Names = nil, nil
	if got := rs.Render(); strings.Contains(got, "guest") {
		t.Errorf("rendered:\n%s", got)
	}
	if (Ruleset{Guest: withGuests().Guest}).IsZero() {
		t.Error("guest rules count as none")
	}
}
