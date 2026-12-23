package system

import (
	"net/netip"
	"testing"

	"github.com/nasnet-community/nasnet-panel-linux/pkg/netmark"
)

func TestLineMarks_StayInTheirOwnPin(t *testing.T) {
	seen := map[uint32]bool{}
	for slot := range MaxLineSlots {
		m := LineMark(slot)
		if netmark.Pin(m) != netmark.PinDetect || netmark.Group(m) != 0 || m&netmark.MaskReserved != 0 {
			t.Errorf("slot %d mark %s runs into another field", slot, netmark.Hex(m))
		}
		if seen[m] {
			t.Errorf("slot %d shares a mark", slot)
		}
		seen[m] = true
	}
}

func TestIsLineRule(t *testing.T) {
	if !IsLineRule(Rule{Pref: lineRuleMark, Table: LineTable(0)}) ||
		!IsLineRule(Rule{Pref: lineRuleSource, Table: LineTable(MaxLineSlots - 1)}) {
		t.Error("our own rule wasn't recognised")
	}
	for _, r := range []Rule{{Pref: lineRuleMark, Table: 201}, {Pref: 20, Table: LineTable(0)}, {}} {
		if IsLineRule(r) {
			t.Errorf("%+v was taken for ours", r)
		}
	}
}

// The kernel refuses the on-link hint for an address the box has itself, and a
// dish's router often has the same one as the home. Inside the port's own
// subnet the hint isn't needed; a /32 lease still needs it.
func TestLinePath_FarGateway(t *testing.T) {
	gw := netip.MustParseAddr("192.168.1.1")
	for subnet, want := range map[string]bool{"192.168.1.0/24": false, "192.168.1.50/32": true, "10.0.0.0/8": true} {
		if got := (LinePath{Subnet: netip.MustParsePrefix(subnet), Gateway: gw}).farGateway(); got != want {
			t.Errorf("gateway %s from %s: %v", gw, subnet, got)
		}
	}
	if !(LinePath{Gateway: gw}).farGateway() {
		t.Error("no subnet at all still needs the hint")
	}
}

// After a crash only the kernel knows which addresses were ours.
func TestGivenAddr(t *testing.T) {
	named := []netip.Addr{netip.MustParseAddr("10.0.0.50"), netip.MustParseAddr("192.168.100.231")}
	for _, tc := range []struct {
		addr string
		left int
		want bool
	}{
		{"10.0.0.50/32", 170, true},
		{"192.168.100.231/32", 1, true},
		{"10.0.0.50/32", 0, false},    // for good: somebody else set it
		{"10.0.0.50/32", 3600, false}, // a lease of the system's own
		{"10.0.0.50/24", 170, false},
		{"10.0.0.51/32", 170, false}, // no rule names it
	} {
		if got := givenAddr(netip.MustParsePrefix(tc.addr), tc.left, named); got != tc.want {
			t.Errorf("%s with %d s left: %v", tc.addr, tc.left, got)
		}
	}
}
