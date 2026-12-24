package system

import (
	"context"
	"io"
	"net"
	"net/netip"
	"os"
	"testing"
	"time"
)

func TestEndTCP_OnlyThatAddressAndPort(t *testing.T) {
	if os.Geteuid() != 0 {
		t.Skip("needs root")
	}
	ctx := context.Background()
	// Two addresses with the same port, and a second port on the first one.
	listen := func(at string) (net.Listener, netip.AddrPort) {
		t.Helper()
		l, err := net.Listen("tcp4", at)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = l.Close() })
		return l, l.Addr().(*net.TCPAddr).AddrPort()
	}
	open := func(l net.Listener) (mine, theirs net.Conn) {
		t.Helper()
		mine, err := net.Dial("tcp4", l.Addr().String())
		if err != nil {
			t.Fatal(err)
		}
		theirs, err = l.Accept()
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _, _ = mine.Close(), theirs.Close() })
		return mine, theirs
	}
	works := func(from, to net.Conn) bool {
		b := make([]byte, 1)
		_ = to.SetReadDeadline(time.Now().Add(2 * time.Second))
		_, werr := from.Write([]byte("x"))
		_, rerr := io.ReadFull(to, b)
		return werr == nil && rerr == nil
	}

	vps, at := listen("127.0.0.1:0")
	otherAddr, _ := listen(netip.AddrPortFrom(netip.MustParseAddr("127.0.0.2"), at.Port()).String())
	otherPort, _ := listen("127.0.0.1:0")
	first, firstEnd := open(vps)
	second, _ := open(vps)
	a, aEnd := open(otherAddr)
	p, pEnd := open(otherPort)

	if n, err := EndTCP(ctx, nil); n != 0 || err != nil || !works(first, firstEnd) {
		t.Fatalf("with nowhere named it ended %d, %v", n, err)
	}
	gone, cancel := context.WithCancel(ctx)
	cancel()
	if n, err := EndTCP(gone, []netip.AddrPort{at}); n != 0 || err == nil || !works(first, firstEnd) {
		t.Fatalf("out of time it ended %d, %v", n, err)
	}

	n, err := EndTCP(ctx, []netip.AddrPort{at})
	if err != nil || n != 2 {
		t.Fatalf("ended %d, %v, want the 2 to that place", n, err)
	}
	for _, c := range []net.Conn{first, second, firstEnd} {
		_ = c.SetReadDeadline(time.Now().Add(2 * time.Second))
		_, err := c.Read(make([]byte, 1))
		if ne, ok := err.(net.Error); err == nil || (ok && ne.Timeout()) {
			t.Errorf("%s still waits: %v", c.LocalAddr(), err)
		}
	}
	if !works(a, aEnd) || !works(p, pEnd) {
		t.Error("another address or another port was cut off too")
	}
	if n, err := EndTCP(ctx, []netip.AddrPort{at}); n != 0 || err != nil {
		t.Errorf("a second time it ended %d, %v", n, err)
	}
}
