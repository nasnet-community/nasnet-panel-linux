package domain

import (
	"strings"
	"testing"
)

func TestWANStaticAddressValidation(t *testing.T) {
	for _, tt := range []struct {
		name, address, gateway string
		onlink, valid          bool
	}{
		{"normal", "10.0.2.15/24", "10.0.2.1", false, true},
		{"31 low", "10.0.2.0/31", "10.0.2.1", false, true},
		{"31 high", "10.0.2.1/31", "10.0.2.0", false, true},
		{"32", "10.0.2.15/32", "10.0.2.1", true, true},
		{"off subnet", "10.0.2.15/24", "10.0.3.1", true, true},
		{"32 needs explicit", "10.0.2.15/32", "10.0.2.1", false, false},
		{"off subnet needs explicit", "10.0.2.15/24", "10.0.3.1", false, false},
		{"self", "10.0.2.15/24", "10.0.2.15", false, false},
		{"broadcast", "10.0.2.255/24", "10.0.2.1", false, false},
		{"network", "10.0.2.0/24", "10.0.2.1", false, false},
		{"gateway broadcast", "10.0.2.15/24", "10.0.2.255", false, false},
		{"IPv6", "2001:db8::2/64", "10.0.2.1", false, false},
		{"injection", "10.0.2.15/24\nDNS=8.8.8.8", "10.0.2.1", false, false},
		{"loopback", "127.0.0.1/8", "127.0.0.2", false, false},
		{"bad prefix", "10.0.2.15/0", "10.0.2.1", false, false},
	} {
		t.Run(tt.name, func(t *testing.T) {
			vs := ValidateWAN(WANConfig{Method: MethodStatic, StaticAddress: tt.address, StaticGateway: tt.gateway, GatewayOnLink: tt.onlink, DNSMode: "default"}, SlotDomestic, "ethernet")
			if Rejected(vs) == tt.valid {
				t.Fatalf("valid=%v, verdicts=%+v", tt.valid, vs)
			}
		})
	}
}

func TestWANDNSPolicy(t *testing.T) {
	for _, tt := range []struct {
		mode    string
		servers []string
		slot    UplinkSlot
		valid   bool
	}{
		{"default", nil, SlotDomestic, true}, {"custom", []string{"10.0.0.53"}, SlotDomestic, true},
		{"custom", []string{"10.0.0.53", "10.0.0.54"}, SlotDomestic2, true},
		{"custom", []string{"10.0.0.53", "10.0.0.53"}, SlotDomestic, false},
		{"custom", []string{"10.0.0.53", "10.0.0.54", "10.0.0.55"}, SlotDomestic, false},
		{"custom", []string{"8.8.8.8\nDomains=~."}, SlotDomestic, false},
		{"custom", nil, SlotDomestic, false}, {"isp", nil, SlotDomestic, false},
		{"custom", []string{"8.8.8.8"}, SlotSecondary, false}, {"vpn", nil, SlotSecondary, true},
	} {
		if got := ValidateWAN(WANConfig{Method: MethodDHCP4, DNSMode: tt.mode, DNSServers: tt.servers}, tt.slot, "ethernet"); Rejected(got) == tt.valid {
			t.Errorf("%+v: %+v", tt, got)
		}
	}
}

func TestWANDHCPTransitionClearsInactiveIntent(t *testing.T) {
	n := NetworkInterface{Role: RoleWAN, Slot: SlotDomestic, Method: MethodStatic, StaticAddress: "10.0.0.5/32", StaticGateway: "10.0.0.1", GatewayOnLink: true, LearnedGateway: "10.0.0.2", DNSServer: "10.0.0.53", DNSServer2: "10.0.0.54"}
	n.SetWAN(WANConfig{Method: MethodDHCP4, DNSMode: "default"})
	if n.StaticAddress != "" || n.StaticGateway != "" || n.GatewayOnLink || n.LearnedGateway != "" || n.DNSServer != "" || n.DNSServer2 != "" {
		t.Fatalf("stale intent: %+v", n)
	}
	if n.WANConfig().DNSMode != "default" || n.DNSDomains != "~ir" {
		t.Fatalf("split DNS lost: %+v", n)
	}
}

func TestWANValidationUsesProposedLANOverlap(t *testing.T) {
	in := ValidationInput{Rows: []NetworkInterface{{ID: 1, IfName: "eth0", Source: "eth_onboard", Role: RoleUnassigned, Present: true}}, LAN: &LANConfig{CIDR: "10.77.0.1/24"}, Req: ChangeRequest{InterfaceID: 1, Role: RoleWAN, Slot: SlotDomestic, WAN: &WANConfig{Method: MethodStatic, StaticAddress: "10.77.0.2/24", StaticGateway: "10.77.0.254", DNSMode: "default"}}}
	vs := Validate(in)
	if !Rejected(vs) {
		t.Fatalf("proposed overlap accepted: %+v", vs)
	}
	found := false
	for _, v := range vs {
		if v.Rule == "V14" {
			found = true
		}
	}
	if !found {
		t.Fatalf("expected overlap check, got %+v", vs)
	}
}

