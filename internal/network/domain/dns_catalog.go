package domain

import "slices"

// DNSProvider is one entry of the list to choose from.
type DNSProvider struct {
	ID    string   `json:"id"`
	Name  string   `json:"name"`
	Group DNSGroup `json:"group"`
	// Servers by how they are asked, best first.
	Servers map[string][]string `json:"servers"`
	// Family marks servers that leave out adult sites and malware.
	Family bool `json:"family,omitempty"`
}

func foreignDNS(id, name string, plain []string, encrypted ...string) DNSProvider {
	p := DNSProvider{ID: id, Name: name, Group: DNSForeign, Servers: map[string][]string{DNSPlain: plain}}
	for _, spec := range encrypted {
		if s, err := ParseDNSServer(spec, DNSForeign); err == nil {
			p.Servers[s.Kind] = append(p.Servers[s.Kind], spec)
		}
	}
	return p
}

func domesticDNS(id, name string, plain ...string) DNSProvider {
	return DNSProvider{ID: id, Name: name, Group: DNSDomestic, Servers: map[string][]string{DNSPlain: plain}}
}

func family(p DNSProvider) DNSProvider { p.Family = true; return p }

var dnsProviders = []DNSProvider{
	foreignDNS("quad9", "Quad9", []string{"9.9.9.9", "149.112.112.112"},
		"https://dns.quad9.net/dns-query", "tls://dns.quad9.net"),
	foreignDNS("cloudflare", "Cloudflare", []string{"1.1.1.1", "1.0.0.1"},
		"https://cloudflare-dns.com/dns-query", "tls://one.one.one.one"),
	foreignDNS("google", "Google", []string{"8.8.8.8", "8.8.4.4"},
		"https://dns.google/dns-query", "tls://dns.google"),
	foreignDNS("opendns", "OpenDNS", []string{"208.67.222.222", "208.67.220.220"},
		"https://dns.opendns.com/dns-query", "tls://dns.opendns.com"),
	foreignDNS("adguard", "AdGuard DNS", []string{"94.140.14.14", "94.140.15.15"},
		"https://dns.adguard-dns.com/dns-query", "tls://dns.adguard-dns.com"),
	family(foreignDNS("cloudflare-family", "Cloudflare Family", []string{"1.1.1.3", "1.0.0.3"},
		"https://family.cloudflare-dns.com/dns-query", "tls://family.cloudflare-dns.com")),
	family(foreignDNS("familyshield", "OpenDNS FamilyShield", []string{"208.67.222.123", "208.67.220.123"},
		"https://familyshield.opendns.com/dns-query")),
	foreignDNS("level3", "Level3", []string{"4.2.2.1", "4.2.2.2", "4.2.2.3", "4.2.2.4"}),
	foreignDNS("verisign", "Verisign", []string{"64.6.64.6", "64.6.65.6"}),
	foreignDNS("dnswatch", "DNS.Watch", []string{"84.200.69.80", "84.200.70.40"}),
	foreignDNS("comodo", "Comodo Secure DNS", []string{"8.26.56.26", "8.20.247.20"}),

	domesticDNS("itc", "ITC", "217.218.127.127", "217.218.155.155"),
	domesticDNS("shecan", "Shecan", "178.22.122.100", "185.51.200.2"),
	domesticDNS("electro", "Electro", "78.157.42.100", "78.157.42.101"),
	domesticDNS("begzar", "Begzar", "185.55.226.26"),
	domesticDNS("tci", "Telecommunication Company of Iran", "2.185.239.133", "2.185.239.134", "2.185.239.136",
		"2.185.239.137", "2.185.239.138", "2.185.239.139", "85.185.85.6", "217.219.132.88"),
	domesticDNS("iti", "Iran Information Technology Company", "2.189.44.44"),
	domesticDNS("iranet", "IPM / IRANET", "194.225.152.10"),
	domesticDNS("tums", "Tehran University of Medical Sciences", "194.225.62.80"),
	domesticDNS("parvaz", "Parvaz System", "185.161.112.33", "185.161.112.34"),
	domesticDNS("mobinhost", "Mobinhost", "185.53.143.3"),
	domesticDNS("kish", "Kish Cell Pars", "91.245.229.1"),
	domesticDNS("andishe", "Andishe Sabz Khazar", "89.144.144.144"),
	domesticDNS("emoney", "E-Money Net Developers 24", "5.145.112.38", "5.145.112.39"),
}

// Where the known encrypted servers live, so none of them has to be looked up.
var knownDNSHosts = map[string][]string{
	"dns.quad9.net":             {"9.9.9.9", "149.112.112.112"},
	"cloudflare-dns.com":        {"1.1.1.1", "1.0.0.1"},
	"one.one.one.one":           {"1.1.1.1", "1.0.0.1"},
	"dns.google":                {"8.8.8.8", "8.8.4.4"},
	"dns.opendns.com":           {"208.67.222.222", "208.67.220.220"},
	"dns.adguard-dns.com":       {"94.140.14.14", "94.140.15.15"},
	"family.cloudflare-dns.com": {"1.1.1.3", "1.0.0.3"},
	"familyshield.opendns.com":  {"208.67.222.123", "208.67.220.123"},
}

func DNSProviders() []DNSProvider { return slices.Clone(dnsProviders) }

// FamilyDNSServers are encrypted first: a VPN that answers plain DNS itself
// would switch the filter off and nobody would see it.
func FamilyDNSServers() []string {
	return []string{"https://family.cloudflare-dns.com/dns-query", "https://familyshield.opendns.com/dns-query",
		"1.1.1.3", "208.67.222.123"}
}
