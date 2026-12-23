// SPDX-License-Identifier: AGPL-3.0-or-later

package main

import (
	"context"
	"errors"
	"net"
	"sync"
	"testing"
	"time"

	xnet "github.com/xtls/xray-core/common/net"
	"github.com/xtls/xray-core/common/session"

	"github.com/nasnet-community/nasnet-panel-linux/internal/remotenodes/bridgespec"
)

// clock is a time source a test moves by hand.
type clock struct {
	mu sync.Mutex
	t  time.Time
}

func newClock() *clock { return &clock{t: time.Date(2026, 10, 30, 12, 0, 0, 0, time.UTC)} }

func (c *clock) Now() time.Time {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.t
}

func (c *clock) Advance(d time.Duration) {
	c.mu.Lock()
	c.t = c.t.Add(d)
	c.mu.Unlock()
}

// tcpPair is two ends of a loopback connection.
func tcpPair(t testing.TB) (client, server *net.TCPConn) {
	t.Helper()
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer l.Close()
	accepted := make(chan *net.TCPConn, 1)
	go func() {
		c, err := l.Accept()
		if err != nil {
			accepted <- nil
			return
		}
		accepted <- c.(*net.TCPConn)
	}()
	c, err := net.Dial("tcp", l.Addr().String())
	if err != nil {
		t.Fatal(err)
	}
	server = <-accepted
	if server == nil {
		t.Fatal("accept failed")
	}
	t.Cleanup(func() { c.Close(); server.Close() })
	return c.(*net.TCPConn), server
}

func portalOf(s *bridgespec.Spec, i int) (xnet.Address, xnet.Destination) {
	n := s.Nodes[i]
	return xnet.ParseAddress(s.DialAddr), xnet.TCPDestination(xnet.ParseAddress(n.Addr), xnet.Port(n.Port))
}

func tunnelState(t *testing.T, tr *tracker, i int) (up bool, since time.Time) {
	t.Helper()
	tr.refresh()
	up, since, _ = tr.nodes[i].snapshot()
	return
}

func TestTunnelIsUpOnceItHasLastedAndBeenHeardFrom(t *testing.T) {
	clk := newClock()
	s := testSpec()
	tr := newTracker(s, clk.Now)
	start := clk.Now()

	if up, since := tunnelState(t, tr, 0); up || !since.Equal(start) {
		t.Fatalf("a tunnel never connected: up=%v since=%v, want down since the start", up, since)
	}

	client, server := tcpPair(t)
	src, dest := portalOf(s, 0)
	conn := tr.wrap(context.Background(), src, dest, client)
	link, ok := conn.(*linkConn)
	if !ok {
		t.Fatalf("a connection to the portal comes back as %T", conn)
	}

	// Just opened, nothing heard.
	if up, _ := tunnelState(t, tr, 0); up {
		t.Error("up the moment it opened")
	}

	// The portal speaks, but the link is young.
	server.Write([]byte("x"))
	if _, err := link.Read(make([]byte, 8)); err != nil {
		t.Fatal(err)
	}
	clk.Advance(upAfter - time.Second)
	if up, _ := tunnelState(t, tr, 0); up {
		t.Errorf("up after %s, which is less than %s", upAfter-time.Second, upAfter)
	}

	// Old enough, and heard from just now: up, since this moment.
	clk.Advance(time.Second)
	up, since := tunnelState(t, tr, 0)
	if !up || !since.Equal(clk.Now()) {
		t.Fatalf("up=%v since=%v, want up since %v", up, since, clk.Now())
	}
	firstUp := since

	// Quiet, but within the keepalive allowance (counted from the last
	// byte): still up, and since doesn't move.
	clk.Advance(staleAfter - upAfter)
	if up, since := tunnelState(t, tr, 0); !up || !since.Equal(firstUp) {
		t.Errorf("quiet but not stale: up=%v since=%v", up, since)
	}

	// Silent for too long: the connection is open but the tunnel is not.
	clk.Advance(2 * time.Second)
	up, since = tunnelState(t, tr, 0)
	if up || !since.Equal(clk.Now()) {
		t.Fatalf("stale: up=%v since=%v, want down since %v", up, since, clk.Now())
	}

	// It speaks again.
	server.Write([]byte("y"))
	if _, err := link.Read(make([]byte, 8)); err != nil {
		t.Fatal(err)
	}
	if up, _ := tunnelState(t, tr, 0); !up {
		t.Error("not up again after the portal spoke")
	}

	// Closing the connection takes the tunnel down.
	clk.Advance(time.Second)
	if err := link.Close(); err != nil {
		t.Fatal(err)
	}
	up, since = tunnelState(t, tr, 0)
	if up || !since.Equal(clk.Now()) {
		t.Fatalf("closed: up=%v since=%v", up, since)
	}
	link.Close() // a second close is harmless

	// The other node never moved.
	if up, since := tunnelState(t, tr, 1); up || !since.Equal(start) {
		t.Errorf("node 2: up=%v since=%v", up, since)
	}
}

