// SPDX-License-Identifier: AGPL-3.0-or-later

package realityscan

import (
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"errors"
	"math/big"
	"net"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"slices"
	"sync/atomic"
	"testing"
	"time"

	"github.com/nasnet-community/nasnet-panel-linux/pkg/xray/realitydest"
)

// cert is a self-signed certificate for the names, the first as its CN.
func cert(t *testing.T, names ...string) tls.Certificate {
	t.Helper()
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	tmpl := &x509.Certificate{
		SerialNumber: big.NewInt(time.Now().UnixNano()),
		Subject:      pkix.Name{CommonName: names[0]},
		DNSNames:     names,
		NotBefore:    time.Now().Add(-time.Hour),
		NotAfter:     time.Now().Add(time.Hour),
		KeyUsage:     x509.KeyUsageDigitalSignature,
		ExtKeyUsage:  []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
	}
	der, err := x509.CreateCertificate(rand.Reader, tmpl, tmpl, &key.PublicKey, key)
	if err != nil {
		t.Fatal(err)
	}
	return tls.Certificate{Certificate: [][]byte{der}, PrivateKey: key}
}

// site is a TLS server that shows one certificate whatever the name.
func site(t *testing.T, maxVersion uint16, names ...string) string {
	t.Helper()
	srv := httptest.NewUnstartedServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {}))
	srv.EnableHTTP2 = true
	srv.TLS = &tls.Config{Certificates: []tls.Certificate{cert(t, names...)}, CurvePreferences: []tls.CurveID{tls.X25519}, MaxVersion: maxVersion}
	srv.StartTLS()
	t.Cleanup(srv.Close)
	return srv.Listener.Addr().String()
}

type fakeResolver map[string][]netip.Addr

func (f fakeResolver) LookupNetIP(_ context.Context, _, host string) ([]netip.Addr, error) {
	if ips, ok := f[host]; ok {
		return ips, nil
	}
	return nil, errors.New("no such host")
}

// world maps the addresses of a pretend range onto local servers; the rest
// refuse, as closed ports do.
func world(servers map[string]string) func(context.Context, string, string) (net.Conn, error) {
	return func(ctx context.Context, network, address string) (net.Conn, error) {
		if real, ok := servers[address]; ok {
			return (&net.Dialer{}).DialContext(ctx, network, real)
		}
		return nil, errors.New("connection refused")
	}
}

func addr(s string) netip.Addr { return netip.MustParseAddr(s) }

func TestScanKeepsNamesThatPointBackIntoTheRange(t *testing.T) {
	servers := map[string]string{
		// a neighbour with a site of its own, a wildcard and a panel's mail name on its certificate
		"10.9.8.10:443": site(t, 0, "shop.example", "www.shop.example", "autoconfig.shop.example", "*.shop.example"),
		// a neighbour that is a REALITY server borrowing a big site: its name points elsewhere
		"10.9.8.20:443": site(t, 0, "www.google.com"),
		// an old server: its name points back, and the check says what is wrong with it
		"10.9.8.30:443": site(t, tls.VersionTLS12, "old.example"),
	}
	res := fakeResolver{
		"shop.example":     {addr("10.9.8.10")},
		"www.shop.example": {addr("10.9.8.10"), addr("203.0.113.5")},
		"www.google.com":   {addr("142.250.185.4")},
		"old.example":      {addr("10.9.8.30")},
	}
	got, err := Scan(context.Background(), Request{
		Prefix: netip.MustParsePrefix("10.9.8.0/24"), Skip: []netip.Addr{addr("10.9.8.1")},
		Resolver: res, Dial: world(servers),
	})
	if err != nil {
		t.Fatal(err)
	}
	if got.Tried != 253 || got.Answered != 3 || got.Shook != 3 || got.CutShort {
		t.Fatalf("tried %d answered %d shook %d cut %v; want 253 3 3 false", got.Tried, got.Answered, got.Shook, got.CutShort)
	}
	byName := map[string]Hit{}
	for _, h := range got.Hits {
		byName[h.Name] = h
	}
	if len(byName) != 3 {
		t.Fatalf("hits %v, want shop.example, www.shop.example and old.example", got.Hits)
	}
	for _, n := range []string{"shop.example", "www.shop.example"} {
		h, ok := byName[n]
		if !ok || h.Addr != addr("10.9.8.10") || !h.Check.OK || h.Check.ALPN != "h2" {
			t.Fatalf("%s: %+v", n, h)
		}
		// a test certificate isn't trusted, so it is no target to pick
		if h.Check.CertError == "" || Usable(h.Check) {
			t.Fatalf("%s: an untrusted certificate passed: %+v", n, h.Check)
		}
	}
	if h := byName["old.example"]; h.Check.OK || h.Check.Reason != realitydest.ReasonTLSVersion {
		t.Fatalf("old.example: %+v", h.Check)
	}
}

