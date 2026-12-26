package domain

import (
	"net/netip"
	"strings"
	"testing"
)

func TestParseDNSServer(t *testing.T) {
	for _, c := range []struct{ in, foreign, domestic string }{
		{"9.9.9.9", "9.9.9.9", "9.9.9.9"},
		{" 9.9.9.9 ", "9.9.9.9", "9.9.9.9"},
		{"9.9.9.9:53", "9.9.9.9", "9.9.9.9"},
		{"9.9.9.9:5353", "9.9.9.9:5353", "9.9.9.9:5353"},
		{"tls://DNS.Quad9.net", "tls://dns.quad9.net", "tls://dns.quad9.net"},
		{"tls://dns.quad9.net:8853", "tls://dns.quad9.net:8853", "tls://dns.quad9.net:8853"},
		{"tls://1.1.1.1", "tls://1.1.1.1", "tls://1.1.1.1"},
		{"https://dns.google", "https://dns.google/dns-query", "https://dns.google/dns-query"},
		{"https://dns.google/dns-query{?dns}", "https://dns.google/dns-query", "https://dns.google/dns-query"},
		{"https://dns.nextdns.io/abc123", "https://dns.nextdns.io/abc123", "https://dns.nextdns.io/abc123"},
		{"https://dns.example.com:8443/q", "https://dns.example.com:8443/q", "https://dns.example.com:8443/q"},
		{"vpn", "vpn", ""},
		// A provider's own server can sit on a private address; a foreign one can't.
		{"10.202.10.10", "", "10.202.10.10"},
		{"100.64.1.1", "", "100.64.1.1"},

		{"", "", ""}, {"dns.google", "", ""}, {"9.9.9", "", ""}, {"9.9.9.9.", "", ""},
		{"9.9.9.9:0", "", ""}, {"9.9.9.9:70000", "", ""}, {"9.9.9.9:", "", ""}, {"9.9.9.9:+53", "", ""},
		{"127.0.0.1", "", ""}, {"0.0.0.0", "", ""}, {"224.0.0.1", "", ""}, {"255.255.255.255", "", ""},
		{"169.254.1.1", "", ""}, {"2620:fe::fe", "", ""}, {"[2620:fe::fe]:53", "", ""},
		{"9.9.9.9@eth0", "", ""}, {"9.9.9.9#5353", "", ""}, {"9.9.9.9\nserver=1.1.1.1", "", ""},
		{"udp://9.9.9.9", "", ""}, {"http://dns.google/dns-query", "", ""}, {"tls://", "", ""},
		{"tls://localhost", "", ""}, {"tls://127.0.0.1", "", ""}, {"tls://dns.google/x", "", ""},
		{"tls://dns.google:", "", ""}, {"https://user@dns.google/dns-query", "", ""},
		{"https://dns.google/dns-query?x=1", "", ""}, {"https://dns.google/a#b", "", ""},
		{"https://dns.google/a b", "", ""}, {"https://dns.google/%0aserver", "", ""},
		{"https://dns.google/a\nserver=1.1.1.1", "", ""}, {"https://dns..google/", "", ""},
		{"https://-dns.google/", "", ""}, {"https://dns_1.google/", "", ""}, {"https://1.2.3/", "", ""},
		{"https://dns.google/" + strings.Repeat("a", 600), "", ""},
	} {
		for group, want := range map[DNSGroup]string{DNSForeign: c.foreign, DNSDomestic: c.domestic} {
			s, err := ParseDNSServer(c.in, group)
			switch {
			case want == "" && err == nil:
				t.Errorf("%s %q passes as %q", group, c.in, s.Spec())
			case want != "" && (err != nil || s.Spec() != want):
				t.Errorf("%s %q = %q, %v; want %q", group, c.in, s.Spec(), err, want)
			case want != "":
				again, err := ParseDNSServer(s.Spec(), group)
				if err != nil || again != s {
					t.Errorf("%q reads back as %+v, %v", s.Spec(), again, err)
				}
			}
		}
	}
}

func TestParseDNSServers_TheListAsAWhole(t *testing.T) {
	home := netip.MustParsePrefix("10.77.0.1/24")
	for name, list := range map[string][]string{
		"twice": {"9.9.9.9", "9.9.9.9:53"}, "too many": {"1.1.1.1", "1.0.0.1", "8.8.8.8", "8.8.4.4", "9.9.9.9"},
		"the router": {"10.77.0.1"}, "a device at home": {"10.77.0.9"},
	} {
		if got, err := ParseDNSServers(list, DNSDomestic, home); err == nil {
			t.Errorf("%s passes: %v", name, got)
		}
	}
	if got, err := ParseDNSServers(nil, DNSForeign, home); err != nil || got == nil {
		t.Errorf("Automatic = %v, %v", got, err)
	}
}

func TestDNSCatalog_EveryEntryIsAServerWeWouldAccept(t *testing.T) {
	ids := map[string]bool{}
	for _, p := range DNSProviders() {
		if ids[p.ID] || p.Name == "" || len(p.Servers[DNSPlain]) == 0 {
			t.Errorf("entry %+v", p)
		}
		ids[p.ID] = true
		for kind, list := range p.Servers {
			for _, spec := range list {
				s, err := ParseDNSServer(spec, p.Group)
				if err != nil || s.Kind != kind || s.Spec() != spec {
					t.Errorf("%s %s: %+v %v", p.ID, spec, s, err)
				}
				if len(s.Known()) == 0 {
					t.Errorf("%s would have to be looked up first", spec)
				}
			}
		}
	}
	for _, spec := range FamilyDNSServers() {
		if _, err := ParseDNSServer(spec, DNSForeign); err != nil {
			t.Errorf("family %s: %v", spec, err)
		}
	}
}

func TestIsDomesticName(t *testing.T) {
	for name, want := range map[string]bool{"nic.ir": true, "NIC.IR.": true, "ir": true, "x.xn--mgba3a4f16a": true,
		"example.com": false, "fakeir": false, "ir.example.com": false, "": false} {
		if IsDomesticName(name) != want {
			t.Errorf("%q = %v", name, !want)
		}
	}
}

func FuzzParseDNSServer(f *testing.F) {
	for _, s := range []string{"9.9.9.9", "tls://a.b", "https://a.b/c", "vpn", "https://a.b:1/%2f"} {
		f.Add(s)
	}
	f.Fuzz(func(t *testing.T, in string) {
		s, err := ParseDNSServer(in, DNSForeign)
		if err != nil {
			return
		}
		spec := s.Spec()
		if strings.ContainsAny(spec, "\n\r\t \"'\\#,;=@") {
			t.Fatalf("%q -> %q", in, spec)
		}
		if again, err := ParseDNSServer(spec, DNSForeign); err != nil || again != s {
			t.Fatalf("%q -> %q -> %+v, %v", in, spec, again, err)
		}
	})
}

func FuzzDNSRecord(f *testing.F) {
	f.Add("*.nas.home", "10.0.0.1")
	f.Fuzz(func(t *testing.T, name, addr string) {
		r := DNSRecord{Name: name, Address: addr}
		if r.Clean() == nil && strings.ContainsAny(strings.TrimPrefix(r.Name, "*.")+r.Address, "\n\r\t /,#=*") {
			t.Fatalf("%q %q -> %+v", name, addr, r)
		}
	})
}
