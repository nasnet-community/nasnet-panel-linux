package linux

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	"fmt"
	"io"
	"log"
	"math/big"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

// panelServer is a panel with a certificate of its own, and a page only at /<name>.
type panelServer struct {
	port        string
	fingerprint string       // the way the script prints it: AB:CD:...
	cut         atomic.Int32 // answers it breaks off, as if it were still starting
	asked       atomic.Int32
}

func startPanel(t *testing.T, addr, name string) *panelServer {
	t.Helper()
	pub, key, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	tmpl := &x509.Certificate{SerialNumber: big.NewInt(1), NotAfter: time.Now().Add(time.Hour)}
	der, err := x509.CreateCertificate(rand.Reader, tmpl, tmpl, pub, key)
	if err != nil {
		t.Fatal(err)
	}
	p := &panelServer{fingerprint: strings.ReplaceAll(fmt.Sprintf("% X", sha256.Sum256(der)), " ", ":")}
	srv := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		p.asked.Add(1)
		if p.cut.Add(-1) >= 0 {
			panic(http.ErrAbortHandler)
		}
		if r.URL.Path != "/"+name {
			http.NotFound(w, r)
			return
		}
		_, _ = io.WriteString(w, "<title>NasNet Panel</title><script>window.__CONFIG__ = {}</script>")
	}))
	_ = srv.Listener.Close()
	if srv.Listener, err = net.Listen("tcp", addr); err != nil {
		t.Fatal(err)
	}
	_, p.port, _ = net.SplitHostPort(srv.Listener.Addr().String())
	srv.TLS = &tls.Config{Certificates: []tls.Certificate{{Certificate: [][]byte{der}, PrivateKey: key}}}
	srv.Config.ErrorLog = log.New(io.Discard, "", 0)
	srv.StartTLS()
	t.Cleanup(srv.Close)
	return p
}

// startPair is two panels on one port: ours on ::1, a stranger's on 127.0.0.1.
func startPair(t *testing.T) (ours, stranger *panelServer) {
	t.Helper()
	l, err := net.Listen("tcp", "[::1]:0")
	if err != nil {
		t.Skip("no IPv6 here")
	}
	_ = l.Close()
	ours = startPanel(t, "[::1]:0", "ours")
	return ours, startPanel(t, "127.0.0.1:"+ours.port, "stranger")
}

func panelLink(t *testing.T, ctx context.Context, typed, found, fingerprint string) (string, bool) {
	t.Helper()
	pause := linkPause
	linkPause = 10 * time.Millisecond
	defer func() { linkPause = pause }()
	var rec record
	r := &run{o: Options{Host: typed}, ctx: ctx, ev: rec.events()}
	link, unreachable := r.panelLink(found, fingerprint)
	t.Logf("%s\n%s", link, strings.Join(rec.log, "\n"))
	return link, unreachable
}

func TestPanelLink(t *testing.T) {
	p := startPanel(t, "127.0.0.1:0", "ours")
	at := func(host string) string { return "https://" + host + ":" + p.port + "/ours" }
	inside := at("192.0.2.1") // what the script sees; nothing answers there
	for name, c := range map[string]struct {
		typed, found, fingerprint string
		want                      string
		unreachable               bool
	}{
		"IPv4":                      {"127.0.0.1", inside, p.fingerprint, at("127.0.0.1"), false},
		"hostname":                  {" LocalHost ", inside, p.fingerprint, at("localhost"), false},
		"fingerprint in lower case": {"127.0.0.1", inside, strings.ToLower(p.fingerprint), at("127.0.0.1"), false},
		"domain":                    {"127.0.0.1", at("localhost"), "", at("localhost"), false},
		"domain, unreachable":       {"127.0.0.1", at("panel.invalid"), "", at("panel.invalid"), true},
		"update":                    {"127.0.0.1", inside, "", at("127.0.0.1"), false},
		"update, some other page":   {"127.0.0.1", at("127.0.0.1") + "/x", "", at("127.0.0.1") + "/x", true},
		"wrong certificate":         {"127.0.0.1", at("127.0.0.1"), "AB:CD", at("127.0.0.1"), true},
		"nothing reachable":         {"127.0.0.1", "https://[::1]:1/ours", p.fingerprint, "https://127.0.0.1:1/ours", true},
		"no link":                   {"127.0.0.1", "", "", "", false},
	} {
		t.Run(name, func(t *testing.T) {
			if got, unreachable := panelLink(t, t.Context(), c.typed, c.found, c.fingerprint); got != c.want || unreachable != c.unreachable {
				t.Errorf("got %s, unreachable %v, want %s", got, unreachable, c.want)
			}
		})
	}
}

func TestPanelLinkPastAStranger(t *testing.T) {
	ours, stranger := startPair(t)
	found := "https://[::1]:" + ours.port + "/ours"
	for _, typed := range []string{"::1", "[::1]", "127.0.0.1"} {
		if got, unreachable := panelLink(t, t.Context(), typed, found, ours.fingerprint); got != found || unreachable {
			t.Errorf("%s: got %s, unreachable %v", typed, got, unreachable)
		}
	}
	if n := stranger.asked.Load(); n != 0 {
		t.Errorf("the panel's secret path went to a stranger, %d times", n)
	}
	// without a fingerprint the page tells them apart
	if got, unreachable := panelLink(t, t.Context(), "127.0.0.1", found, ""); got != found || unreachable {
		t.Errorf("update: got %s, unreachable %v", got, unreachable)
	}
}

func TestPanelLinkWaitsForAStart(t *testing.T) {
	p := startPanel(t, "127.0.0.1:0", "ours")
	found := "https://127.0.0.1:" + p.port + "/ours"
	p.cut.Store(linkTries - 1)
	if _, unreachable := panelLink(t, t.Context(), "127.0.0.1", found, p.fingerprint); unreachable {
		t.Error("gave up on a panel that was starting")
	}
	p.asked.Store(0)
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	if got, unreachable := panelLink(t, ctx, "127.0.0.1", found, p.fingerprint); got != found || !unreachable || p.asked.Load() != 0 {
		t.Errorf("cancelled: got %s, unreachable %v", got, unreachable)
	}
}

func TestPanelLinkShapes(t *testing.T) {
	for _, c := range []struct{ typed, found, want string }{
		{"10.0.0.9", "https://10.0.2.15:9761/x", "https://10.0.0.9:9761/x https://10.0.2.15:9761/x"},
		{"10.0.2.15", "https://10.0.2.15:9761/x", "https://10.0.2.15:9761/x"},
		{"fd00::9", "https://10.0.2.15:9761/x", "https://[fd00::9]:9761/x https://10.0.2.15:9761/x"},
		{"fd00::9", "http://10.0.2.15/x/", "http://[fd00::9]/x/ http://10.0.2.15/x/"},
		{"fe80::9%en0", "https://10.0.2.15:9761/x", "https://10.0.2.15:9761/x"},
		{"10.0.0.9", "https://panel.example.com/x", "https://panel.example.com/x"},
		{"10.0.0.9", "not a link", ""},
	} {
		if got := strings.Join(Options{Host: c.typed}.panelLinks(c.found), " "); got != c.want {
			t.Errorf("%s, %s: got %s, want %s", c.typed, c.found, got, c.want)
		}
	}
}
