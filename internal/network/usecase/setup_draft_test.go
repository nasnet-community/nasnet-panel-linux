package usecase

import (
	"context"
	"encoding/json"
	"net/netip"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/nasnet-community/nasnet-panel-linux/internal/network/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/network/system"
)

func staticWAN(addr, gw string) *domain.WANConfig {
	return &domain.WANConfig{Method: domain.MethodStatic, StaticAddress: addr, StaticGateway: gw}
}

// Every problem names the input it is about, and planning changes nothing.
func TestPlanSetup_SaysWhatIsWrongAndWhere(t *testing.T) {
	b := newSetupBox(t)
	ctx := context.Background()
	b.db.Model(&domain.NetworkInterface{}).Where("id = ?", b.ids["lan2"]).Update("present", false)
	ownText := func(from, to string) domain.SetupVPN {
		return domain.SetupVPN{Source: domain.VPNSourceOwn, Text: strings.Replace(ownVPN("own.example.net:51820"), from, to, 1)}
	}
	lan1 := []uint{b.ids["lan1"]}

	for _, c := range []struct {
		name   string
		change func(*domain.SetupRequest)
		field  string
		says   string
	}{
		{"no kind", func(r *domain.SetupRequest) { r.Setup = "" }, "setup", "Choose which internet lines"},
		{"starlink only with a home line", func(r *domain.SetupRequest) { r.Setup = domain.SetupStarlinkOnly }, "domestic", "only Starlink"},
		{"domestic only with a dish", func(r *domain.SetupRequest) { r.Setup = domain.SetupDomesticOnly }, "starlink", "no Starlink line"},
		{"a line missing", func(r *domain.SetupRequest) { r.Domestic = nil }, "domestic.interface_id", "Choose a port"},
		{"a port that isn't there", func(r *domain.SetupRequest) { r.Starlink.InterfaceID = 99 }, "starlink.interface_id", "Choose a port for Starlink."},
		{"one port twice", func(r *domain.SetupRequest) { r.Starlink.InterfaceID = b.ids["home0"] }, "starlink.interface_id", "home0 is already used for Home fiber."},
		{"an unplugged card", func(r *domain.SetupRequest) { r.Home.InterfaceIDs = []uint{b.ids["lan2"]} }, "home.interface_ids", "lan2 is not in this router right now."},
		{"a Wi-Fi card as a home port", func(r *domain.SetupRequest) { r.Home.InterfaceIDs = []uint{b.ids["wlan1"]} }, "home.interface_ids", "Wi-Fi card"},
		{"a long label", func(r *domain.SetupRequest) { r.Domestic.Label = strings.Repeat("x", 65) }, "domestic.label", "too long"},

		{"static without an address", func(r *domain.SetupRequest) { r.Domestic.WAN = staticWAN("", "192.168.1.1") }, "domestic.wan.static_address", ""},
		{"static with a far gateway", func(r *domain.SetupRequest) { r.Domestic.WAN = staticWAN("192.168.1.40/24", "10.0.0.1") }, "domestic.wan.static_gateway", "same network"},
		{"a tiny packet size", func(r *domain.SetupRequest) { r.Domestic.WAN = &domain.WANConfig{MTU: 99} }, "domestic.wan.mtu", "1280"},
		{"a broken MAC", func(r *domain.SetupRequest) { r.Domestic.WAN = &domain.WANConfig{MAC: "zz"} }, "domestic.wan.mac", "MAC address"},
		{"a MAC on a Wi-Fi line", func(r *domain.SetupRequest) {
			r.Starlink.InterfaceID, r.Starlink.Join = b.ids["wlan1"], &domain.SetupJoin{SSID: "STARLINK", PSK: starPSK}
			r.Starlink.WAN = &domain.WANConfig{MAC: "02:11:22:33:44:55"}
		}, "starlink.wan.mac", "the card's own"},
		{"the address of the other line", func(r *domain.SetupRequest) { r.Domestic.WAN = staticWAN("100.64.0.5/24", "100.64.0.1") }, "domestic.wan.static_address", "is already the address of Starlink."},

		{"a Wi-Fi to join on a cable port", func(r *domain.SetupRequest) { r.Starlink.Join = &domain.SetupJoin{SSID: "STARLINK"} }, "starlink.join.ssid", "cable port"},
		{"no Wi-Fi to join", func(r *domain.SetupRequest) { r.Starlink.InterfaceID = b.ids["wlan1"] }, "starlink.join.ssid", "Choose the Wi-Fi that Starlink comes in over."},
		{"a short dish password", func(r *domain.SetupRequest) {
			r.Starlink.InterfaceID, r.Starlink.Join = b.ids["wlan1"], &domain.SetupJoin{SSID: "STARLINK", PSK: "short"}
		}, "starlink.join.psk", "8 to 63"},

		{"no home address", func(r *domain.SetupRequest) { r.Home.CIDR = "" }, "home.cidr", "10.77.0.1"},
		{"half an address", func(r *domain.SetupRequest) { r.Home.CIDR = "10.77.0" }, "home.cidr", "10.77.0.1"},
		{"the network itself", func(r *domain.SetupRequest) { r.Home.CIDR = "10.77.0.0/24" }, "home.cidr", "such as 10.77.0.1."},
		{"a public address", func(r *domain.SetupRequest) { r.Home.CIDR = "8.8.8.1/24" }, "home.cidr", "private"},
		{"no room", func(r *domain.SetupRequest) { r.Home.CIDR = "10.77.0.1/31" }, "home.cidr", "/24"},
		{"the network of the line", func(r *domain.SetupRequest) { r.Home.CIDR = "192.168.1.1/24" }, "home.cidr", "192.168.1.x can't be used here, Home fiber already has it."},
		{"the network of the VPN", func(r *domain.SetupRequest) { r.Home.CIDR, r.VPN = "10.8.0.1/24", ownText("", "") }, "home.cidr", "your VPN already has it."},
		{"a range elsewhere", func(r *domain.SetupRequest) { r.Home.DHCPLow = "10.78.0.5" }, "home.dhcp_low", "between 10.77.0.1 and 10.77.0.254"},
		{"a range backwards", func(r *domain.SetupRequest) { r.Home.DHCPLow, r.Home.DHCPHigh = "10.77.0.90", "10.77.0.80" }, "home.dhcp_high", "after the first"},
		{"a range over the router", func(r *domain.SetupRequest) {
			r.Home.CIDR = "10.77.0.150/24"
			r.Home.DHCPLow = "10.77.0.100"
			r.Home.DHCPHigh = "10.77.0.200"
		}, "home.dhcp_low", "own address"},

		{"no Wi-Fi name", func(r *domain.SetupRequest) { r.Wifi.SSID = " " }, "wifi.ssid", "Give the home Wi-Fi a name."},
		{"a long Wi-Fi name", func(r *domain.SetupRequest) { r.Wifi.SSID = strings.Repeat("a", 33) }, "wifi.ssid", "too long"},
		{"a name that tells", func(r *domain.SetupRequest) { r.Wifi.SSID = "My StarLink" }, "wifi.ssid", "can’t contain “StarLink”"},
		{"a name with star", func(r *domain.SetupRequest) { r.Wifi.SSID = "Super star" }, "wifi.ssid", "can’t contain “star”"},
		{"a name with vpn", func(r *domain.SetupRequest) { r.Wifi.SSID = "VPN home" }, "wifi.ssid", "can’t contain “VPN”"},
		{"a name with iran", func(r *domain.SetupRequest) { r.Wifi.SSID = "iran5" }, "wifi.ssid", "can’t contain “iran”"},
		{"no Wi-Fi password", func(r *domain.SetupRequest) { r.Wifi.PSK = "" }, "wifi.psk", "Choose a password"},
		{"a raw key for a password", func(r *domain.SetupRequest) { r.Wifi.PSK = strings.Repeat("ab", 32) }, "wifi.psk", "8 to 63"},
		{"a short Wi-Fi password", func(r *domain.SetupRequest) { r.Wifi.PSK = "1234567" }, "wifi.psk", "8 to 63"},
		{"a country that is none", func(r *domain.SetupRequest) { r.Wifi.Country = "Germany" }, "wifi.country", "country"},
		{"home Wi-Fi on a cable port", func(r *domain.SetupRequest) { r.Home.InterfaceIDs, r.Wifi.InterfaceID = nil, b.ids["lan1"] }, "wifi.interface_id", "not a Wi-Fi card"},
		{"one card for both", func(r *domain.SetupRequest) {
			r.Starlink.InterfaceID, r.Starlink.Join = b.ids["wlan0"], &domain.SetupJoin{SSID: "STARLINK", PSK: starPSK}
		}, "wifi.interface_id", "joins the Wi-Fi of Starlink"},

		{"both bands from cards that only do one", func(r *domain.SetupRequest) { r.Wifi.BothBands = true }, "wifi.both_bands", "two free Wi-Fi cards"},

		{"no VPN chosen", func(r *domain.SetupRequest) { r.VPN.Source = "" }, "vpn.source", "Choose which VPN"},
		{"own VPN without text", func(r *domain.SetupRequest) { r.VPN.Source = domain.VPNSourceOwn }, "vpn.text", "Paste your VPN"},
		{"not a VPN", func(r *domain.SetupRequest) {
			r.VPN = domain.SetupVPN{Source: domain.VPNSourceOwn, Text: "hello " + tPriv}
		}, "vpn.text", "WireGuard"},
		{"part of a VPN", func(r *domain.SetupRequest) { r.VPN = ownText("0.0.0.0/0", "10.0.0.0/8") }, "vpn.text", "carry everything"},
		{"a broken key", func(r *domain.SetupRequest) { r.VPN = ownText(tPub, "abc") }, "vpn.text", "key"},
	} {
		req := b.request()
		req.Home.InterfaceIDs = lan1
		c.change(&req)
		view, err := b.uc.PlanSetup(ctx, req)
		if err != nil {
			t.Fatalf("%s: %v", c.name, err)
		}
		hit := slices.ContainsFunc(view.Verdicts, func(v domain.Verdict) bool {
			return v.Field == c.field && v.Level == domain.LevelReject && strings.Contains(v.Message, c.says) && v.Message != ""
		})
		if !hit || len(view.Ops) != 0 {
			t.Errorf("%s: want %s %q and no ops, got %+v", c.name, c.field, c.says, view.Verdicts)
		}
		if c.field == "wifi.ssid" && len(view.Verdicts) != 1 {
			t.Errorf("%s: one problem said %d times: %+v", c.name, len(view.Verdicts), view.Verdicts)
		}
		for _, v := range view.Verdicts {
			if strings.Contains(v.Message, tPriv) {
				t.Errorf("%s: the answer repeats the key", c.name)
			}
		}
	}

	req := b.request()
	req.Home.InterfaceIDs = lan1
	view, err := b.uc.PlanSetup(ctx, req)
	if err != nil || len(view.Verdicts) != 0 || len(view.Ops) == 0 || view.VPN != nil {
		t.Errorf("a good request: %+v %v", view, err)
	}
	for _, word := range []string{" set ", "start", "stop", "reload"} {
		if strings.Contains(b.calls(), word) {
			t.Errorf("planning ran something (%s):\n%s", word, b.calls())
		}
	}
	for name := range b.ids {
		if b.row(name).Role != domain.RoleUnassigned {
			t.Errorf("planning gave %s a role", name)
		}
	}
	if m, _ := system.ReadMarker(b.deps.Paths); m != nil || b.run().Phase != domain.SetupIdle {
		t.Error("planning started something")
	}
	if all, _ := b.deps.VPNRepo.List(ctx); len(all) != 0 {
		t.Error("planning stored a VPN")
	}
}

