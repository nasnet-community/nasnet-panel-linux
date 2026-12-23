// Package publicaddr answers which address a link should carry for this server.
package publicaddr

import (
	"net"
	"net/netip"
	"net/url"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

// Source is where the answer comes from. Every field may be left out.
type Source struct {
	// Router keeps the line's own address: a router's outside address moves.
	Router  bool
	Setting func() string // the public_address setting
	Lookup  func() string // what an outside service last saw us on
	Local   func() netip.Addr
	BaseURL string
}

var current atomic.Pointer[Source]

// Use sets the source every link maker asks. nil goes back to plain addresses.
func Use(s *Source) { current.Store(s) }

// For is the one rule for every kind of link. today is what the link would have
// carried without it: the address somebody gave this server, or loopback.
func For(today string) string {
	s := current.Load()
	if s == nil {
		return today
	}
	return s.For(today)
}

// For is the order: the setting, an address set by hand, then what we can find
// out. A private one set by hand stays; it may be meant for the home network.
func (s *Source) For(today string) string {
	if v := s.setting(); v != "" {
		return v
	}
	if s.Router || !unusable(today) {
		return today
	}
	if s.Local != nil {
		if a := s.Local(); IsPublic(a) {
			return a.String()
		}
	}
	base := HostOf(s.BaseURL)
	if isPublicIP(base) {
		return base
	}
	if s.Lookup != nil {
		if v := strings.TrimSpace(s.Lookup()); isPublicIP(v) {
			return v
		}
	}
	// A panel domain may sit behind a proxy, so it comes after real addresses.
	if Reachable(base) {
		return base
	}
	if !unusable(base) {
		return base
	}
	return today
}

func (s *Source) setting() string {
	if s.Setting == nil {
		return ""
	}
	return Clean(s.Setting())
}

// Clean returns v as a bare IP or host name, or "" when no phone could dial it.
func Clean(v string) string {
	v = strings.Trim(strings.ToLower(strings.TrimSpace(v)), "[]")
	v = strings.TrimSuffix(v, ".")
	if unusable(v) {
		return ""
	}
	if _, err := netip.ParseAddr(v); err == nil {
		return v
	}
	if !ValidHost(v) {
		return ""
	}
	return v
}

// unusable is an address that only means something on this machine.
func unusable(v string) bool {
	if v == "" || v == "localhost" {
		return true
	}
	ip, err := netip.ParseAddr(v)
	return err == nil && (ip.IsLoopback() || ip.IsUnspecified())
}

// IsLoopback reports whether v can only be reached from this machine.
func IsLoopback(v string) bool { return v != "" && unusable(strings.ToLower(strings.TrimSpace(v))) }

// ValidHost checks a host name's shape; it doesn't ask DNS.
func ValidHost(v string) bool {
	if len(v) == 0 || len(v) > 253 {
		return false
	}
	for _, label := range strings.Split(v, ".") {
		if len(label) == 0 || len(label) > 63 || label[0] == '-' || label[len(label)-1] == '-' {
			return false
		}
		for _, r := range label {
			if !(r >= 'a' && r <= 'z' || r >= '0' && r <= '9' || r == '-' || r == '_') {
				return false
			}
		}
	}
	return true
}

var privateSuffixes = []string{".local", ".localhost", ".lan", ".internal", ".home", ".home.arpa", ".test", ".invalid"}

// IsPublicName reports whether v is a name the outside world could resolve.
func IsPublicName(v string) bool {
	v = strings.TrimSuffix(strings.ToLower(v), ".")
	if _, err := netip.ParseAddr(v); err == nil || !ValidHost(v) || !strings.Contains(v, ".") {
		return false
	}
	for _, s := range privateSuffixes {
		if strings.HasSuffix(v, s) {
			return false
		}
	}
	return true
}

// Reachable reports whether v works from outside: a public IP or a real name.
func Reachable(v string) bool { return isPublicIP(v) || IsPublicName(v) }

var cgnat = netip.MustParsePrefix("100.64.0.0/10")

// IsPublic reports whether ip can be reached from the internet.
func IsPublic(ip netip.Addr) bool {
	ip = ip.Unmap()
	return ip.IsValid() && ip.IsGlobalUnicast() && !ip.IsPrivate() && !cgnat.Contains(ip)
}

func isPublicIP(v string) bool {
	ip, err := netip.ParseAddr(v)
	return err == nil && IsPublic(ip)
}

// HostOf takes the host out of a URL, or out of a bare host or host:port.
func HostOf(v string) string {
	v = strings.TrimSpace(v)
	if v == "" {
		return ""
	}
	if !strings.Contains(v, "://") {
		v = "http://" + v
	}
	u, err := url.Parse(v)
	if err != nil {
		return ""
	}
	return strings.ToLower(u.Hostname())
}

// BaseURL is For applied to the panel's own URL: a loopback host becomes this
// server's address, and a plain IP follows the setting. A name of the panel's
// own stays, since a proxy or a certificate may depend on it.
func BaseURL(base string) string {
	u, err := url.Parse(base)
	if err != nil || u.Host == "" {
		return base
	}
	host := strings.ToLower(u.Hostname())
	_, notIP := netip.ParseAddr(host)
	switch s := current.Load(); {
	case unusable(host):
		host = For(host)
	case s != nil && !s.Router && notIP == nil && s.setting() != "":
		host = s.setting()
	default:
		return base
	}
	if unusable(host) {
		return base
	}
	port := u.Port()
	if strings.Contains(host, ":") {
		host = "[" + host + "]"
	}
	if port != "" {
		host += ":" + port
	}
	u.Host = host
	return u.String()
}

// localTTL is short enough to follow an address change, long enough that one
// subscription doesn't read the interfaces for every link.
const localTTL = time.Minute

// LocalV4 returns a finder for this machine's own public IPv4, cached briefly.
func LocalV4() func() netip.Addr {
	var mu sync.Mutex
	var at time.Time
	var got netip.Addr
	return func() netip.Addr {
		mu.Lock()
		defer mu.Unlock()
		if at.IsZero() || time.Since(at) > localTTL {
			got, at = FindLocal(false), time.Now()
		}
		return got
	}
}

// FindLocal returns a public address set on this machine. The one the default
// route uses wins.
func FindLocal(v6 bool) netip.Addr {
	network, probe := "udp4", "1.1.1.1:53"
	if v6 {
		network, probe = "udp6", "[2606:4700:4700::1111]:53"
	}
	// Connecting UDP sends nothing; it only asks the kernel for the source.
	if c, err := net.Dial(network, probe); err == nil {
		a := c.LocalAddr().(*net.UDPAddr).AddrPort().Addr().Unmap()
		c.Close()
		if IsPublic(a) {
			return a
		}
	}
	for _, a := range LocalAddrs() {
		if a.Is6() == v6 && IsPublic(a) {
			return a
		}
	}
	return netip.Addr{}
}

// LocalAddrs lists the addresses on this machine's interfaces.
func LocalAddrs() []netip.Addr {
	addrs, err := net.InterfaceAddrs()
	if err != nil {
		return nil
	}
	var out []netip.Addr
	for _, a := range addrs {
		n, ok := a.(*net.IPNet)
		if !ok {
			continue
		}
		if ip, ok := netip.AddrFromSlice(n.IP); ok {
			out = append(out, ip.Unmap())
		}
	}
	return out
}
