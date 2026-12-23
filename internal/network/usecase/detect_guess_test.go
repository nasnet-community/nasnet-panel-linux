package usecase

import (
	"context"
	"net"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"testing"

	"golang.org/x/net/dns/dnsmessage"

	"github.com/nasnet-community/nasnet-panel-linux/internal/network/domain"
)

func TestGuessLine(t *testing.T) {
	lan, shared := netip.MustParsePrefix("192.168.1.5/24"), netip.MustParsePrefix("100.70.1.2/10")
	pub := netip.MustParseAddr("203.0.113.5")
	for name, tc := range map[string]struct {
		f             lineFacts
		guess, reason string
	}{
		"dish beats everything": {lineFacts{Dish: true, Addr: lan, Public: pub, Domestic: true}, "starlink", "dish"},
		"domestic address":      {lineFacts{Addr: lan, Public: pub, Domestic: true, Reaches: "both"}, "domestic", "domestic_address"},
		"foreign address":       {lineFacts{Addr: lan, Public: pub, Reaches: "both"}, "starlink", "foreign_address"},
		"only domestic sites":   {lineFacts{Addr: shared, Reaches: "domestic"}, "domestic", "domestic_address"},
		"only foreign sites":    {lineFacts{Addr: lan, Reaches: "foreign"}, "starlink", "foreign_address"},
		"shared range":          {lineFacts{Addr: shared, Reaches: "both"}, "starlink", "shared_address"},
		"both sites, own range": {lineFacts{Addr: lan, Reaches: "both"}, "domestic", "domestic_address"},
		// The range alone says nothing: other providers use it as well
		"shared range, no internet": {lineFacts{Addr: shared, Reaches: "none"}, "", "no_internet"},
		"no internet":               {lineFacts{Addr: lan, Reaches: "none"}, "", "no_internet"},
		"no address":                {lineFacts{}, "home", "no_address"},
	} {
		if g, r := guessLine(tc.f); g != tc.guess || r != tc.reason {
			t.Errorf("%s: %s/%s, want %s/%s", name, g, r, tc.guess, tc.reason)
		}
	}
}

func TestSuggestLines(t *testing.T) {
	addr, pub := netip.MustParsePrefix("10.0.0.2/24"), netip.MustParseAddr("203.0.113.5")
	line := func(id uint, f lineFacts) linePort {
		f.Addr = addr
		f.Guess, f.Reason = guessLine(f)
		return linePort{ID: id, Role: domain.RoleUnassigned, Wired: true, Cable: true, Facts: f}
	}
	empty := func(id uint) linePort { return linePort{ID: id, Role: domain.RoleUnassigned, Wired: true} }
	dish := lineFacts{Dish: true}
	domestic := lineFacts{Public: pub, Domestic: true, Reaches: "both"}
	foreign := lineFacts{Public: pub, Reaches: "both"}
	offline := lineFacts{Reaches: "none"}
	role := func(p linePort, r domain.InterfaceRole, s domain.UplinkSlot) linePort {
		p.Role, p.Slot = r, s
		return p
	}
	tether := line(9, lineFacts{Reaches: "none"})
	tether.Wired = false

	for name, tc := range map[string]struct {
		ports     []linePort
		setup     string
		dom, star uint
		home      []uint
		sure      bool
	}{
		"nothing at all":     {[]linePort{empty(1), empty(2)}, "", 0, 0, []uint{1, 2}, false},
		"dish and domestic":  {[]linePort{line(1, domestic), line(2, dish), empty(3)}, "two_lines", 1, 2, []uint{3}, true},
		"only a dish":        {[]linePort{line(1, dish), line(2, offline)}, "starlink_only", 0, 1, []uint{2}, true},
		"only domestic":      {[]linePort{empty(1), line(2, domestic)}, "domestic_only", 2, 0, []uint{1}, false},
		"foreign, no dish":   {[]linePort{line(1, foreign), line(2, domestic)}, "two_lines", 2, 1, nil, false},
		"dish beats foreign": {[]linePort{line(1, foreign), line(2, dish), line(3, domestic)}, "two_lines", 3, 2, nil, true},
		// Two of a kind are for the person to sort out
		"two domestic": {[]linePort{line(1, domestic), line(2, domestic)}, "domestic_only", 1, 0, nil, false},
		// No address known for the second, so it has to be the other line
		"domestic and unknown": {[]linePort{line(1, lineFacts{Reaches: "both"}), line(2, domestic)}, "two_lines", 2, 1, nil, false},
		"dish and unknown":     {[]linePort{line(1, dish), line(2, lineFacts{Reaches: "both"})}, "two_lines", 2, 1, nil, true},
		"roles stay": {[]linePort{role(line(1, lineFacts{}), domain.RoleWAN, domain.SlotDomestic),
			role(line(2, lineFacts{}), domain.RoleLAN, domain.SlotNone), line(3, domestic), line(4, dish)},
			"two_lines", 1, 4, []uint{2}, true},
		"a phone is no home port": {[]linePort{tether, line(1, domestic)}, "domestic_only", 1, 0, nil, false},
	} {
		s := suggestLines(tc.ports)
		if s.Setup != tc.setup || idOf(s.DomesticID) != tc.dom || idOf(s.StarlinkID) != tc.star || s.Sure != tc.sure {
			t.Errorf("%s: %s domestic %d starlink %d sure %v", name, s.Setup, idOf(s.DomesticID), idOf(s.StarlinkID), s.Sure)
		}
		if len(s.HomeIDs) != len(tc.home) || s.HomeIDs == nil {
			t.Errorf("%s: home = %v, want %v", name, s.HomeIDs, tc.home)
			continue
		}
		for i := range tc.home {
			if s.HomeIDs[i] != tc.home[i] {
				t.Errorf("%s: home = %v, want %v", name, s.HomeIDs, tc.home)
			}
		}
	}
}