// Many homes have two boxes on 192.168.1.x, and each line has its own routes.
func TestPlanSetup_TwoLinesOnOneNetwork(t *testing.T) {
	b := newSetupBox(t)
	ask := func(address, gateway string) []domain.Verdict {
		t.Helper()
		req := b.request()
		req.Domestic.WAN = staticWAN(address, gateway)
		view, err := b.uc.PlanSetup(context.Background(), req)
		if err != nil || len(view.Ops) == 0 {
			t.Fatalf("%s: %v %+v", address, err, view)
		}
		return view.Verdicts
	}
	vs := ask("100.64.0.9/24", "100.64.0.1")
	if len(vs) != 1 || vs[0].Level != domain.LevelWarn || vs[0].Field != "domestic.wan.static_address" ||
		vs[0].Message != "Starlink is on 100.64.0.x too. That's fine if your provider gave you this address." {
		t.Errorf("a network only the other line has: %+v", vs)
	}
	for i, a := range b.be.AddrList {
		if a.IfName == "star0" {
			b.be.AddrList[i].CIDR = "192.168.1.69/24"
		}
	}
	if vs := ask("192.168.1.34/24", "192.168.1.1"); len(vs) != 0 {
		t.Errorf("both lines have this network right now: %+v", vs)
	}
}

