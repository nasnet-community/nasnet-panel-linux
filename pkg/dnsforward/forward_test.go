package dnsforward

import (
	"bytes"
	"context"
	"crypto/tls"
	"crypto/x509"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"golang.org/x/net/dns/dnsmessage"
)

// fakeNet stands in for the world: servers by address, and a note of every
// socket's way out.
type fakeNet struct {
	mu    sync.Mutex
	hosts map[string]string // "9.9.9.9:53" -> a real local address
	dials []string
	marks map[uint32]int
	dead  atomic.Bool // no route behind any mark
}

func newFakeNet() *fakeNet {
	return &fakeNet{hosts: map[string]string{}, marks: map[uint32]int{}}
}

func (f *fakeNet) dial(ctx context.Context, network, addr string, via Via) (net.Conn, error) {
	f.mu.Lock()
	f.dials = append(f.dials, addr)
	f.marks[via.Mark]++
	real, ok := f.hosts[addr]
	f.mu.Unlock()
	if f.dead.Load() {
		return nil, errNoWay
	}
	if !ok {
		<-ctx.Done()
		return nil, ctx.Err()
	}
	var d net.Dialer
	return d.DialContext(ctx, network, real)
}

func (f *fakeNet) asked(addr string) int {
	f.mu.Lock()
	defer f.mu.Unlock()
	n := 0
	for _, a := range f.dials {
		if a == addr {
			n++
		}
	}
	return n
}

type handler func(name string, tcp bool) (ip string, code dnsmessage.RCode, size int, silent bool)

func reply1(t *testing.T, q []byte, h handler, tcp bool) []byte {
	t.Helper()
	var m dnsmessage.Message
	if err := m.Unpack(q); err != nil {
		t.Errorf("server got a broken query: %v", err)
		return nil
	}
	name := m.Questions[0].Name.String()
	ip, code, size, silent := h(name, tcp)
	if silent {
		return nil
	}
	r := dnsmessage.Message{Header: dnsmessage.Header{ID: m.ID, Response: true, RCode: code}, Questions: m.Questions}
	for i := 0; ip != "" && i < max(size, 1); i++ {
		r.Answers = append(r.Answers, dnsmessage.Resource{
			Header: dnsmessage.ResourceHeader{Name: m.Questions[0].Name, Type: dnsmessage.TypeA, Class: dnsmessage.ClassINET, TTL: 60},
			Body:   &dnsmessage.AResource{A: netip.MustParseAddr(ip).As4()}})
	}
	b, err := r.Pack()
	if err != nil {
		t.Error(err)
	}
	return b
}

// bothPorts: a port free for TCP can be taken for UDP.
func bothPorts(t *testing.T) (net.Listener, net.PacketConn) {
	t.Helper()
	for range 20 {
		ln, err := net.Listen("tcp4", "127.0.0.1:0")
		if err != nil {
			t.Fatal(err)
		}
		if pc, err := net.ListenPacket("udp4", ln.Addr().String()); err == nil {
			return ln, pc
		}
		ln.Close()
	}
	t.Fatal("no port free for both")
	return nil, nil
}

// plainServer answers on UDP and TCP at one address.
func (f *fakeNet) plainServer(t *testing.T, addr string, h handler) {
	t.Helper()
	ln, pc := bothPorts(t)
	t.Cleanup(func() { ln.Close(); pc.Close() })
	f.mu.Lock()
	f.hosts[addr] = ln.Addr().String()
	f.mu.Unlock()
	go func() {
		buf := make([]byte, 4096)
		for {
			n, from, err := pc.ReadFrom(buf)
			if err != nil {
				return
			}
			if r := reply1(t, buf[:n], h, false); r != nil {
				if len(r) > plainLen {
					r = bare(buf[:n], 0, true)
				}
				_, _ = pc.WriteTo(r, from)
			}
		}
	}()
	go serveStream(t, ln, h)
}

func serveStream(t *testing.T, ln net.Listener, h handler) {
	for {
		c, err := ln.Accept()
		if err != nil {
			return
		}
		go func() {
			defer c.Close()
			for {
				q, err := readFramed(c)
				if err != nil {
					return
				}
				if r := reply1(t, q, h, true); r != nil {
					_ = writeFramed(c, r)
				}
			}
		}()
	}
}

func always(ip string) handler {
	return func(string, bool) (string, dnsmessage.RCode, int, bool) { return ip, 0, 1, false }
}

