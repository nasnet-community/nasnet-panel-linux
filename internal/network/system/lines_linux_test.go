package system

import (
	"context"
	"encoding/binary"
	"net"
	"net/netip"
	"testing"
	"time"

	"golang.org/x/sys/unix"
)

func TestParseHopError(t *testing.T) {
	msg := func(origin, kind, code byte, from netip.Addr) []byte {
		b := make([]byte, 32)
		b[4], b[5], b[6] = origin, kind, code
		binary.NativeEndian.PutUint16(b[16:], unix.AF_INET)
		copy(b[20:], from.AsSlice())
		return b
	}
	modem := netip.MustParseAddr("192.168.1.1")
	for name, tc := range map[string]struct {
		in   []byte
		want HopAnswer
		ok   bool
	}{
		"ran out of hops":        {msg(unix.SO_EE_ORIGIN_ICMP, 11, 0, modem), HopAnswer{Expired: true, From: modem}, true},
		"never put together":     {msg(unix.SO_EE_ORIGIN_ICMP, 11, 1, modem), HopAnswer{From: modem}, true},
		"no way there":           {msg(unix.SO_EE_ORIGIN_ICMP, 3, 1, modem), HopAnswer{From: modem}, true},
		"the kernel's own error": {msg(unix.SO_EE_ORIGIN_LOCAL, 11, 0, modem), HopAnswer{}, false},
		"cut short":              {make([]byte, 16), HopAnswer{}, false},
	} {
		if got, ok := parseHopError(tc.in); got != tc.want || ok != tc.ok {
			t.Errorf("%s: %+v, %v", name, got, ok)
		}
	}
}

func TestHop_OnThisBox(t *testing.T) {
	l, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	open := l.Addr().(*net.TCPAddr).AddrPort()
	for _, what := range []string{"open", "closed"} {
		got, err := netlinkLines{}.Hop(context.Background(), HopTry{IfName: "lo", To: open, TTL: 1, Wait: 2 * time.Second})
		if err != nil || !got.Ended || got.Expired {
			t.Errorf("a port that is %s: %+v, %v", what, got, err)
		}
		_ = l.Close()
	}
}