// A dish in the home network hands out its own internet past this router, so
// nothing here could keep it in the VPN.
func TestPlanSetup_AHomePortWithInternetOnIt(t *testing.T) {
	b := keptHome(t)
	ctx := context.Background()
	verdict := func(change func(*domain.SetupRequest)) string {
		t.Helper()
		req := b.request()
		change(&req)
		view, err := b.uc.PlanSetup(ctx, req)
		if err != nil {
			t.Fatal(err)
		}
		for _, v := range view.Verdicts {
			if v.Field == "home.interface_ids" {
				return v.Rule + " " + string(v.Level) + ": " + v.Message
			}
		}
		return ""
	}
	same := func(*domain.SetupRequest) {}
	port := func(name string) *system.LinkState { return &b.lines.Lines[name].State }
	*port("lan1") = system.LinkState{Carrier: true, Changes: 3}
	looked := func(f lineFacts) {
		b.uc.detect.lastPoll = time.Now()
		b.uc.detect.checks = map[uint]portCheck{b.ids["lan1"]: {checked: true, facts: f, changes: 3}}
	}

	if got := verdict(same); got != "" {
		t.Errorf("a port nobody looked at: %s", got)
	}
	looked(lineFacts{Dish: true})
	if got := verdict(same); !strings.HasPrefix(got, "setup_home_starlink reject: Starlink is plugged into lan1.") {
		t.Errorf("a dish: %q", got)
	}
	port("lan1").Changes = 5
	if got := verdict(same); got != "" {
		t.Errorf("another cable since: %s", got)
	}
	port("lan1").Changes = 3
	looked(lineFacts{Public: netip.MustParseAddr("5.22.0.9"), Domestic: true})
	if got := verdict(same); !strings.HasPrefix(got, "setup_home_internet warn: lan1 is plugged into") {
		t.Errorf("another router: %q", got)
	}
	looked(lineFacts{})
	if got := verdict(same); got != "" {
		t.Errorf("a computer: %s", got)
	}

	// The line that carries Starlink today, without a search.
	b.uc.detect.checks = nil
	b.uc.lastEffective = map[string]bool{"star0": true}
	noStarlink := func(r *domain.SetupRequest) {
		r.Setup, r.Starlink = domain.SetupDomesticOnly, nil
		r.Home.InterfaceIDs = append(r.Home.InterfaceIDs, b.ids["star0"])
	}
	port("star0").Carrier = true
	if got := verdict(noStarlink); !strings.HasPrefix(got, "setup_home_starlink reject: Starlink is plugged into star0.") {
		t.Errorf("today's Starlink line: %q", got)
	}
	port("star0").Carrier = false
	if got := verdict(noStarlink); got != "" {
		t.Errorf("unplugged: %s", got)
	}
}