func silent(string, bool) (string, dnsmessage.RCode, int, bool) { return "", 0, 0, true }

func plainAt(ip string) Server {
	return Server{ID: ip, Kind: KindPlain, Addrs: []string{ip}, Port: 53}
}

const testMark = 0x20000

// serve starts a forwarder for one group and returns where to ask it.
func serve(t *testing.T, f *fakeNet, finder Finder, servers ...Server) (*Forwarder, string) {
	t.Helper()
	ln, pc := bothPorts(t)
	ln.Close()
	pc.Close()
	fw, err := New(Config{Finder: finder, Groups: []Group{{Name: "foreign", Listen: ln.Addr().String(), Mark: testMark,
		Probe: "com", Servers: servers}}}, Options{Dial: f.dial, hedge: 80 * time.Millisecond})
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() { done <- fw.Run(ctx) }()
	select {
	case <-fw.ready:
	case err := <-done:
		t.Fatal(err)
	}
	t.Cleanup(func() { cancel(); <-done })
	return fw, fw.bound[0]
}

func askAt(t *testing.T, network, at, name string) dnsmessage.Message {
	t.Helper()
	q, err := question(name, dnsmessage.TypeA)
	if err != nil {
		t.Fatal(err)
	}
	c, err := net.Dial(network, at)
	if err != nil {
		t.Fatal(err)
	}
	defer c.Close()
	_ = c.SetDeadline(time.Now().Add(8 * time.Second))
	var r []byte
	if network == "tcp" {
		if err := writeFramed(c, q); err != nil {
			t.Fatal(err)
		}
		if r, err = readFramed(c); err != nil {
			t.Fatal(err)
		}
	} else {
		if _, err := c.Write(q); err != nil {
			t.Fatal(err)
		}
		buf := make([]byte, 4096)
		n, err := c.Read(buf)
		if err != nil {
			t.Fatal(err)
		}
		r = buf[:n]
	}
	if !answers(q, r) {
		t.Fatalf("the answer doesn't belong to the question")
	}
	var m dnsmessage.Message
	if err := m.Unpack(r); err != nil {
		t.Fatal(err)
	}
	return m
}

func firstIP(m dnsmessage.Message) string {
	if len(m.Answers) == 0 {
		return ""
	}
	return netip.AddrFrom4(m.Answers[0].Body.(*dnsmessage.AResource).A).String()
}

