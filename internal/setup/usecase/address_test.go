package usecase

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"net/url"
	"path/filepath"
	"slices"
	"testing"

	settingDomain "github.com/nasnet-community/nasnet-panel-linux/internal/setting/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/setup/domain"
)

func ip(s string) netip.Addr { a, _ := netip.ParseAddr(s); return a }

func localIs(v4, v6 string) func(bool) netip.Addr {
	return func(six bool) netip.Addr {
		if six {
			return ip(v6)
		}
		return ip(v4)
	}
}

func newAddress(t *testing.T, d AddressDeps, seen string) *AddressService {
	t.Helper()
	repo, _ := boot(t, openDB(t, filepath.Join(t.TempDir(), "panel.db")), nil)
	d.Settings = repo
	if d.Addrs == nil {
		d.Addrs = func() []netip.Addr { return []netip.Addr{ip("10.0.0.4")} }
	}
	if d.Proxied == nil {
		d.Proxied = func(a netip.Addr) bool { return netip.MustParsePrefix("104.16.0.0/13").Contains(a) }
	}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		if seen == "" {
			http.Error(w, "down", http.StatusBadGateway)
			return
		}
		w.Write([]byte(seen + "\n"))
	}))
	t.Cleanup(srv.Close)
	a := NewAddressService(d)
	a.urls = []string{srv.URL}
	return a
}

func save(t *testing.T, a *AddressService, key, value string) {
	t.Helper()
	if err := a.d.Settings.UpdateMany(context.Background(), []*settingDomain.Setting{{Key: key, Value: value}}); err != nil {
		t.Fatal(err)
	}
}

func TestAddress(t *testing.T) {
	ctx := context.Background()
	a := newAddress(t, AddressDeps{Local: localIs("203.0.113.24", "2001:db8::24")}, "")
	if got, want := a.Address(ctx), (domain.Address{IP: "203.0.113.24", Source: "interface", IPv6: "2001:db8::24"}); got != want {
		t.Errorf("%+v, want %+v", got, want)
	}

	// Behind the provider's NAT only an outside service knows.
	a = newAddress(t, AddressDeps{Local: localIs("", "")}, "203.0.113.25")
	save(t, a, settingDomain.PublicAddressKey, "vpn.example.com")
	if got, want := a.Address(ctx), (domain.Address{IP: "203.0.113.25", Source: "lookup", Saved: "vpn.example.com", SavedKind: "domain"}); got != want {
		t.Errorf("%+v, want %+v", got, want)
	}
	if v := a.value(ctx, settingDomain.AddressLookupKey); v != "203.0.113.25" {
		t.Errorf("the lookup wasn't saved: %q", v)
	}

	// The service is down, or answers nonsense: an earlier answer stays.
	for _, bad := range []string{"", "10.9.9.9", "<html>"} {
		b := newAddress(t, AddressDeps{Local: localIs("", "")}, bad)
		save(t, b, settingDomain.AddressLookupKey, "203.0.113.25")
		if got := b.Address(ctx); got.IP != "203.0.113.25" || got.Source != "lookup" {
			t.Errorf("answer %q: %+v", bad, got)
		}
	}

	a = newAddress(t, AddressDeps{Local: localIs("", "")}, "")
	if got := a.Address(ctx); got.IP != "10.0.0.4" || got.Source != "interface" {
		t.Errorf("nothing public: %+v", got)
	}
	save(t, a, settingDomain.PublicAddressKey, "203.0.113.30")
	if got := a.Address(ctx); got.IP != "203.0.113.30" || got.Source != "setting" || got.SavedKind != "ip" {
		t.Errorf("only the setting: %+v", got)
	}
}

// With HTTPS_PROXY set, the answer would be the proxy's address.
func TestLookupGoesPastAProxy(t *testing.T) {
	proxy := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.Write([]byte("198.51.100.99")) }))
	defer proxy.Close()
	through, err := url.Parse(proxy.URL)
	if err != nil {
		t.Fatal(err)
	}
	client := &http.Client{Transport: &http.Transport{Proxy: http.ProxyURL(through)}}
	a := newAddress(t, AddressDeps{Local: localIs("", ""), Client: func() *http.Client { return client }}, "203.0.113.25")
	if got := a.Address(context.Background()); got.IP != "203.0.113.25" {
		t.Fatalf("%+v", got)
	}
}

