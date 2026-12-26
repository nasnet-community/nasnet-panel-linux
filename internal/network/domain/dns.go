package domain

import (
	"errors"
	"fmt"
	"net/netip"
	"net/url"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
)

// DNSGroup is which names a server is asked for.
type DNSGroup string

const (
	DNSForeign  DNSGroup = "foreign"
	DNSDomestic DNSGroup = "domestic"
)

// DomesticZones are the names asked on the home line: .ir and .ایران.
var DomesticZones = []string{"ir", "xn--mgba3a4f16a"}

// IsDomesticName follows the resolver's own split.
func IsDomesticName(name string) bool {
	name = strings.ToLower(strings.TrimSuffix(name, "."))
	return slices.ContainsFunc(DomesticZones, func(z string) bool {
		return name == z || strings.HasSuffix(name, "."+z)
	})
}

// MaxDNSServers per group. More would only make a silent home wait longer.
const MaxDNSServers = 4

// MaxDNSRecords keeps the resolver's file at a sane size.
const MaxDNSRecords = 500

// DNSSettings is the DNS page. Empty lists are Automatic: the VPN's own server
// and the lines' own servers.
type DNSSettings struct {
	ID     uint `gorm:"primarykey" json:"-"`
	NodeID uint `gorm:"uniqueIndex;not null;default:1" json:"-"`

	// Servers are kept as DNSServer.Spec writes them.
	Foreign  []string `gorm:"serializer:json;type:text" json:"foreign"`
	Domestic []string `gorm:"serializer:json;type:text" json:"domestic"`
	// Family puts the family servers in place of Foreign, which stays as it is.
	Family bool `gorm:"not null;default:false" json:"family"`
	// AdBlock is applied at once; the others go through the confirm.
	AdBlock bool `gorm:"not null;default:false" json:"ad_block"`

	CreatedAt time.Time `json:"-"`
	UpdatedAt time.Time `json:"-"`
}

// ForeignInUse is the list that is really asked.
func (s DNSSettings) ForeignInUse() []string {
	if s.Family {
		return FamilyDNSServers()
	}
	return s.Foreign
}

// DNSRecord is a name of the home's own. "*.nas.home" is the name with
// everything under it.
type DNSRecord struct {
	ID        uint      `gorm:"primarykey" json:"id"`
	NodeID    uint      `gorm:"index;not null;default:1" json:"-"`
	Name      string    `gorm:"uniqueIndex;not null" json:"name"`
	Address   string    `gorm:"not null" json:"address"`
	Enabled   bool      `gorm:"not null;default:true" json:"enabled"`
	CreatedAt time.Time `json:"-"`
	UpdatedAt time.Time `json:"-"`
}

// How a server is asked. DNSVPN is whatever the VPN brings along.
const (
	DNSPlain = "plain"
	DNSTLS   = "tls"
	DNSHTTPS = "https"
	DNSVPN   = "vpn"
)

// DNSServer is one server, taken apart.
type DNSServer struct {
	Kind string
	// Addr is set when the server was given by address.
	Addr netip.Addr
	Port int
	// Host is the certificate's name for the encrypted kinds.
	Host string
	Path string
}

// Known addresses save the lookup of a known server's name.
func (s DNSServer) Known() []string {
	if s.Addr.IsValid() {
		return []string{s.Addr.String()}
	}
	return slices.Clone(knownDNSHosts[s.Host])
}

// Spec is the one way to write this server down.
func (s DNSServer) Spec() string {
	host := s.Host
	switch s.Kind {
	case DNSVPN:
		return DNSVPN
	case DNSPlain:
		if s.Port == 53 {
			return s.Addr.String()
		}
		return netip.AddrPortFrom(s.Addr, uint16(s.Port)).String()
	case DNSTLS:
		if s.Port != 853 {
			host += ":" + strconv.Itoa(s.Port)
		}
		return "tls://" + host
	default:
		if s.Port != 443 {
			host += ":" + strconv.Itoa(s.Port)
		}
		return "https://" + host + s.Path
	}
}

var (
	ErrDNSServer = errors.New("Enter an IP address, tls://name or https://name/path.")

	hostLabel = regexp.MustCompile(`^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$`)
	nameLabel = regexp.MustCompile(`^[a-z0-9_]([a-z0-9_-]{0,61}[a-z0-9_])?$`)
	dnsPath   = regexp.MustCompile(`^/[A-Za-z0-9._~/-]{0,200}$`)
	allDigits = regexp.MustCompile(`^[0-9]+$`)
)

// ValidHostName takes a public host name in lower case.
func ValidHostName(s string) bool {
	labels := strings.Split(s, ".")
	return len(s) <= 253 && len(labels) >= 2 && !allDigits.MatchString(labels[len(labels)-1]) &&
		!slices.ContainsFunc(labels, func(l string) bool { return !hostLabel.MatchString(l) })
}

