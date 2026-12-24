package usecase

import (
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"errors"
	"io"
	"math/big"
	"net"
	"net/netip"
	"syscall"
	"testing"
	"time"

	homevpn "github.com/nasnet-community/nasnet-panel-linux/internal/homevpn/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/network/system"
)

// siteFor answers with a certificate for one name, long expired: a router's
// clock is often wrong, and only the name matters.
func siteFor(t *testing.T, name string) func(context.Context, string) (net.Conn, error) {
	t.Helper()
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	c := &x509.Certificate{SerialNumber: big.NewInt(1), DNSNames: []string{name},
		NotBefore: time.Now().Add(-48 * time.Hour), NotAfter: time.Now().Add(-24 * time.Hour)}
	raw, err := x509.CreateCertificate(rand.Reader, c, c, &key.PublicKey, key)
	if err != nil {
		t.Fatal(err)
	}
	cfg := &tls.Config{Certificates: []tls.Certificate{{Certificate: [][]byte{raw}, PrivateKey: key}}}
	return func(ctx context.Context, _ string) (net.Conn, error) {
		theirs, ours := net.Pipe()
		go func() { _ = tls.Server(ours, cfg).HandshakeContext(ctx) }()
		return theirs, nil
	}
}

// A line goes right after a check, so no connection may wait for a goodbye.
func TestConnectionsEndAtOnce(t *testing.T) {
	l, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer l.Close()
	real := func(ctx context.Context, _, _ string) (net.Conn, error) {
		var d net.Dialer
		return d.DialContext(ctx, "tcp4", l.Addr().String())
	}
	f := newCheckFixture(t)
	f.k.DialFn = func(ctx context.Context, _ *system.LinePath, _, network, addr string) (net.Conn, error) {
		return real(ctx, network, addr)
	}
	hangUp := func(o *openedLine) func(context.Context) {
		return func(ctx context.Context) {
			if c, err := f.dialOver(o)(ctx, "tcp4", "192.0.2.80:80"); err == nil {
				_ = c.Close()
			}
		}
	}
	for name, tc := range map[string]struct {
		use   func(ctx context.Context)
		reset bool
	}{
		"a call to something mute": {func(ctx context.Context) {
			_ = shakeHands(ctx, real, netip.MustParseAddrPort("192.0.2.80:443"), &tls.Config{})
		}, true},
		"over a borrowed line":   {hangUp(&openedLine{}), true},
		"over a line that stays": {hangUp(&openedLine{keep: true}), false},
	} {
		t.Run(name, func(t *testing.T) {
			ctx, cancel := context.WithTimeout(bg, 200*time.Millisecond)
			defer cancel()
			go tc.use(ctx)
			c, err := l.Accept()
			if err != nil {
				t.Fatal(err)
			}
			defer c.Close()
			_ = c.SetReadDeadline(time.Now().Add(5 * time.Second))
			if _, err = io.Copy(io.Discard, c); errors.Is(err, syscall.ECONNRESET) != tc.reset {
				t.Errorf("it ended with %v", err)
			}
		})
	}
}

func TestCallFromOutside(t *testing.T) {
	const site = "www.example.org"
	to := netip.MustParseAddrPort(homePublic + ":443")
	says := func(b string) func(context.Context, string) (net.Conn, error) {
		return func(context.Context, string) (net.Conn, error) {
			theirs, ours := net.Pipe()
			go func() {
				_, _ = ours.Read(make([]byte, 4096))
				_, _ = ours.Write([]byte(b))
				_ = ours.Close()
			}()
			return theirs, nil
		}
	}
	silent := func(context.Context, string) (net.Conn, error) { return nil, errors.New("timeout") }
	for _, tc := range []struct {
		name  string
		setup func(f *setUpFixture)
		want  homevpn.Outside
	}{
		{"the site answers", func(f *setUpFixture) { f.forward = siteFor(t, site) }, homevpn.OutsideReached},
		{"the modem's page answers", func(f *setUpFixture) { f.forward = siteFor(t, "modem.example.net") }, homevpn.OutsideNotReached},
		{"a page without TLS answers", func(f *setUpFixture) { f.forward = says("HTTP/1.1 400 Bad Request\r\n\r\n") }, homevpn.OutsideNotReached},
		{"nobody answers", func(f *setUpFixture) { f.forward = silent }, homevpn.OutsideNotReached},
		// Not the port's fault: the site may be away, or the VPN
		{"it hangs up", func(f *setUpFixture) { f.forward = says("") }, homevpn.OutsideUnknown},
		{"nobody answers, the VPN is dead", func(f *setUpFixture) { f.forward = silent; f.far.public[""] = "" }, homevpn.OutsideUnknown},
		{"the VPN is down", func(f *setUpFixture) { f.forward = siteFor(t, site); f.vpn(false) }, homevpn.OutsideUnknown},
		{"the router has the address itself", func(f *setUpFixture) {
			f.forward = siteFor(t, site)
			f.back.AddrList = append(f.back.AddrList, system.Addr{IfName: "enp2s0", CIDR: homePublic + "/24"})
		}, homevpn.OutsideUnknown},
	} {
		t.Run(tc.name, func(t *testing.T) {
			f := newSetUpFixture(t)
			tc.setup(f)
			got, err := f.CallFromOutside(bg, to, site)
			if err != nil || got != tc.want {
				t.Errorf("got %s, %v, want %s", got, err, tc.want)
			}
			if n := f.far.count(f.far.dialled, "enp2s0") + f.far.count(f.far.dialled, "enp3s0"); n != 0 {
				t.Errorf("%d calls went past the VPN", n)
			}
		})
	}
}