func TestWANAddressNextToAnotherLine(t *testing.T) {
	for _, tt := range []struct{ address, level, says string }{
		{"192.168.1.69/24", "reject", "192.168.1.69 is already the address of eth1."},
		{"192.168.1.34/24", "", ""}, // the line is there already
		{"192.168.1.34/25", "warn", "eth1 is on 192.168.1.0/24 too. That's fine if your provider gave you this address."},
		{"192.168.2.34/24", "", ""},
	} {
		vs := Validate(ValidationInput{
			Rows: []NetworkInterface{
				{ID: 1, IfName: "eth0", Source: "eth_onboard", Role: RoleWAN, Slot: SlotDomestic, Present: true},
				{ID: 2, IfName: "eth1", Source: "eth_onboard", Role: RoleWAN, Slot: SlotSecondary, Present: true, Method: MethodDHCP4},
			},
			LiveAddresses: map[string][]string{"eth0": {"192.168.1.34/24"}, "eth1": {"192.168.1.69/24"}},
			Req: ChangeRequest{InterfaceID: 1, Role: RoleWAN, Slot: SlotDomestic, WAN: &WANConfig{
				Method: MethodStatic, StaticAddress: tt.address, StaticGateway: tt.address[:strings.LastIndex(tt.address, ".")] + ".1", DNSMode: "default"}},
		})
		level, says := "", ""
		for _, v := range vs {
			if v.Rule == "WAN_overlap" {
				level, says = string(v.Level), v.Message
			}
		}
		if level != tt.level || says != tt.says {
			t.Errorf("%s: %q %q, want %q %q (%+v)", tt.address, level, says, tt.level, tt.says, vs)
		}
	}
}

func TestWANPacketSizeAndMAC(t *testing.T) {
	for _, tt := range []struct {
		name   string
		mtu    int
		mac    string
		source string
		rule   string
	}{
		{"automatic", 0, "", "eth_pci", ""},
		{"lowest", 1280, "", "eth_pci", ""},
		{"highest", 9000, "", "eth_pci", ""},
		{"too small", 1279, "", "eth_pci", "WAN_mtu"},
		{"too big", 9001, "", "eth_pci", "WAN_mtu"},
		{"negative", -1, "", "eth_pci", "WAN_mtu"},
		{"plain MAC", 0, "02:11:22:33:44:55", "eth_pci", ""},
		{"dashes", 0, "02-11-22-33-44-55", "eth_pci", ""},
		{"not a MAC", 0, "hello", "eth_pci", "WAN_mac"},
		{"too long", 0, "02:11:22:33:44:55:66:77", "eth_pci", "WAN_mac"},
		{"group address", 0, "01:00:5e:00:00:01", "eth_pci", "WAN_mac"},
		{"zeros", 0, "00:00:00:00:00:00", "eth_pci", "WAN_mac"},
		{"injection", 0, "02:11:22:33:44:55\nName=*", "eth_pci", "WAN_mac"},
		{"radio", 0, "02:11:22:33:44:55", "wifi_pci", "WAN_mac"},
	} {
		t.Run(tt.name, func(t *testing.T) {
			vs := ValidateWAN(WANConfig{Method: MethodDHCP4, DNSMode: "default", MTU: tt.mtu, MAC: tt.mac},
				SlotDomestic, tt.source)
			switch {
			case tt.rule == "" && Rejected(vs):
				t.Fatalf("rejected: %+v", vs)
			case tt.rule != "" && (len(vs) != 1 || vs[0].Rule != tt.rule):
				t.Fatalf("verdicts = %+v, want %s", vs, tt.rule)
			}
		})
	}
}

func TestWANPacketSizeAndMAC_RoundTrip(t *testing.T) {
	n := NetworkInterface{Role: RoleWAN, Slot: SlotSecondary}
	n.SetWAN(WANConfig{Method: MethodDHCP4, DNSMode: "vpn", MTU: 1492, MAC: "02-11-22-33-44-AA"})
	if c := n.WANConfig(); c.MTU != 1492 || c.MAC != "02:11:22:33:44:aa" {
		t.Fatalf("config = %+v", c)
	}
	n.SetWAN(WANConfig{Method: MethodDHCP4, DNSMode: "vpn"})
	if c := n.WANConfig(); c.MTU != 0 || c.MAC != "" {
		t.Fatalf("automatic kept %+v", c)
	}
}