func TestPlanSetup_NamesThePastedVPN(t *testing.T) {
	b := newSetupBox(t)
	req := b.request()
	req.VPN = domain.SetupVPN{Source: domain.VPNSourceOwn, Text: ownVPN("own.example.net:51820"), Name: " Office "}
	view, err := b.uc.PlanSetup(context.Background(), req)
	if err != nil || domain.Rejected(view.Verdicts) || view.VPN == nil || *view.VPN != (SetupVPNPreview{Name: "Office", Server: "own.example.net"}) {
		t.Fatalf("view = %+v %v", view, err)
	}
	if text, _ := json.Marshal(view); strings.Contains(string(text), tPriv) || strings.Contains(string(text), homePSK) {
		t.Errorf("the plan repeats a secret: %s", text)
	}
}

func TestSetup_NoHomeNetworkNeedsAYes(t *testing.T) {
	b := newSetupBox(t)
	req := b.request()
	req.Home.InterfaceIDs, req.Wifi, req.Caller = nil, nil, onLine
	vs, run, err := b.uc.ApplySetup(context.Background(), req)
	if err != nil || run != nil || len(vs) == 0 || vs[0].Level != domain.LevelConfirm || vs[0].Field != "home.interface_ids" {
		t.Fatalf("%+v %+v %v", vs, run, err)
	}
	req.Confirmed = true
	b.apply(req)
	r := b.until("waiting", inPhase(domain.SetupWaiting))
	if stepOf(r, domain.StepHome).ID != "" || stepOf(r, domain.StepWifi).ID != "" {
		t.Errorf("steps for what isn't there: %+v", r.Steps)
	}
	if want := []string{"https://192.168.1.34:9761/secret"}; !slices.Equal(r.PanelURLs, want) {
		t.Errorf("urls = %v", r.PanelURLs)
	}
}