// A connection that the portal refuses a moment after the handshake started
// must not show as up, even though it was heard from.
func TestShortLivedConnectionsNeverCount(t *testing.T) {
	clk := newClock()
	s := testSpec()
	tr := newTracker(s, clk.Now)
	start := clk.Now()

	client, server := tcpPair(t)
	src, dest := portalOf(s, 0)
	link := tr.wrap(context.Background(), src, dest, client).(*linkConn)
	server.Write([]byte("server hello"))
	link.Read(make([]byte, 32))
	clk.Advance(time.Second)
	if up, _ := tunnelState(t, tr, 0); up {
		t.Fatal("up after one second")
	}
	link.Close()
	clk.Advance(upAfter)
	if up, since := tunnelState(t, tr, 0); up || !since.Equal(start) {
		t.Fatalf("up=%v since=%v: a refused handshake changed the state", up, since)
	}
}

// With several connections the tunnel is up while any of them is.
func TestTunnelWithTwoConnections(t *testing.T) {
	clk := newClock()
	s := testSpec()
	tr := newTracker(s, clk.Now)
	src, dest := portalOf(s, 0)

	open := func() (*linkConn, *net.TCPConn) {
		c, srv := tcpPair(t)
		l := tr.wrap(context.Background(), src, dest, c).(*linkConn)
		srv.Write([]byte("x"))
		l.Read(make([]byte, 1))
		return l, srv
	}
	a, _ := open()
	clk.Advance(upAfter)
	if up, _ := tunnelState(t, tr, 0); !up {
		t.Fatal("not up with one connection")
	}
	b, _ := open()
	a.Close()
	if up, _ := tunnelState(t, tr, 0); up {
		// b is new: the tunnel is down until it has lasted.
		t.Fatal("up on a connection that is a moment old")
	}
	clk.Advance(upAfter)
	if up, _ := tunnelState(t, tr, 0); !up {
		t.Fatal("not up on the second connection")
	}
	b.Close()
	if up, _ := tunnelState(t, tr, 0); up {
		t.Fatal("up with no connection")
	}
}

func TestConnectionsThroughATunnel(t *testing.T) {
	clk := newClock()
	s := testSpec()
	tr := newTracker(s, clk.Now)
	via := func(tag string) context.Context {
		return session.ContextWithInbound(context.Background(), &session.Inbound{Tag: tag, Name: "vless-reverse"})
	}
	internet := xnet.TCPDestination(xnet.ParseAddress("93.184.216.34"), 443)
	flows := func(i int) int {
		_, _, n := tr.nodes[i].snapshot()
		return n
	}

	c1, _ := tcpPair(t)
	f1 := tr.wrap(via("rvs-from-n1"), nil, internet, c1)
	if _, ok := f1.(*flowConn); !ok || flows(0) != 1 || flows(1) != 0 {
		t.Fatalf("one flow on node 1: %T, counts %d/%d", f1, flows(0), flows(1))
	}
	c2, _ := tcpPair(t)
	f2 := tr.wrap(via("rvs-from-n1"), nil, internet, c2)
	c3, _ := tcpPair(t)
	f3 := tr.wrap(via("rvs-from-n2"), nil, internet, c3)
	if flows(0) != 2 || flows(1) != 1 {
		t.Fatalf("counts %d/%d, want 2/1", flows(0), flows(1))
	}

	f1.Close()
	f1.Close() // never counts down twice
	if flows(0) != 1 {
		t.Fatalf("node 1 has %d after one close", flows(0))
	}
	f2.Close()
	f3.Close()
	if flows(0) != 0 || flows(1) != 0 {
		t.Fatalf("counts %d/%d after closing all", flows(0), flows(1))
	}
}

