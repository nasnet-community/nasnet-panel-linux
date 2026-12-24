package system

import (
	"context"
	"encoding/binary"
	"errors"
	"net"
	"net/netip"
	"os"
	"sync"
	"testing"
	"time"
)

var testMAC = net.HardwareAddr{2, 0, 0, 0, 0, 1}

// fakeDHCP is a home router's DHCP server on the other end of the cable.
type fakeDHCP struct {
	mu     sync.Mutex
	queue  [][]byte
	seen   []byte
	naks   int
	silent int // how many packets to swallow first
	opts   []byte
	asked  func() bool // somebody wants the address: does it answer?
}

func (f *fakeDHCP) Send(pkt []byte) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	body, ok := unwrapUDP(pkt, dhcpServerPort)
	if !ok {
		return errors.New("not a DHCP packet")
	}
	kind := body[242]
	f.seen = append(f.seen, kind)
	if f.silent > 0 {
		f.silent--
		return nil
	}
	reply := byte(dhcpOffer)
	if kind == dhcpRequest {
		if f.asked != nil && !f.asked() {
			return nil
		}
		reply = dhcpAck
		if f.naks > 0 {
			f.naks--
			reply = dhcpNak
		}
	}
	r := make([]byte, 240)
	r[0] = 2
	copy(r[4:8], body[4:8])
	copy(r[16:20], []byte{192, 168, 1, 34})
	copy(r[28:34], body[28:34])
	copy(r[236:], dhcpCookie[:])
	r = append(r, 53, 1, reply, 54, 4, 192, 168, 1, 1)
	r = append(append(r, f.opts...), 255)

	// Noise first: another client's answer must not be taken for ours
	other := append([]byte(nil), r...)
	binary.BigEndian.PutUint32(other[4:], 7)
	copy(other[16:20], []byte{10, 9, 9, 9})
	from, to := netip.MustParseAddr("192.168.1.1"), netip.MustParseAddr("192.168.1.34")
	f.queue = append(f.queue, []byte("junk"),
		wrapUDP(from, to, dhcpServerPort, dhcpClientPort, other),
		wrapUDP(from, to, dhcpServerPort, dhcpClientPort, r))
	return nil
}

func (f *fakeDHCP) Recv(until time.Time) ([]byte, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if len(f.queue) == 0 {
		time.Sleep(min(time.Until(until), 2*time.Millisecond))
		return nil, os.ErrDeadlineExceeded
	}
	p := f.queue[0]
	f.queue = f.queue[1:]
	return p, nil
}

func fastDHCP(t *testing.T) {
	t.Helper()
	old := dhcpWaits
	dhcpWaits = []time.Duration{20 * time.Millisecond, 20 * time.Millisecond}
	t.Cleanup(func() { dhcpWaits = old })
}

func TestAskDHCP(t *testing.T) {
	fastDHCP(t)
	f := &fakeDHCP{silent: 1, opts: []byte{1, 4, 255, 255, 252, 0, 3, 4, 192, 168, 0, 1,
		6, 8, 192, 168, 0, 1, 8, 8, 8, 8}}
	l, err := askDHCP(context.Background(), f, testMAC)
	if err != nil {
		t.Fatal(err)
	}
	if l.Addr != netip.MustParsePrefix("192.168.1.34/22") || l.Gateway.String() != "192.168.0.1" ||
		l.Server.String() != "192.168.1.1" || len(l.DNS) != 2 {
		t.Errorf("lease = %+v", l)
	}
	if string(f.seen) != string([]byte{dhcpDiscover, dhcpDiscover, dhcpRequest}) {
		t.Errorf("sent %v", f.seen)
	}
}

func TestAskDHCP_StartsOverAfterANo(t *testing.T) {
	fastDHCP(t)
	f := &fakeDHCP{naks: 1}
	if _, err := askDHCP(context.Background(), f, testMAC); err != nil {
		t.Fatal(err)
	}
	if string(f.seen) != string([]byte{dhcpDiscover, dhcpRequest, dhcpDiscover, dhcpRequest}) {
		t.Errorf("sent %v", f.seen)
	}
}

func TestAskDHCP_NobodyThere(t *testing.T) {
	fastDHCP(t)
	if _, err := askDHCP(context.Background(), &fakeDHCP{silent: 99}, testMAC); !errors.Is(err, ErrNoDHCP) {
		t.Errorf("err = %v", err)
	}
}

func TestAskDHCP_StopsAtOnce(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	time.AfterFunc(20*time.Millisecond, cancel)
	start := time.Now()
	if _, err := askDHCP(ctx, &fakeDHCP{silent: 99}, testMAC); !errors.Is(err, context.Canceled) {
		t.Errorf("err = %v", err)
	}
	if time.Since(start) > time.Second {
		t.Error("a stop waited for the server")
	}
}

// By then the modem has written the address down for us. Only who knows about it
// can hand it back.
func TestAskDHCP_StoppedAfterItAsked(t *testing.T) {
	ask := func(answers bool) (*DHCPLease, error) {
		ctx, cancel := context.WithCancel(context.Background())
		defer cancel()
		return askDHCP(ctx, &fakeDHCP{asked: func() bool { cancel(); return answers }}, testMAC)
	}
	if l, err := ask(true); err != nil || l.Addr.Addr().String() != "192.168.1.34" {
		t.Errorf("lease = %+v, %v", l, err)
	}
	start := time.Now()
	if _, err := ask(false); !errors.Is(err, context.Canceled) || time.Since(start) > 2*dhcpLate {
		t.Errorf("err = %v after %s", err, time.Since(start))
	}
}

func TestParseDHCP_RouterFromClasslessRoutes(t *testing.T) {
	fastDHCP(t)
	f := &fakeDHCP{opts: []byte{121, 13, 24, 10, 0, 0, 10, 0, 0, 1, 0, 100, 64, 0, 1}}
	l, err := askDHCP(context.Background(), f, testMAC)
	if err != nil {
		t.Fatal(err)
	}
	if l.Gateway.String() != "100.64.0.1" {
		t.Errorf("gateway = %v", l.Gateway)
	}
}

// Whatever is on the cable gets to talk to this parser.
func FuzzParseDHCP(f *testing.F) {
	f.Add([]byte{})
	f.Add(wrapUDP(netip.IPv4Unspecified(), netip.IPv4Unspecified(), 67, 68,
		dhcpMessage{Type: dhcpOffer, MAC: testMAC}.encode()))
	f.Fuzz(func(t *testing.T, b []byte) {
		if body, ok := unwrapUDP(b, dhcpClientPort); ok {
			parseDHCP(body, 0, testMAC)
		}
		parseDHCP(b, 0, testMAC)
		classlessDefault(b)
	})
}

func TestWrapUDP_Checksums(t *testing.T) {
	p := wrapUDP(netip.MustParseAddr("10.0.0.1"), netip.MustParseAddr("10.0.0.2"), 68, 67, []byte("odd"))
	if foldSum(onesSum(0, p[:20])) != 0 {
		t.Error("bad IP checksum")
	}
	if foldSum(onesSum(onesSum(uint32(17+len(p)-20), p[12:20]), p[20:])) != 0 {
		t.Error("bad UDP checksum")
	}
}