func TestForward_TheFirstServerAnswersAndOnlyTheMarkIsUsed(t *testing.T) {
	f := newFakeNet()
	f.plainServer(t, "9.9.9.9:53", always("192.0.2.1"))
	f.plainServer(t, "8.8.8.8:53", always("192.0.2.2"))
	_, at := serve(t, f, Finder{}, plainAt("9.9.9.9"), plainAt("8.8.8.8"))
	for _, network := range []string{"udp", "tcp"} {
		if got := firstIP(askAt(t, network, at, "example.com")); got != "192.0.2.1" {
			t.Errorf("%s: got %q from the wrong server", network, got)
		}
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	if len(f.marks) != 1 || f.marks[testMark] == 0 {
		t.Errorf("sockets left by other ways too: %v", f.marks)
	}
}

func TestForward_ASilentServerIsPassedOverAndGoesToTheBack(t *testing.T) {
	f := newFakeNet()
	f.plainServer(t, "9.9.9.9:53", silent)
	f.plainServer(t, "8.8.8.8:53", always("192.0.2.2"))
	fw, at := serve(t, f, Finder{}, plainAt("9.9.9.9"), plainAt("8.8.8.8"))
	if got := firstIP(askAt(t, "udp", at, "example.com")); got != "192.0.2.2" {
		t.Fatalf("got %q", got)
	}
	deadline := time.Now().Add(3 * lookTime)
	for time.Now().Before(deadline) {
		if s := fw.Status()["foreign"]; s[0].Why != "" && s[1].InUse {
			if s[0].Up || s[0].Why != WhySilent {
				t.Fatalf("state = %+v", s)
			}
			return
		}
		time.Sleep(50 * time.Millisecond)
	}
	t.Fatalf("the silent server is still first: %+v", fw.Status())
}

// A name that takes long somewhere is no reason to leave a server.
func TestForward_OneSlowNameDoesNotMoveTheHome(t *testing.T) {
	f := newFakeNet()
	f.plainServer(t, "9.9.9.9:53", func(name string, _ bool) (string, dnsmessage.RCode, int, bool) {
		return "192.0.2.1", 0, 1, strings.HasPrefix(name, "slow")
	})
	f.plainServer(t, "8.8.8.8:53", always("192.0.2.2"))
	fw, at := serve(t, f, Finder{}, plainAt("9.9.9.9"), plainAt("8.8.8.8"))
	for range 5 {
		if got := firstIP(askAt(t, "udp", at, "slow.example")); got != "192.0.2.2" {
			t.Fatalf("got %q", got)
		}
	}
	time.Sleep(200 * time.Millisecond)
	if s := fw.Status()["foreign"]; !s[0].InUse {
		t.Errorf("a slow name moved the home: %+v", s)
	}
}

func TestForward_AFailingServerIsLeftAtOnce(t *testing.T) {
	f := newFakeNet()
	f.plainServer(t, "9.9.9.9:53", func(string, bool) (string, dnsmessage.RCode, int, bool) {
		return "", dnsmessage.RCodeServerFailure, 0, false
	})
	f.plainServer(t, "8.8.8.8:53", always("192.0.2.2"))
	_, at := serve(t, f, Finder{}, plainAt("9.9.9.9"), plainAt("8.8.8.8"))
	if got := firstIP(askAt(t, "udp", at, "example.com")); got != "192.0.2.2" {
		t.Errorf("got %q", got)
	}
}

func TestForward_NoSuchNameIsAnAnswer(t *testing.T) {
	f := newFakeNet()
	f.plainServer(t, "9.9.9.9:53", func(string, bool) (string, dnsmessage.RCode, int, bool) {
		return "", dnsmessage.RCodeNameError, 0, false
	})
	f.plainServer(t, "8.8.8.8:53", always("192.0.2.2"))
	_, at := serve(t, f, Finder{}, plainAt("9.9.9.9"), plainAt("8.8.8.8"))
	if m := askAt(t, "udp", at, "nope.example"); m.RCode != dnsmessage.RCodeNameError {
		t.Errorf("rcode = %v", m.RCode)
	}
}

// The VPN is down: the kernel has no route, and the home hears so right away.
func TestForward_WithNoWayOutItFailsFast(t *testing.T) {
	f := newFakeNet()
	f.dead.Store(true)
	fw, at := serve(t, f, Finder{}, plainAt("9.9.9.9"), plainAt("8.8.8.8"))
	begin := time.Now()
	if m := askAt(t, "udp", at, "example.com"); m.RCode != dnsmessage.RCodeServerFailure {
		t.Errorf("rcode = %v", m.RCode)
	}
	if took := time.Since(begin); took > time.Second {
		t.Errorf("took %v", took)
	}
	if s := fw.Status()["foreign"]; s[0].Why != WhyBlocked || s[0].InUse {
		t.Errorf("state = %+v", s)
	}
}

// Nobody answered lately, so nobody is waited for in turn.
func TestForward_WhenAllAreSilentItSaysSoSoonAndSeesTheFirstOneBack(t *testing.T) {
	f := newFakeNet()
	var back atomic.Bool
	f.plainServer(t, "9.9.9.9:53", silent)
	f.plainServer(t, "8.8.8.8:53", func(name string, tcp bool) (string, dnsmessage.RCode, int, bool) {
		return "192.0.2.2", 0, 0, !back.Load()
	})
	fw, at := serve(t, f, Finder{}, plainAt("9.9.9.9"), plainAt("8.8.8.8"))
	for _, m := range fw.groups[0].members {
		m.missed(WhySilent)
		m.missed(WhySilent)
	}
	begin := time.Now()
	if m := askAt(t, "udp", at, "example.com"); m.RCode != dnsmessage.RCodeServerFailure {
		t.Errorf("rcode = %v", m.RCode)
	}
	if took := time.Since(begin); took > giveUpSoon+time.Second {
		t.Errorf("took %v", took)
	}
	back.Store(true)
	begin = time.Now()
	if got := firstIP(askAt(t, "udp", at, "example.com")); got != "192.0.2.2" || time.Since(begin) > time.Second {
		t.Errorf("got %q after %v", got, time.Since(begin))
	}
}

// The time can run out just as a question is sent again.
func TestPlain_StopsWhenTheTimeIsUp(t *testing.T) {
	f := newFakeNet()
	f.plainServer(t, "9.9.9.9:53", silent)
	g := newTrusting(t, f, Finder{}, nil, plainAt("9.9.9.9"))
	q, err := question("example.com", dnsmessage.TypeA)
	if err != nil {
		t.Fatal(err)
	}
	var late atomic.Int32
	var wg sync.WaitGroup
	for range 300 {
		wg.Go(func() {
			ctx, cancel := context.WithTimeout(context.Background(), resendAfter)
			defer cancel()
			begin := time.Now()
			_, _ = g.members[0].up.exchange(ctx, q)
			if time.Since(begin) > resendAfter+700*time.Millisecond {
				late.Add(1)
			}
		})
	}
	wg.Wait()
	if n := late.Load(); n > 0 {
		t.Errorf("%d of 300 waited for another round", n)
	}
}

func TestForward_ALongAnswerSwitchesToTCP(t *testing.T) {
	f := newFakeNet()
	f.plainServer(t, "9.9.9.9:53", func(string, bool) (string, dnsmessage.RCode, int, bool) { return "192.0.2.1", 0, 60, false })
	_, at := serve(t, f, Finder{}, plainAt("9.9.9.9"))
	if m := askAt(t, "udp", at, "long.example"); !m.Truncated || len(m.Answers) != 0 {
		t.Errorf("udp: truncated=%v answers=%d", m.Truncated, len(m.Answers))
	}
	if m := askAt(t, "tcp", at, "long.example"); m.Truncated || len(m.Answers) != 60 {
		t.Errorf("tcp: truncated=%v answers=%d", m.Truncated, len(m.Answers))
	}
}

// certFor borrows httptest's certificate, which is for example.com.
func certFor(t *testing.T) (tls.Certificate, *x509.CertPool) {
	t.Helper()
	s := httptest.NewUnstartedServer(nil)
	s.StartTLS()
	defer s.Close()
	pool := x509.NewCertPool()
	pool.AddCert(s.Certificate())
	return s.TLS.Certificates[0], pool
}

func trust(fw *Forwarder, pool *x509.CertPool) {
	for _, m := range fw.groups[0].members {
		m.up.mu.Lock()
		m.up.tls.RootCAs = pool
		m.up.mu.Unlock()
	}
}

func newTrusting(t *testing.T, f *fakeNet, finder Finder, pool *x509.CertPool, s ...Server) *group {
	t.Helper()
	fw, err := New(Config{Finder: finder, Groups: []Group{{Name: "foreign", Mark: testMark, Probe: "com", Servers: s}}},
		Options{Dial: f.dial, hedge: 300 * time.Millisecond, NamesPath: filepath.Join(t.TempDir(), "names.json")})
	if err != nil {
		t.Fatal(err)
	}
	if pool != nil {
		trust(fw, pool)
	}
	return fw.groups[0]
}

func groupIP(t *testing.T, g *group, name string) (string, error) {
	t.Helper()
	q, err := question(name, dnsmessage.TypeA)
	if err != nil {
		t.Fatal(err)
	}
	r, err := g.ask(context.Background(), q)
	if err != nil {
		return "", err
	}
	if !answers(q, r) {
		t.Fatal("not the answer to this question")
	}
	a, err := addresses(r)
	if err != nil || len(a) == 0 {
		return "", err
	}
	return a[0].String(), nil
}

func TestTLS_AsksOverOneConnectionAndChecksTheName(t *testing.T) {
	cert, pool := certFor(t)
	f := newFakeNet()
	ln, err := tls.Listen("tcp4", "127.0.0.1:0", &tls.Config{Certificates: []tls.Certificate{cert}})
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	go serveStream(t, ln, always("192.0.2.7"))
	f.hosts["9.9.9.9:853"] = ln.Addr().String()

	s := Server{ID: "tls://example.com", Kind: KindTLS, Host: "example.com", Addrs: []string{"9.9.9.9"}, Port: 853}
	g := newTrusting(t, f, Finder{}, pool, s)
	for range 3 {
		if ip, err := groupIP(t, g, "www.example.org"); err != nil || ip != "192.0.2.7" {
			t.Fatalf("got %q, %v", ip, err)
		}
	}
	if n := f.asked("9.9.9.9:853"); n != 1 {
		t.Errorf("opened %d connections for three questions", n)
	}

	// The same machine under another name is somebody else.
	s.Host = "dns.quad9.net"
	g = newTrusting(t, f, Finder{}, pool, s)
	if _, err := groupIP(t, g, "www.example.org"); err == nil || why(err) != WhyTLS {
		t.Errorf("a wrong certificate was accepted: %v", err)
	}
}

func dohServer(t *testing.T, ip string, hits *atomic.Int32) *httptest.Server {
	s := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits.Add(1)
		q, _ := io.ReadAll(r.Body)
		if r.URL.Path != "/dns-query" || r.Header.Get("Content-Type") != dnsType || !bytes.Equal(q[:2], []byte{0, 0}) {
			t.Errorf("request = %s %v id %x", r.URL, r.Header, q[:2])
		}
		if ua := r.Header.Get("User-Agent"); ua != "" {
			t.Errorf("says who asks: %q", ua)
		}
		w.Header().Set("Content-Type", dnsType)
		_, _ = w.Write(reply1(t, q, always(ip), true))
	}))
	s.EnableHTTP2 = true
	s.StartTLS()
	t.Cleanup(s.Close)
	return s
}