// An old install starts handing out its real address without anyone touching it.
func TestSourceFollowsSettingAndLookup(t *testing.T) {
	a := newAddress(t, AddressDeps{Local: localIs("", "")}, "203.0.113.25")
	src := a.Source()
	src.Local = nil
	if got := src.For("127.0.0.1"); got != "127.0.0.1" {
		t.Errorf("before the lookup: %q", got)
	}
	if _, err := a.lookup(context.Background()); err != nil {
		t.Fatal(err)
	}
	if got := src.For("127.0.0.1"); got != "203.0.113.25" {
		t.Errorf("after the lookup: %q", got)
	}
	save(t, a, settingDomain.PublicAddressKey, "vpn.example.com")
	if got := src.For("127.0.0.1"); got != "vpn.example.com" {
		t.Errorf("with the setting: %q", got)
	}
}

func TestCheckDomain(t *testing.T) {
	zone := map[string][]string{
		"vpn.example.com":   {"203.0.113.24"},
		"both.example.com":  {"203.0.113.24", "2001:db8::24"},
		"old.example.com":   {"198.51.100.7"},
		"half.example.com":  {"203.0.113.24", "2001:db8::99"},
		"cdn.example.com":   {"104.16.1.1", "104.17.1.1"},
		"hosts.example.com": {"127.0.1.1"},
		"lan.example.com":   {"10.0.0.4"},
		"example.co.uk":     {"198.51.100.7"},
	}
	a := newAddress(t, AddressDeps{
		Local: localIs("203.0.113.24", "2001:db8::24"),
		Resolve: func(_ context.Context, host string) ([]netip.Addr, error) {
			var out []netip.Addr
			for _, s := range zone[host] {
				out = append(out, ip(s))
			}
			if out == nil {
				return nil, errors.New("no such host")
			}
			return out, nil
		},
		Fresh: func(_ context.Context, host string) (netip.Addr, error) {
			if host == "hosts.example.com" {
				return ip("203.0.113.24"), nil
			}
			return netip.Addr{}, errors.New("no such host")
		},
	}, "")
	cases := []struct {
		in, state, name string
		addresses       []string
	}{
		{"VPN.example.com.", "here", "vpn", []string{"203.0.113.24"}},
		{"both.example.com", "here", "both", []string{"203.0.113.24", "2001:db8::24"}},
		{"old.example.com", "elsewhere", "old", []string{"198.51.100.7"}},
		{"half.example.com", "elsewhere", "half", []string{"203.0.113.24", "2001:db8::99"}},
		{"cdn.example.com", "proxied", "cdn", []string{"104.16.1.1", "104.17.1.1"}},
		{"hosts.example.com", "here", "hosts", []string{"203.0.113.24"}},
		{"lan.example.com", "elsewhere", "lan", []string{"10.0.0.4"}},
		{"new.vpn.example.com", "not_found", "new.vpn", []string{}},
		{"example.co.uk", "elsewhere", "@", []string{"198.51.100.7"}},
		{"co.uk", "invalid", "", []string{}},
		{"203.0.113.24", "invalid", "", []string{}},
		{"https://vpn.example.com", "invalid", "", []string{}},
		{"localhost", "invalid", "", []string{}},
	}
	for _, c := range cases {
		got := a.CheckDomain(context.Background(), c.in)
		if string(got.State) != c.state || got.Record.Name != c.name || !slices.Equal(got.Addresses, c.addresses) {
			t.Errorf("%s: %+v, want %s %q %v", c.in, got, c.state, c.name, c.addresses)
		}
		if c.name != "" && (got.Record.Type != "A" || got.Record.Value != "203.0.113.24") {
			t.Errorf("%s: record %+v", c.in, got.Record)
		}
	}
}
