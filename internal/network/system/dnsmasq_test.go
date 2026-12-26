package system

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func lanDNSConfig() DNSMasqConfig {
	return DNSMasqConfig{
		BridgeName: "lan0", ListenAddr: "10.77.0.1",
		RangeLow: "10.77.0.100", RangeHigh: "10.77.0.200", LeaseHours: 12,
		Domestic:       []DomesticServer{{Server: "217.218.127.127", IfName: "enp1s0"}},
		DomesticSuffix: "ir",
		Foreign:        []ForeignServer{{Server: "1.1.1.1", IfName: "enp2s0"}},
	}
}

// bind-interfaces binds 10.77.0.1:53 and nothing else, leaving resolved's stub
// alone — which is why DNSStubListener=no must never be set.
func TestRenderDNSMasq_BindsOnlyTheLANAddress(t *testing.T) {
	got := RenderDNSMasq(lanDNSConfig())
	for _, want := range []string{
		"interface=lan0",
		"bind-interfaces",
		"except-interface=lo",
		"listen-address=10.77.0.1",
	} {
		if !strings.Contains(got, want) {
			t.Errorf("missing %q in:\n%s", want, got)
		}
	}
	if strings.Contains(got, "DNSStubListener") {
		t.Error("dnsmasq config mentions DNSStubListener; that setting must never be used")
	}
}

func TestRenderDNSMasq_Guests(t *testing.T) {
	c := lanDNSConfig()
	home := RenderDNSMasq(c)
	c.Guest = &GuestDHCP{BridgeName: "nsguest0", Addr: "10.79.0.1", RangeLow: "10.79.0.100", RangeHigh: "10.79.0.200"}
	got := RenderDNSMasq(c)
	for _, want := range []string{"interface=nsguest0\nbind-dynamic\n", "dhcp-range=set:guest,10.79.0.100,10.79.0.200,12h\n",
		"dhcp-option=tag:guest,option:dns-server,10.79.0.1\n", "dhcp-ignore-names=tag:guest\n",
		"dhcp-range=10.77.0.100,10.77.0.200,12h\n", "dhcp-option=option:dns-server,10.77.0.1\n"} {
		if !strings.Contains(got, want) {
			t.Errorf("missing %q in:\n%s", want, got)
		}
	}
	// With bind-interfaces a guest bridge that isn't there yet would keep dnsmasq from starting
	if strings.Contains(got, "bind-interfaces") || strings.Contains(home, "guest") || strings.Contains(home, "bind-dynamic") {
		t.Errorf("home:\n%s\nwith guests:\n%s", home, got)
	}
}

func TestRenderDNSMasq_DHCPRange(t *testing.T) {
	got := RenderDNSMasq(lanDNSConfig())
	for _, want := range []string{
		"dhcp-range=10.77.0.100,10.77.0.200,12h",
		"dhcp-option=option:dns-server,10.77.0.1",
	} {
		if !strings.Contains(got, want) {
			t.Errorf("missing %q in:\n%s", want, got)
		}
	}
}

// @interface binds the query to that link: the socket hits the oif rules at pref
// 20/21 and leaves by that uplink. That is what makes the split real.
func TestRenderDNSMasq_SplitDNSIsPerInterface(t *testing.T) {
	got := RenderDNSMasq(lanDNSConfig())
	for _, want := range []string{
		"server=/ir/217.218.127.127@enp1s0",
		"server=1.1.1.1@enp2s0",
	} {
		if !strings.Contains(got, want) {
			t.Errorf("missing %q in:\n%s", want, got)
		}
	}
	// The suffix-scoped server must precede the default, or the default wins.
	if strings.Index(got, "server=/ir/") > strings.Index(got, "server=1.1.1.1") {
		t.Error("the default server precedes the suffix-scoped one")
	}
}

// Asked together, a silent server costs a device nothing.
func TestRenderDNSMasq_AsksAllServersOnlyWhenTold(t *testing.T) {
	c := lanDNSConfig()
	if strings.Contains(RenderDNSMasq(c), "all-servers") {
		t.Error("asks them all without being told")
	}
	c.AskAll = true
	if !strings.Contains(RenderDNSMasq(c), "\nall-servers\n") {
		t.Error("doesn't ask them all")
	}
}

// Without no-resolv, foreign names leak to the domestic resolver.
func TestRenderDNSMasq_NeverFallsBackToResolvConf(t *testing.T) {
	withTunnel := RenderDNSMasq(lanDNSConfig())
	if !strings.Contains(withTunnel, "no-resolv") {
		t.Errorf("missing no-resolv in:\n%s", withTunnel)
	}

	c := lanDNSConfig()
	c.Foreign = nil
	noTunnel := RenderDNSMasq(c)
	if !strings.Contains(noTunnel, "no-resolv") {
		t.Errorf("with no tunnel, foreign lookups fall back to the system resolver:\n%s", noTunnel)
	}
	if strings.Contains(noTunnel, "\nserver=1.1.1.1") {
		t.Errorf("a foreign server was rendered with no tunnel to carry it:\n%s", noTunnel)
	}
}