// The server's own name is looked up inside the way its suffix asks for.
func TestHTTPS_FindsItsServerInsideTheRightWay(t *testing.T) {
	_, pool := certFor(t)
	f := newFakeNet()
	var hits atomic.Int32
	doh := dohServer(t, "192.0.2.9", &hits)
	f.hosts["203.0.113.5:443"] = strings.TrimPrefix(doh.URL, "https://")
	f.plainServer(t, "1.1.1.1:53", always("203.0.113.5"))
	f.plainServer(t, "217.218.127.127:53", always("203.0.113.5"))
	finder := Finder{DomesticSuffixes: []string{"ir"},
		Foreign:  Path{Mark: testMark, Servers: []string{"1.1.1.1"}},
		Domestic: Path{Mark: 0x10000, Servers: []string{"217.218.127.127"}}}

	s := Server{ID: "https://example.com/dns-query", Kind: KindHTTPS, Host: "example.com", Port: 443, Path: "/dns-query"}
	g := newTrusting(t, f, finder, pool, s)
	for range 3 {
		if ip, err := groupIP(t, g, "www.example.org"); err != nil || ip != "192.0.2.9" {
			t.Fatalf("got %q, %v", ip, err)
		}
	}
	if hits.Load() != 3 || f.asked("203.0.113.5:443") != 1 || f.asked("1.1.1.1:53") != 1 {
		t.Errorf("hits %d, dials %v", hits.Load(), f.dials)
	}
	if f.asked("217.218.127.127:53") != 0 || f.marks[0x10000] != 0 {
		t.Error("a foreign name was looked up on the home line")
	}
	// It is remembered over a restart, even when nobody can be asked.
	again := newFinder(finder, func(context.Context, string, string, Via) (net.Conn, error) { return nil, errNoWay }, g.names.path)
	if ips, err := again.find(context.Background(), "example.com"); err != nil || len(ips) != 1 || ips[0] != "203.0.113.5" {
		t.Errorf("forgot the address: %v, %v", ips, err)
	}
	if ips, err := g.names.find(context.Background(), "dns.example.ir"); err != nil || len(ips) != 1 {
		t.Errorf("domestic name: %v, %v", ips, err)
	}
	if f.asked("217.218.127.127:53") != 1 {
		t.Error("a domestic name wasn't looked up on the home line")
	}
}

func TestDial_RefusesWithoutAWayOut(t *testing.T) {
	if _, err := Dial(context.Background(), "udp4", "127.0.0.1:53", Via{}); why(err) != WhyBlocked {
		t.Errorf("err = %v", err)
	}
}

func TestQuestionEnd_BrokenMessages(t *testing.T) {
	good, _ := question("example.com", dnsmessage.TypeA)
	if questionEnd(good) != len(good) {
		t.Errorf("end = %d of %d", questionEnd(good), len(good))
	}
	for i := range good {
		if questionEnd(good[:i]) != 0 {
			t.Errorf("a message cut at %d passes", i)
		}
	}
	loop := append([]byte(nil), good...)
	loop[headerLen] = 0xc0
	if questionEnd(loop) != 0 {
		t.Error("a pointer in the question passes")
	}
}

func FuzzAnswer(f *testing.F) {
	q, _ := question("example.com", dnsmessage.TypeA)
	f.Add(q)
	f.Fuzz(func(_ *testing.T, b []byte) {
		if questionEnd(b) > 0 {
			_ = bare(b, 2, true)
			_ = udpLimit(b)
			_ = answers(b, b)
		}
	})
}