// Anything that isn't a node's TCP traffic comes back as the very connection
// the core made: no wrapper, nothing counted.
func TestOtherSocketsAreLeftAlone(t *testing.T) {
	clk := newClock()
	s := testSpec()
	tr := newTracker(s, clk.Now)
	src, portal := portalOf(s, 0)
	internet := xnet.TCPDestination(xnet.ParseAddress("93.184.216.34"), 443)
	reverse := session.ContextWithInbound(context.Background(), &session.Inbound{Tag: "rvs-from-n1"})
	other := session.ContextWithInbound(context.Background(), &session.Inbound{Tag: "somebody-else"})

	tests := []struct {
		name string
		ctx  context.Context
		src  xnet.Address
		dest xnet.Destination
	}{
		{"flow with no inbound", context.Background(), nil, internet},
		{"flow on another inbound", other, nil, internet},
		{"the portal, from another address", context.Background(), xnet.ParseAddress("192.168.50.99"), portal},
		{"the portal, from no address", context.Background(), nil, portal},
		{"another port of the portal", context.Background(), src, xnet.TCPDestination(portal.Address, portal.Port+1)},
		{"a domain", context.Background(), src, xnet.TCPDestination(xnet.ParseAddress("portal.example"), portal.Port)},
		{"UDP to the portal's address", reverse, src, xnet.UDPDestination(portal.Address, portal.Port)},
		{"UDP on a node's tag", reverse, nil, xnet.UDPDestination(xnet.ParseAddress("1.1.1.1"), 53)},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			c, _ := tcpPair(t)
			if got := tr.wrap(tt.ctx, tt.src, tt.dest, c); got != net.Conn(c) {
				t.Fatalf("came back as %T", got)
			}
			tr.refresh()
			for i := range tr.nodes {
				if up, _, n := tr.nodes[i].snapshot(); up || n != 0 {
					t.Fatalf("node %d: up=%v flows=%d", i, up, n)
				}
			}
		})
	}

	// A connection that isn't TCP at all is also passed on as it is.
	a, b := net.Pipe()
	defer a.Close()
	defer b.Close()
	if got := tr.wrap(reverse, nil, internet, a); got != net.Conn(a) {
		t.Fatalf("a pipe came back as %T", got)
	}
}