func TestNaturalLess(t *testing.T) {
	order := []string{"eno1", "enp1s0", "enp1s0f1", "enp2s0", "enp10s0", "eth0", "wlp3s0"}
	for i := range order {
		for j := range order {
			if got := naturalLess(order[i], order[j]); got != (i < j) {
				t.Errorf("naturalLess(%s, %s) = %v", order[i], order[j], got)
			}
		}
	}
}

func TestParsePublicAddr(t *testing.T) {
	for body, want := range map[string]string{
		"203.0.113.5\n": "203.0.113.5",
		"fl=1\nh=cloudflare.com\nip=203.0.113.6\nts=1\n": "203.0.113.6",
		"192.168.1.1":        "", // a login page's idea of our address
		"100.70.1.2":         "",
		"<html>login</html>": "",
		"2001:db8::1":        "",
	} {
		got := parsePublicAddr(body)
		if (want == "" && got.IsValid()) || (want != "" && got.String() != want) {
			t.Errorf("parsePublicAddr(%q) = %v, want %q", body, got, want)
		}
	}
}

// dnsOver answers every lookup with addr.
func dnsOver(t *testing.T, addr [4]byte) string {
	t.Helper()
	pc, err := net.ListenPacket("udp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = pc.Close() })
	go func() {
		buf := make([]byte, 1500)
		for {
			n, from, err := pc.ReadFrom(buf)
			if err != nil {
				return
			}
			var m dnsmessage.Message
			if m.Unpack(buf[:n]) != nil || len(m.Questions) == 0 {
				continue
			}
			m.Response = true
			m.Additionals = nil
			if m.Questions[0].Type == dnsmessage.TypeA {
				m.Answers = []dnsmessage.Resource{{Header: dnsmessage.ResourceHeader{Name: m.Questions[0].Name,
					Type: dnsmessage.TypeA, Class: dnsmessage.ClassINET, TTL: 5}, Body: &dnsmessage.AResource{A: addr}}}
			}
			if out, err := m.Pack(); err == nil {
				_, _ = pc.WriteTo(out, from)
			}
		}
	}()
	return pc.LocalAddr().String()
}

// Every packet of the address check has to leave by the port in question, the
// lookups too, and a resolver that is silent may not stop it.
func TestPublicAddr_OnlyUsesTheLine(t *testing.T) {
	web := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Host != "ip.test" {
			http.Error(w, r.Host, http.StatusBadRequest)
			return
		}
		_, _ = w.Write([]byte("203.0.113.5"))
	}))
	defer web.Close()
	old := publicAddrURLs
	publicAddrURLs = []string{"http://ip.test/", "http://down.test/"}
	defer func() { publicAddrURLs = old }()

	dns := dnsOver(t, [4]byte{192, 0, 2, 80})
	dial := func(ctx context.Context, network, addr string) (net.Conn, error) {
		var d net.Dialer
		switch addr {
		case "192.0.2.53:53":
			return d.DialContext(ctx, network, dns)
		case "192.0.2.80:80":
			return d.DialContext(ctx, network, web.Listener.Addr().String())
		}
		return nil, net.ErrClosed // the first resolver, which a domestic line can't reach
	}
	servers := []netip.Addr{netip.MustParseAddr("192.0.2.1"), netip.MustParseAddr("192.0.2.53")}
	if got := (liveAsker{}).PublicAddr(context.Background(), dial, servers); got.String() != "203.0.113.5" {
		t.Errorf("address = %v", got)
	}
}
