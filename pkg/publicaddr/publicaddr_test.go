package publicaddr

import (
	"net/netip"
	"testing"
)

func str(v string) func() string { return func() string { return v } }

func addr(v string) func() netip.Addr {
	return func() netip.Addr { a, _ := netip.ParseAddr(v); return a }
}

func TestForOrder(t *testing.T) {
	cases := []struct {
		name  string
		src   Source
		today string
		want  string
	}{
		{"the setting wins", Source{Setting: str("vpn.example.com"), Local: addr("203.0.113.9")}, "198.51.100.4", "vpn.example.com"},
		{"a public address stays", Source{Local: addr("203.0.113.9"), Lookup: str("203.0.113.8")}, "198.51.100.4", "198.51.100.4"},
		{"a domain stays", Source{Local: addr("203.0.113.9")}, "vpn.example.com", "vpn.example.com"},
		{"loopback becomes the interface address", Source{Local: addr("203.0.113.9"), Lookup: str("203.0.113.8")}, "127.0.0.1", "203.0.113.9"},
		{"a private interface doesn't count", Source{Local: addr("10.0.0.4"), Lookup: str("203.0.113.8")}, "127.0.0.1", "203.0.113.8"},
		{"a private address stays", Source{Local: addr("203.0.113.9"), Lookup: str("203.0.113.8")}, "192.168.1.9", "192.168.1.9"},
		{"a LAN name stays", Source{Lookup: str("203.0.113.8")}, "nas.lan", "nas.lan"},
		{"nothing at all gets the looked-up address", Source{Lookup: str("203.0.113.8")}, "", "203.0.113.8"},
		{"the panel's own IP beats the lookup", Source{BaseURL: "http://203.0.113.7:9761", Lookup: str("203.0.113.8")}, "127.0.0.1", "203.0.113.7"},
		{"a panel domain comes last", Source{BaseURL: "https://panel.example.com", Lookup: str("203.0.113.8")}, "127.0.0.1", "203.0.113.8"},
		{"a panel domain beats nothing", Source{BaseURL: "https://panel.example.com:9761"}, "127.0.0.1", "panel.example.com"},
		{"a LAN panel address beats loopback", Source{BaseURL: "http://192.168.1.9:9761"}, "127.0.0.1", "192.168.1.9"},
		{"a private lookup is never handed out", Source{Lookup: str("10.1.1.1")}, "127.0.0.1", "127.0.0.1"},
		{"CGNAT isn't public", Source{Lookup: str("100.64.3.3")}, "127.0.0.1", "127.0.0.1"},
		{"nothing known keeps today's", Source{}, "127.0.0.1", "127.0.0.1"},
		{"a router keeps its line", Source{Router: true, Local: addr("203.0.113.9"), Lookup: str("203.0.113.8"), BaseURL: "http://203.0.113.7"}, "127.0.0.1", "127.0.0.1"},
		{"a router follows the setting", Source{Router: true, Setting: str("home.example.com")}, "127.0.0.1", "home.example.com"},
		{"a loopback setting is ignored", Source{Setting: str("127.0.0.1"), Lookup: str("203.0.113.8")}, "127.0.0.1", "203.0.113.8"},
		{"a broken setting is ignored", Source{Setting: str("https://vpn example"), Lookup: str("203.0.113.8")}, "127.0.0.1", "203.0.113.8"},
	}
	for _, c := range cases {
		if got := c.src.For(c.today); got != c.want {
			t.Errorf("%s: got %q, want %q", c.name, got, c.want)
		}
	}
}

func TestForWithoutSource(t *testing.T) {
	Use(nil)
	if got := For("127.0.0.1"); got != "127.0.0.1" {
		t.Fatalf("got %q", got)
	}
}

func TestBaseURL(t *testing.T) {
	Use(&Source{Lookup: str("203.0.113.8")})
	defer Use(nil)
	for in, want := range map[string]string{
		"http://127.0.0.1:9761":     "http://203.0.113.8:9761",
		"https://localhost/x":       "https://203.0.113.8/x",
		"https://panel.example.com": "https://panel.example.com",
		"http://192.168.1.9:9761":   "http://192.168.1.9:9761",
		"":                          "",
	} {
		if got := BaseURL(in); got != want {
			t.Errorf("BaseURL(%q) = %q, want %q", in, got, want)
		}
	}
	Use(&Source{Setting: str("vpn.example.com")})
	for in, want := range map[string]string{
		"https://203.0.113.8:9761":  "https://vpn.example.com:9761",
		"https://panel.example.com": "https://panel.example.com",
		"http://192.168.1.9:9761":   "http://vpn.example.com:9761",
	} {
		if got := BaseURL(in); got != want {
			t.Errorf("with a domain saved, BaseURL(%q) = %q, want %q", in, got, want)
		}
	}
	Use(&Source{Setting: str("203.0.113.24")})
	if got := BaseURL("http://192.168.1.9:9761/x"); got != "http://203.0.113.24:9761/x" {
		t.Errorf("an address picked later was ignored: %q", got)
	}
	Use(&Source{Router: true, Setting: str("home.example.com")})
	if got := BaseURL("https://10.77.0.1:9761"); got != "https://10.77.0.1:9761" {
		t.Errorf("a router's panel moved to %q", got)
	}
	Use(nil)
	if got := BaseURL("http://127.0.0.1:9761"); got != "http://127.0.0.1:9761" {
		t.Errorf("without a source: %q", got)
	}
}

func TestCleanAndNames(t *testing.T) {
	for in, want := range map[string]string{
		" VPN.Example.com. ": "vpn.example.com",
		"203.0.113.9":        "203.0.113.9",
		"[2001:db8::1]":      "2001:db8::1",
		"localhost":          "",
		"0.0.0.0":            "",
		"-bad.example.com":   "",
		"a b":                "",
	} {
		if got := Clean(in); got != want {
			t.Errorf("Clean(%q) = %q, want %q", in, got, want)
		}
	}
	for in, want := range map[string]bool{
		"vpn.example.com": true, "router.lan": false, "panel": false, "nas.home.arpa": false, "10.0.0.1": false,
	} {
		if got := IsPublicName(in); got != want {
			t.Errorf("IsPublicName(%q) = %v", in, got)
		}
	}
	for in, want := range map[string]string{
		"https://panel.example.com:9761/x": "panel.example.com",
		"203.0.113.9:80":                   "203.0.113.9",
		"":                                 "",
	} {
		if got := HostOf(in); got != want {
			t.Errorf("HostOf(%q) = %q, want %q", in, got, want)
		}
	}
}