// The wrapper sits in the core's system dialer: dial a real listener through
// it and the connection arrives as the tracker's.
func TestSystemDialerWraps(t *testing.T) {
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer l.Close()
	go func() {
		for {
			c, err := l.Accept()
			if err != nil {
				return
			}
			c.Write([]byte("hello"))
			defer c.Close()
		}
	}()
	port := uint16(l.Addr().(*net.TCPAddr).Port)

	s := testSpec()
	s.DialAddr, s.Exit.Addr = "127.0.0.1", "127.0.0.1"
	s.Nodes = s.Nodes[:1]
	s.Nodes[0].Addr, s.Nodes[0].Port = "127.0.0.1", port
	s.Exit.Blocked = []string{"10.0.0.0/8"}
	s.DNS.Servers = []string{"1.1.1.1"}
	tr := newTracker(s, time.Now)
	useTracker(tr)
	t.Cleanup(func() { useTracker(nil) })

	dest := xnet.TCPDestination(xnet.ParseAddress("127.0.0.1"), xnet.Port(port))
	conn, err := dialer.Dial(context.Background(), xnet.ParseAddress("127.0.0.1"), dest, nil)
	if err != nil {
		t.Fatal(err)
	}
	link, ok := conn.(*linkConn)
	if !ok {
		t.Fatalf("a tunnel dial came back as %T", conn)
	}
	buf := make([]byte, 5)
	if _, err := link.Read(buf); err != nil || string(buf) != "hello" {
		t.Fatalf("read %q, %v", buf, err)
	}
	link.Close()

	// With no tracker the same dial is a plain connection.
	useTracker(nil)
	conn, err = dialer.Dial(context.Background(), xnet.ParseAddress("127.0.0.1"), dest, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	if _, ok := conn.(*net.TCPConn); !ok {
		t.Fatalf("with no tracker the dial came back as %T", conn)
	}

	// A failed dial is just an error.
	l.Close()
	if _, err := dialer.Dial(context.Background(), xnet.ParseAddress("127.0.0.1"), dest, nil); err == nil {
		t.Fatal("dialed a closed port")
	}
}

// A connection that has gone silent for good is closed, so the core notices
// and dials the portal again; one that is only stale is left to come back.
func TestADeadConnectionIsClosedSoTheCoreDialsAgain(t *testing.T) {
	clk := newClock()
	s := testSpec()
	tr := newTracker(s, clk.Now)
	src, dest := portalOf(s, 0)

	client, server := tcpPair(t)
	link := tr.wrap(context.Background(), src, dest, client).(*linkConn)
	server.Write([]byte("x"))
	if _, err := link.Read(make([]byte, 8)); err != nil {
		t.Fatal(err)
	}
	// a second one that never hears a thing
	quiet, _ := tcpPair(t)
	mute := tr.wrap(context.Background(), src, dest, quiet).(*linkConn)

	clk.Advance(upAfter)
	if up, _ := tunnelState(t, tr, 0); !up {
		t.Fatal("not up after the portal spoke")
	}

	// stale but not dead: down, and still open
	clk.Advance(staleAfter + time.Second)
	if up, _ := tunnelState(t, tr, 0); up {
		t.Fatal("up while stale")
	}
	if _, err := server.Write([]byte("y")); err != nil {
		t.Fatal(err)
	}
	if _, err := link.Read(make([]byte, 8)); err != nil {
		t.Fatalf("a stale connection was closed: %v", err)
	}
	if up, _ := tunnelState(t, tr, 0); !up {
		t.Error("not up again once it spoke")
	}

	// silent past deadAfter: both are closed and gone from the tunnel
	clk.Advance(deadAfter + time.Second)
	if up, _ := tunnelState(t, tr, 0); up {
		t.Error("up with only dead connections")
	}
	for name, l := range map[string]*linkConn{"the one that spoke": link, "the one that never did": mute} {
		// a deadline, so a connection left open fails the test instead of hanging it
		_ = l.SetReadDeadline(time.Now().Add(2 * time.Second))
		if _, err := l.Read(make([]byte, 8)); !errors.Is(err, net.ErrClosed) {
			t.Errorf("%s: read after it died = %v, want it closed", name, err)
		}
	}
	tr.nodes[0].mu.Lock()
	left := len(tr.nodes[0].links)
	tr.nodes[0].mu.Unlock()
	if left != 0 {
		t.Errorf("%d connections still on the tunnel", left)
	}
}

// The portal moves its keepalives to a new connection once one has carried 256
// flows, and the flows left on the old one may say nothing for minutes. So a
// quiet connection stays open while another one still hears the portal, and
// both are closed only when the whole tunnel has gone silent.
func TestAQuietConnectionStaysOpenWhileAnotherHearsThePortal(t *testing.T) {
	clk := newClock()
	s := testSpec()
	tr := newTracker(s, clk.Now)
	src, dest := portalOf(s, 0)

	oldEnd, oldPeer := tcpPair(t)
	drained := tr.wrap(context.Background(), src, dest, oldEnd).(*linkConn)
	newEnd, newPeer := tcpPair(t)
	fresh := tr.wrap(context.Background(), src, dest, newEnd).(*linkConn)
	hear := func(l *linkConn, peer *net.TCPConn) {
		t.Helper()
		if _, err := peer.Write([]byte("x")); err != nil {
			t.Fatal(err)
		}
		if _, err := l.Read(make([]byte, 8)); err != nil {
			t.Fatalf("read: %v", err)
		}
	}
	hear(drained, oldPeer)
	hear(fresh, newPeer)

	// the old one hears nothing more, the new one a keepalive every ten seconds
	for elapsed := time.Duration(0); elapsed < 3*deadAfter; elapsed += 10 * time.Second {
		clk.Advance(10 * time.Second)
		hear(fresh, newPeer)
		if up, _ := tunnelState(t, tr, 0); !up {
			t.Fatalf("down %s in, while the portal speaks", elapsed)
		}
	}
	// and still carries what goes down it
	if _, err := drained.Write([]byte("down")); err != nil {
		t.Fatalf("the quiet connection was closed: %v", err)
	}
	got := make([]byte, 8)
	_ = oldPeer.SetReadDeadline(time.Now().Add(2 * time.Second))
	if n, err := oldPeer.Read(got); err != nil || string(got[:n]) != "down" {
		t.Fatalf("the far end read %q, %v", got[:n], err)
	}

	// the portal goes silent everywhere: both are closed
	clk.Advance(deadAfter + time.Second)
	if up, _ := tunnelState(t, tr, 0); up {
		t.Error("up with only dead connections")
	}
	for name, l := range map[string]*linkConn{"the old one": drained, "the new one": fresh} {
		_ = l.SetReadDeadline(time.Now().Add(2 * time.Second))
		if _, err := l.Read(make([]byte, 8)); !errors.Is(err, net.ErrClosed) {
			t.Errorf("%s: read after the tunnel went silent = %v, want it closed", name, err)
		}
	}
}

// Through an outbound, the socket a node's flow opens goes to the outbound's
// server, from the outbound address, and counts for the node as one to the
// internet would. The check's own sockets carry no flow and count for nobody,
// and neither do xhttp's, which carry every flow to their server at once.
func TestAnOutboundsSocketsCountLikeTheExits(t *testing.T) {
	clk := newClock()
	all := testOutbounds()
	s := outboundSpec(all["socks"])
	shared := all["vless over xhttp"]
	shared.Tag, shared.Addr = "out-2.", "198.51.100.8"
	s.Outbounds = append(s.Outbounds, shared)
	tr := newTracker(s, clk.Now)
	from := xnet.ParseAddress(s.OutboundAddr)
	server := func(o bridgespec.Outbound) xnet.Destination {
		return xnet.TCPDestination(xnet.ParseAddress(o.Addr), xnet.Port(o.Port))
	}
	node := session.ContextWithInbound(context.Background(), &session.Inbound{Tag: "rvs-from-n1"})
	flows := func() int {
		_, _, n := tr.nodes[0].snapshot()
		return n
	}

	c, _ := tcpPair(t)
	f := tr.wrap(node, from, server(s.Outbounds[0]), c)
	if _, ok := f.(*flowConn); !ok || flows() != 1 {
		t.Fatalf("a node's socket to its outbound came back as %T, %d flow(s)", f, flows())
	}
	f.Close()
	if flows() != 0 {
		t.Fatalf("%d flow(s) after it closed", flows())
	}

	for _, tt := range []struct {
		name string
		ctx  context.Context
		to   xnet.Destination
	}{
		{"xhttp's socket for a node", node, server(shared)},
		{"the check's socket", context.Background(), server(s.Outbounds[0])},
	} {
		t.Run(tt.name, func(t *testing.T) {
			c, _ := tcpPair(t)
			if got := tr.wrap(tt.ctx, from, tt.to, c); got != net.Conn(c) || flows() != 0 {
				t.Fatalf("came back as %T, %d flow(s)", got, flows())
			}
		})
	}
}

// The entry's clients leave xhttp's sockets alone too: one belongs to no
// client, and closing it with a client would cut the others.
func TestAnEntryClientLeavesXHTTPsSocketsAlone(t *testing.T) {
	clk := newClock()
	s := localSpec()
	o := testOutbounds()["vless over xhttp"]
	o.Tag = "out-1."
	s.Outbounds, s.OutboundAddr, s.Local.Via = []bridgespec.Outbound{o}, "192.168.150.80", o.Tag
	tr := newTracker(s, clk.Now)
	tr.local.allow(map[string]string{s.Local.Clients[0].Email: s.Local.Clients[0].UUID})

	clientConn, _ := tcpPair(t)
	ctx := session.ContextWithInbound(context.Background(), inboundOf(s.Local.Clients[0].Email, s.Local.Clients[0].UUID, "203.0.113.50", clientConn))
	c, _ := tcpPair(t)
	to := xnet.TCPDestination(xnet.ParseAddress(o.Addr), xnet.Port(o.Port))
	if got := tr.wrap(ctx, xnet.ParseAddress(s.OutboundAddr), to, c); got != net.Conn(c) {
		t.Fatalf("came back as %T", got)
	}
	if n, _, _ := tr.local.snapshot(s.Local.Clients[0].Email); n != 0 {
		t.Errorf("the client has %d connection(s) on xhttp's socket", n)
	}
}

// A server at the very address and port of a portal is no tunnel when the
// socket leaves from the outbound address, which the spec keeps apart from the
// dial address.
func TestAnOutboundsSocketIsNoTunnel(t *testing.T) {
	clk := newClock()
	s := outboundSpec(testOutbounds()["socks"])
	s.Outbounds[0].Addr, s.Outbounds[0].Port = s.Nodes[0].Addr, s.Nodes[0].Port
	tr := newTracker(s, clk.Now)
	_, portal := portalOf(s, 0)
	c, _ := tcpPair(t)
	if got := tr.wrap(context.Background(), xnet.ParseAddress(s.OutboundAddr), portal, c); got != net.Conn(c) {
		t.Fatalf("came back as %T", got)
	}
	if up, _ := tunnelState(t, tr, 0); up {
		t.Error("the tunnel reads as up")
	}
	tr.nodes[0].mu.Lock()
	links := len(tr.nodes[0].links)
	tr.nodes[0].mu.Unlock()
	if links != 0 {
		t.Errorf("%d link(s) on the tunnel", links)
	}
}