func TestScanSkipsAndCaps(t *testing.T) {
	servers := map[string]string{"10.9.8.10:443": site(t, 0, "shop.example")}
	res := fakeResolver{"shop.example": {addr("10.9.8.10")}}
	got, err := Scan(context.Background(), Request{
		Prefix: netip.MustParsePrefix("10.9.8.0/24"), Skip: []netip.Addr{addr("10.9.8.10")},
		Resolver: res, Dial: world(servers), Workers: 99,
	})
	if err != nil {
		t.Fatal(err)
	}
	if got.Tried != 253 || got.Answered != 0 || len(got.Hits) != 0 {
		t.Fatalf("a skipped address was tried: %+v", got)
	}
}

func TestCheckStopsAtWant(t *testing.T) {
	var calls atomic.Int32
	probe := func(context.Context, realitydest.Request) (*realitydest.Report, error) {
		calls.Add(1)
		time.Sleep(20 * time.Millisecond)
		return &realitydest.Report{Checks: []realitydest.Check{{OK: true, ALPN: "h2", FlightBytes: 4000}}}, nil
	}
	var pairs []pair
	for i := range 20 {
		pairs = append(pairs, pair{netip.AddrFrom4([4]byte{10, 9, 8, byte(i + 1)}), "s.example"})
	}
	hits := check(context.Background(), Request{Probe: probe, Want: 1, Port: 443}, pairs)
	if n := calls.Load(); n > checkWorkers+1 || len(hits) == 0 {
		t.Fatalf("%d checks ran for Want 1, %d hits", n, len(hits))
	}
}

func TestValidate(t *testing.T) {
	for _, r := range []Request{
		{Prefix: netip.MustParsePrefix("10.9.8.0/23")},
		{Prefix: netip.MustParsePrefix("2001:db8::/120")},
		{},
		{Prefix: netip.MustParsePrefix("10.9.8.0/24"), Port: 70000},
		{Prefix: netip.MustParsePrefix("10.9.8.0/24"), Want: -1},
	} {
		if r.Validate() == nil {
			t.Errorf("%+v was taken", r)
		}
	}
	if err := (Request{Prefix: netip.MustParsePrefix("10.9.8.0/26")}).Validate(); err != nil {
		t.Fatal(err)
	}
}

func TestScanEndsWithItsCaller(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	_, err := Scan(ctx, Request{Prefix: netip.MustParsePrefix("10.9.8.0/24"), Resolver: fakeResolver{}, Dial: world(nil)})
	if !errors.Is(err, context.Canceled) {
		t.Fatalf("err %v, want context.Canceled", err)
	}
}

func TestAddresses(t *testing.T) {
	all := addresses(netip.MustParsePrefix("10.9.8.0/24"), []netip.Addr{addr("10.9.8.7")})
	if len(all) != 253 || slices.Contains(all, addr("10.9.8.0")) || slices.Contains(all, addr("10.9.8.255")) || slices.Contains(all, addr("10.9.8.7")) {
		t.Fatalf("%d addresses", len(all))
	}
	if small := addresses(netip.MustParsePrefix("10.9.8.4/30"), nil); len(small) != 4 {
		t.Fatalf("a /30 gave %d addresses", len(small))
	}
}

func TestNames(t *testing.T) {
	got := Names([]string{"Shop.Example.", "shop.example", "*.shop.example", "autodiscover.shop.example", "10.0.0.1", "localhost", "a.example", "b.example", "c.example", "d.example"})
	want := []string{"shop.example", "a.example", "b.example", "c.example"}
	if !slices.Equal(got, want) {
		t.Fatalf("got %v, want %v", got, want)
	}
}
