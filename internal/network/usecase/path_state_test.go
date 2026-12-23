package usecase

import (
	"slices"
	"testing"
	"time"

	"github.com/nasnet-community/nasnet-panel-linux/internal/network/domain"
)

func aLine(ifName string, slot domain.UplinkSlot, state string) lineNow {
	return lineNow{Uplink: Uplink{IfName: ifName, Slot: slot}, state: state, latencyMs: 12, answered: time.Unix(1000, 0)}
}

func aTunnel(name, line, state string, answered int64) tunnelNow {
	t := tunnelNow{state: state, line: line, latencyMs: 70}
	t.Profile = &domain.VPNProfile{Name: name}
	if answered > 0 {
		t.answered = time.Unix(answered, 0)
	}
	return t
}

func TestForeignPath(t *testing.T) {
	fiber, dish := aLine("eth0", domain.SlotDomestic, "working"), aLine("eth1", domain.SlotSecondary, "working")
	deadDish := aLine("eth1", domain.SlotSecondary, "down")
	for _, c := range []struct {
		name    string
		lines   []lineNow
		tunnels []tunnelNow
		getting bool
		state   string
		line    string
		vpns    []string
		since   int64
	}{
		{name: "no VPN", lines: []lineNow{fiber}, state: "not_set"},
		{name: "the free VPN is on its way", lines: []lineNow{fiber}, getting: true, state: "waiting"},
		{"carried", []lineNow{fiber, dish}, []tunnelNow{aTunnel("a", "eth1", "in_use", 900)}, false, "working", "eth1", []string{"a"}, 0},
		{"shared by two", []lineNow{fiber, dish},
			[]tunnelNow{aTunnel("a", "eth1", "in_use", 900), aTunnel("b", "eth0", "in_use", 900)}, false, "working", "eth1", []string{"a", "b"}, 0},
		{"the second took over", []lineNow{fiber, dish},
			[]tunnelNow{aTunnel("a", "eth1", "down", 900), aTunnel("b", "eth0", "in_use", 950)}, false, "working", "eth0", []string{"b"}, 0},
		{"it just came up", []lineNow{fiber}, []tunnelNow{aTunnel("a", "eth0", "spare", 900)}, false, "working", "eth0", []string{"a"}, 0},
		{"no VPN answers", []lineNow{fiber, dish},
			[]tunnelNow{aTunnel("a", "eth1", "down", 900), aTunnel("b", "eth0", "down", 950)}, false, "blocked", "eth1", []string{"a"}, 950},
		{"its line is gone", []lineNow{fiber, deadDish}, []tunnelNow{aTunnel("a", "eth1", "down", 900)}, false, "down", "eth1", []string{"a"}, 900},
		{"one line is gone, the other's VPN is silent", []lineNow{fiber, deadDish},
			[]tunnelNow{aTunnel("a", "eth1", "down", 900), aTunnel("b", "eth0", "down", 0)}, false, "blocked", "eth1", []string{"a"}, 900},
		{"a new one", []lineNow{fiber}, []tunnelNow{aTunnel("a", "eth0", "connecting", 0)}, false, "waiting", "eth0", []string{"a"}, 0},
	} {
		got := foreignPath(c.lines, c.tunnels, c.getting)
		since := int64(0)
		if !got.since.IsZero() {
			since = got.since.Unix()
		}
		if got.state != c.state || got.line != c.line || !slices.Equal(got.vpns, c.vpns) || since != c.since {
			t.Errorf("%s: %+v", c.name, got)
		}
	}
}

func TestDomesticPath(t *testing.T) {
	carried := pathNow{state: "working", line: "eth1", vpns: []string{"a"}}
	silent := pathNow{state: "blocked", line: "eth1", vpns: []string{"a"}}
	throughVPN := aLine("eth0", domain.SlotDomestic, "down")
	throughVPN.via = "pool"
	for _, c := range []struct {
		name    string
		lines   []lineNow
		foreign pathNow
		state   string
		line    string
		vpns    int
	}{
		{"direct", []lineNow{aLine("eth0", domain.SlotDomestic, "working")}, silent, "working", "eth0", 0},
		{"slow still works", []lineNow{aLine("eth0", domain.SlotDomestic, "slow")}, silent, "working", "eth0", 0},
		{"the second line took over", []lineNow{aLine("eth0", domain.SlotDomestic, "down"), aLine("eth2", domain.SlotDomestic2, "working")}, carried, "working", "eth2", 0},
		{"no line at home", []lineNow{aLine("eth1", domain.SlotSecondary, "working")}, carried, "working", "eth1", 1},
		{"through the VPN", []lineNow{throughVPN}, carried, "working", "eth1", 1},
		{"through a VPN that's down too", []lineNow{throughVPN}, silent, "down", "eth0", 0},
		{"down", []lineNow{aLine("eth0", domain.SlotDomestic, "down")}, carried, "down", "eth0", 0},
		{"not checked yet", []lineNow{aLine("eth0", domain.SlotDomestic, "")}, carried, "waiting", "eth0", 0},
	} {
		got := domesticPath(c.lines, nil, c.foreign)
		if got.state != c.state || got.line != c.line || len(got.vpns) != c.vpns {
			t.Errorf("%s: %+v", c.name, got)
		}
		if c.state == "down" && got.since.Unix() != 1000 {
			t.Errorf("%s: since %v, want its last answer", c.name, got.since)
		}
	}
}