// Emitted only when the caller feature-detected support, so the config still
// degrades cleanly on a build without it.
func TestRenderDNSMasq_NftsetOnlyWhenEnabled(t *testing.T) {
	off := RenderDNSMasq(lanDNSConfig())
	if strings.Contains(off, "nftset") {
		t.Errorf("emitted nftset without support being detected:\n%s", off)
	}

	c := lanDNSConfig()
	c.NftSetSupported = true
	c.DomainSets = []DomainSet{
		{Suffix: "ir", V4Set: "ir_dom_v4", V6Set: "ir_dom_v6"},
	}
	on := RenderDNSMasq(c)
	for _, want := range []string{
		"nftset=/ir/inet#nasnet#ir_dom_v4",
		"nftset=/ir/6#inet#nasnet#ir_dom_v6",
	} {
		if !strings.Contains(on, want) {
			t.Errorf("missing %q in:\n%s", want, on)
		}
	}
}

// Dropped silently, not an error: the geoip sets still cover the traffic.
func TestRenderDNSMasq_DomainSetsIgnoredWithoutSupport(t *testing.T) {
	c := lanDNSConfig()
	c.NftSetSupported = false
	c.DomainSets = []DomainSet{{Suffix: "ir", V4Set: "ir_dom_v4"}}
	if strings.Contains(RenderDNSMasq(c), "nftset") {
		t.Error("domain sets leaked into a config for a build with no nftset support")
	}
}

// Feature-detect, never version-sniff.
func TestNftSetSupported_FeatureDetects(t *testing.T) {
	if NftSetSupported(context.Background(), "/nonexistent/dnsmasq") {
		t.Error("NftSetSupported returned true for a missing binary")
	}
}

func TestRenderDNSMasq_MissingUplinkOmitsItsServer(t *testing.T) {
	c := lanDNSConfig()
	c.Domestic = nil
	got := RenderDNSMasq(c)
	if strings.Contains(got, "server=/ir/") {
		t.Errorf("emitted a domestic server with no domestic uplink:\n%s", got)
	}
	if !strings.Contains(got, "server=1.1.1.1@enp2s0") {
		t.Error("the foreign server disappeared")
	}
}

// Each ISP's resolver is reached over its own link; some refuse off-net queries.
func TestRenderDNSMasq_OneDomesticServerPerUplink(t *testing.T) {
	c := lanDNSConfig()
	c.Domestic = []DomesticServer{
		{Server: "217.218.127.127", IfName: "enp1s0"},
		{Server: "10.202.10.10", IfName: "enp4s0"},
	}
	got := RenderDNSMasq(c)
	for _, want := range []string{
		"server=/ir/217.218.127.127@enp1s0",
		"server=/ir/10.202.10.10@enp4s0",
	} {
		if !strings.Contains(got, want) {
			t.Errorf("missing %q in:\n%s", want, got)
		}
	}
	if strings.Index(got, "@enp4s0") > strings.Index(got, "server=1.1.1.1") {
		t.Error("a suffix-scoped server landed after the default")
	}
}

// A unit that exists but is not running serves nothing, so the two states have
// to be reported apart: one is "install the package", the other is "it died".
func TestDNSMasqStatus_SeparatesInstalledFromRunning(t *testing.T) {
	d := &DNSMasq{Bin: "/nonexistent/dnsmasq"}
	st := d.Status(context.Background())
	// With no systemctl (tests, containers) we cannot tell, and must not claim
	// the LAN is broken.
	if !st.Installed {
		t.Errorf("Status = %+v; an undetectable unit must not read as missing", st)
	}
}

// The device list reads the lease file, so the writer must name the same path
// the reader opens rather than relying on a distro default.
// One resolver line per pool member, each bound to its own tunnel, so a dead
// member's resolver just times out and dnsmasq shifts to a sibling.
func TestRenderDNSMasq_OneForeignServerPerTunnel(t *testing.T) {
	c := lanDNSConfig()
	c.Foreign = []ForeignServer{
		{Server: "10.64.0.1", IfName: "nasnet-wg0"},
		{Server: "1.1.1.1", IfName: "nasnet-wg1"},
	}
	out := RenderDNSMasq(c)
	for _, want := range []string{
		"server=10.64.0.1@nasnet-wg0\n",
		"server=1.1.1.1@nasnet-wg1\n",
	} {
		if !strings.Contains(out, want) {
			t.Errorf("missing %q in:\n%s", want, out)
		}
	}
}

func TestRenderDNSMasq_PinsTheLeaseFile(t *testing.T) {
	out := RenderDNSMasq(DNSMasqConfig{
		BridgeName: "lan0", ListenAddr: "10.77.0.1",
		RangeLow: "10.77.0.100", RangeHigh: "10.77.0.200",
	})
	if !strings.Contains(out, "dhcp-leasefile="+LeasePath) {
		t.Errorf("lease file not pinned:\n%s", out)
	}
}

func TestDNSMasq_DomesticNamesOverTheVPN(t *testing.T) {
	d := &DNSMasq{ConfPath: filepath.Join(t.TempDir(), "lan.conf"), Bin: "no-dnsmasq-here"}
	if _, ok := d.DomesticOverVPN(); ok {
		t.Error("an answer without a file")
	}
	c := lanDNSConfig()
	if err := d.Replace(context.Background(), c); !os.IsNotExist(err) {
		t.Errorf("made a file for a home network that is off: %v", err)
	}
	if err := d.Write(c); err != nil {
		t.Fatal(err)
	}
	for _, want := range []bool{true, false} {
		c.DomesticOverVPN = want
		if err := d.Replace(context.Background(), c); err != nil {
			t.Fatal(err)
		}
		b, _ := os.ReadFile(d.ConfPath)
		if over, ok := d.DomesticOverVPN(); !ok || over != want || strings.Contains(string(b), "server=/ir/") == want {
			t.Errorf("want %v, the file says %v:\n%s", want, over, b)
		}
	}
}