var sayHome = domain.Verdict{Rule: "setup_vpn_server", Level: domain.LevelConfirm, Field: "home",
	Message: "After this the panel opens only from home. Connect to the home network to go on."}

func TestPlanSetup_WhereThePanelOpensAfterwards(t *testing.T) {
	b := newSetupBox(t)
	b.be.AddrList = append(b.be.AddrList, system.Addr{IfName: "nasnet-wg0", CIDR: "10.9.0.77/32"},
		system.Addr{IfName: "lan1", CIDR: "172.20.0.1/24"})
	const home, here = "https://10.77.0.1:9761/secret", "https://192.168.1.34:9761/secret"
	const noHome = "over the home internet line, and there is no home network"
	for _, c := range []struct {
		name    string
		change  func(*domain.SetupRequest)
		changes bool
		urls    []string
		warns   string
	}{
		{"at home", func(r *domain.SetupRequest) { r.Caller = atHome }, false, []string{home}, ""},
		{"at home, to the line's address", func(r *domain.SetupRequest) { r.Caller.Peer = "172.20.0.9" }, false, []string{home, here}, ""},
		{"over the home internet line", func(*domain.SetupRequest) {}, true, []string{home}, ""},
		{noHome, func(r *domain.SetupRequest) {
			r.Home.InterfaceIDs, r.Wifi = nil, nil
		}, false, []string{here}, ""},
		{"over the home internet line, to the home address", func(r *domain.SetupRequest) { r.Caller.Local = atHome.Local }, true, []string{home}, ""},
		{"over a proxy on the modem's side", func(r *domain.SetupRequest) {
			r.Caller.Peer, r.Caller.Host = "192.168.1.50", "panel.example.com"
		}, true, []string{home}, ""},
		{"over the VPN", func(r *domain.SetupRequest) {
			r.Caller = domain.Caller{Peer: "10.9.0.1", Local: "10.9.0.77", Host: "10.9.0.77:9761"}
		}, true, []string{home}, ""},
		{"over the port that becomes the home network", func(r *domain.SetupRequest) {
			r.Domestic.InterfaceID, r.Home.InterfaceIDs = b.ids["lan1"], []uint{b.ids["home0"]}
		}, true, []string{home}, ""},
		{"through a tunnel to this router", func(r *domain.SetupRequest) {
			r.Caller = domain.Caller{Peer: "127.0.0.1", Local: "127.0.0.1", Host: "panel.example.com"}
		}, false, []string{home, "https://panel.example.com/secret"}, ""},
		{"the line gets another fixed address", func(r *domain.SetupRequest) { r.Domestic.WAN = staticWAN("192.168.1.40/24", "192.168.1.1") }, true, []string{home}, ""},
		{"the line keeps its address, fixed", func(r *domain.SetupRequest) { r.Domestic.WAN = staticWAN("192.168.1.34/24", "192.168.1.1") }, true, []string{home}, ""},
		{"over a port that becomes Starlink", func(r *domain.SetupRequest) {
			r.Domestic.InterfaceID, r.Starlink.InterfaceID = b.ids["star0"], b.ids["home0"]
		}, true, []string{home}, ""},
		{"over a port that gets no job", func(r *domain.SetupRequest) { r.Setup, r.Domestic = domain.SetupStarlinkOnly, nil }, true, []string{home}, "home0, which gets no job"},
	} {
		req := b.request()
		req.Caller = onLine
		c.change(&req)
		view, err := b.uc.PlanSetup(context.Background(), req)
		if err != nil || domain.Rejected(view.Verdicts) {
			t.Errorf("%s: refused: %+v %v", c.name, view, err)
			continue
		}
		if view.AddressChanges != c.changes || !slices.Equal(view.PanelURLs, c.urls) {
			t.Errorf("%s: changes %v urls %v, want %v %v", c.name, view.AddressChanges, view.PanelURLs, c.changes, c.urls)
		}
		warned := slices.ContainsFunc(view.Verdicts, func(v domain.Verdict) bool { return strings.Contains(v.Message, "Your browser") })
		if warned != (c.warns != "") {
			t.Errorf("%s: verdicts %+v", c.name, view.Verdicts)
		}
		if slices.ContainsFunc(view.Verdicts, func(v domain.Verdict) bool { return v.Level == domain.LevelConfirm }) != (c.name == noHome) {
			t.Errorf("%s: asked for a yes: %+v", c.name, view.Verdicts)
		}
	}

	// With the input firewall on, only the home internet line opens the panel.
	lan, _ := b.deps.LANRepo.Get(context.Background())
	lan.InputFirewall = true
	if err := b.deps.LANRepo.Save(context.Background(), lan); err != nil {
		t.Fatal(err)
	}
	req := b.request()
	req.Domestic.InterfaceID, req.Starlink.InterfaceID, req.Caller = b.ids["star0"], b.ids["home0"], onLine
	view, err := b.uc.PlanSetup(context.Background(), req)
	if err != nil || !view.AddressChanges || !slices.Equal(view.PanelURLs, []string{home}) {
		t.Errorf("behind the input firewall: %+v %v", view, err)
	}
}

func TestDHCPRangeFor(t *testing.T) {
	for cidr, want := range map[string]string{
		"10.77.0.1/24":   "10.77.0.100-10.77.0.200",
		"10.77.0.120/24": "10.77.0.121-10.77.0.200",
		"10.77.0.180/24": "10.77.0.100-10.77.0.179",
		"10.77.0.1/26":   "10.77.0.2-10.77.0.62",
		"10.77.0.62/26":  "10.77.0.1-10.77.0.61",
		"10.0.0.1/16":    "10.0.0.100-10.0.0.200",
	} {
		low, high := dhcpRangeFor(netip.MustParsePrefix(cidr))
		if got := low.String() + "-" + high.String(); got != want {
			t.Errorf("%s: %s, want %s", cidr, got, want)
		}
	}
}