// ParseDNSServer reads what somebody typed. Everything it lets through is safe
// to write into a file of ours.
func ParseDNSServer(typed string, group DNSGroup) (DNSServer, error) {
	text := strings.TrimSpace(typed)
	if len(text) > 500 {
		return DNSServer{}, ErrDNSServer
	}
	if strings.EqualFold(text, DNSVPN) {
		if group != DNSForeign {
			return DNSServer{}, errors.New("The VPN's own server is only for foreign names.")
		}
		return DNSServer{Kind: DNSVPN}, nil
	}
	scheme, rest, found := strings.Cut(text, "://")
	if !found {
		return parsePlainDNS(text, group)
	}
	s := DNSServer{}
	switch strings.ToLower(scheme) {
	case "tls":
		s.Kind, s.Port = DNSTLS, 853
	case "https":
		s.Kind, s.Port = DNSHTTPS, 443
	default:
		return DNSServer{}, ErrDNSServer
	}
	// The way providers print it: https://dns.example/dns-query{?dns}
	rest = strings.TrimSuffix(rest, "{?dns}")
	u, err := url.Parse("https://" + rest)
	if err != nil || u.User != nil || u.RawQuery != "" || u.ForceQuery || u.Fragment != "" || strings.Contains(rest, "#") || u.RawPath != "" {
		return DNSServer{}, ErrDNSServer
	}
	s.Host = strings.ToLower(u.Hostname())
	if a, err := netip.ParseAddr(s.Host); err == nil {
		if err := checkDNSAddr(a, group); err != nil {
			return DNSServer{}, err
		}
		s.Addr = a
	} else if !ValidHostName(s.Host) {
		return DNSServer{}, ErrDNSServer
	}
	if p := u.Port(); p != "" {
		if s.Port, err = parsePort(p); err != nil {
			return DNSServer{}, err
		}
	} else if strings.HasSuffix(u.Host, ":") {
		return DNSServer{}, ErrDNSServer
	}
	switch {
	case s.Kind == DNSTLS && u.Path != "" && u.Path != "/":
		return DNSServer{}, ErrDNSServer
	case s.Kind == DNSTLS:
	case u.Path == "" || u.Path == "/":
		s.Path = "/dns-query" // what everybody uses
	case !dnsPath.MatchString(u.Path):
		return DNSServer{}, ErrDNSServer
	default:
		s.Path = u.Path
	}
	return s, nil
}

func parsePlainDNS(text string, group DNSGroup) (DNSServer, error) {
	s := DNSServer{Kind: DNSPlain, Port: 53}
	host, port, hasPort := strings.Cut(text, ":")
	a, err := netip.ParseAddr(host)
	if err != nil || !a.Is4() {
		return DNSServer{}, ErrDNSServer
	}
	if hasPort {
		if s.Port, err = parsePort(port); err != nil {
			return DNSServer{}, err
		}
	}
	s.Addr = a
	return s, checkDNSAddr(a, group)
}

func parsePort(p string) (int, error) {
	n, err := strconv.Atoi(p)
	if err != nil || n < 1 || n > 65535 || !allDigits.MatchString(p) {
		return 0, errors.New("A port is a number from 1 to 65535.")
	}
	return n, nil
}

// A private address for foreign names could be the modem on the home line. A
// provider at home may well have one for its own names.
func checkDNSAddr(a netip.Addr, group DNSGroup) error {
	if !ValidWANIPv4(a.String()) {
		return fmt.Errorf("%s can't be a DNS server.", a)
	}
	if group == DNSForeign && (a.IsPrivate() || cgnat.Contains(a)) {
		return fmt.Errorf("%s is a private address, so it can't answer foreign names.", a)
	}
	return nil
}

var cgnat = netip.MustParsePrefix("100.64.0.0/10")

// ParseDNSServers checks one list and writes every entry the one way.
func ParseDNSServers(typed []string, group DNSGroup, home netip.Prefix) ([]string, error) {
	if len(typed) > MaxDNSServers {
		return nil, fmt.Errorf("Choose at most %d servers.", MaxDNSServers)
	}
	out := make([]string, 0, len(typed))
	for _, t := range typed {
		s, err := ParseDNSServer(t, group)
		if err != nil {
			return nil, err
		}
		if s.Addr.IsValid() && home.IsValid() && home.Masked().Contains(s.Addr) {
			return nil, fmt.Errorf("%s is inside the home network, so it can't be a DNS server here.", s.Addr)
		}
		spec := s.Spec()
		if slices.Contains(out, spec) {
			return nil, fmt.Errorf("%s is in the list twice.", spec)
		}
		out = append(out, spec)
	}
	return out, nil
}

// Clean checks a record and writes it the one way.
func (r *DNSRecord) Clean() error {
	r.Name = strings.ToLower(strings.TrimSuffix(strings.TrimSpace(r.Name), "."))
	name := strings.TrimPrefix(r.Name, "*.")
	if name == "" || len(name) > 253 || slices.ContainsFunc(strings.Split(name, "."),
		func(l string) bool { return !nameLabel.MatchString(l) }) {
		return errors.New("Enter a name like nas.home or *.nas.home.")
	}
	if _, err := netip.ParseAddr(name); err == nil || allDigits.MatchString(name) {
		return errors.New("Enter a name like nas.home or *.nas.home.")
	}
	a, err := netip.ParseAddr(strings.TrimSpace(r.Address))
	// 0.0.0.0 is the usual way to switch a name off.
	if err != nil || !a.Is4() || (!a.IsUnspecified() && !ValidWANIPv4(a.String())) {
		return errors.New("Enter an IPv4 address like 10.77.0.20.")
	}
	r.Address = a.String()
	return nil
}
