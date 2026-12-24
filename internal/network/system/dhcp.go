package system

import (
	"context"
	"encoding/binary"
	"errors"
	"fmt"
	"math/rand/v2"
	"net"
	"net/netip"
	"time"
)

// DHCPLease is what a line's own router hands out.
type DHCPLease struct {
	Addr    netip.Prefix
	Gateway netip.Addr
	DNS     []netip.Addr
	Server  netip.Addr
}

// ErrNoDHCP means nobody on that cable hands out addresses.
var ErrNoDHCP = errors.New("nobody answered the address request")

const (
	dhcpDiscover = 1
	dhcpOffer    = 2
	dhcpRequest  = 3
	dhcpAck      = 5
	dhcpNak      = 6
	dhcpRelease  = 7

	dhcpClientPort = 68
	dhcpServerPort = 67
)

var dhcpCookie = [4]byte{99, 130, 83, 99}

type dhcpMessage struct {
	Type   byte
	XID    uint32
	MAC    net.HardwareAddr
	CIAddr netip.Addr // set on a release only
	Wanted netip.Addr
	Server netip.Addr
}

func (m dhcpMessage) encode() []byte {
	b := make([]byte, 240, 300)
	b[0], b[1], b[2] = 1, 1, 6
	binary.BigEndian.PutUint32(b[4:], m.XID)
	if m.CIAddr.Is4() {
		copy(b[12:16], m.CIAddr.AsSlice())
	}
	copy(b[28:34], m.MAC)
	copy(b[236:240], dhcpCookie[:])

	b = append(b, 53, 1, m.Type)
	if m.Wanted.Is4() {
		b = append(append(b, 50, 4), m.Wanted.AsSlice()...)
	}
	if m.Server.Is4() {
		b = append(append(b, 54, 4), m.Server.AsSlice()...)
	}
	if m.Type == dhcpDiscover || m.Type == dhcpRequest {
		// mask, router, DNS, classless routes
		b = append(b, 55, 4, 1, 3, 6, 121)
	}
	b = append(b, 255)
	// Old servers drop anything shorter than a BOOTP packet
	for len(b) < 300 {
		b = append(b, 0)
	}
	return b
}

type dhcpReply struct {
	Type  byte
	Lease DHCPLease
}

func parseDHCP(b []byte, xid uint32, mac net.HardwareAddr) (dhcpReply, bool) {
	var r dhcpReply
	if len(b) < 240 || b[0] != 2 || binary.BigEndian.Uint32(b[4:]) != xid ||
		[4]byte(b[236:240]) != dhcpCookie || string(b[28:34]) != string(mac) {
		return r, false
	}
	yours := netip.AddrFrom4([4]byte(b[16:20]))
	bits := 24
	var fallbackGW netip.Addr
	for opts := b[240:]; len(opts) > 0; {
		code := opts[0]
		if code == 255 {
			break
		}
		if code == 0 {
			opts = opts[1:]
			continue
		}
		if len(opts) < 2 || len(opts) < 2+int(opts[1]) {
			break
		}
		v := opts[2 : 2+int(opts[1])]
		opts = opts[2+len(v):]
		switch code {
		case 53:
			if len(v) == 1 {
				r.Type = v[0]
			}
		case 1:
			if len(v) == 4 {
				if ones, size := net.IPMask(v).Size(); size == 32 {
					bits = ones
				}
			}
		case 3:
			if len(v) >= 4 {
				r.Lease.Gateway = netip.AddrFrom4([4]byte(v[:4]))
			}
		case 6:
			for ; len(v) >= 4; v = v[4:] {
				r.Lease.DNS = append(r.Lease.DNS, netip.AddrFrom4([4]byte(v[:4])))
			}
		case 54:
			if len(v) == 4 {
				r.Lease.Server = netip.AddrFrom4([4]byte(v))
			}
		case 121:
			fallbackGW = classlessDefault(v)
		}
	}
	if !r.Lease.Gateway.IsValid() {
		r.Lease.Gateway = fallbackGW
	}
	if yours.IsValid() && !yours.IsUnspecified() {
		r.Lease.Addr = netip.PrefixFrom(yours, bits)
	}
	return r, r.Type != 0
}

// classlessDefault finds 0.0.0.0/0 in option 121, for servers that send no router.
func classlessDefault(v []byte) netip.Addr {
	for len(v) > 0 {
		n := (int(v[0]) + 7) / 8
		if v[0] > 32 || len(v) < 1+n+4 {
			return netip.Addr{}
		}
		if v[0] == 0 {
			return netip.AddrFrom4([4]byte(v[1:5]))
		}
		v = v[1+n+4:]
	}
	return netip.Addr{}
}

func onesSum(sum uint32, b []byte) uint32 {
	for ; len(b) >= 2; b = b[2:] {
		sum += uint32(b[0])<<8 | uint32(b[1])
	}
	if len(b) == 1 {
		sum += uint32(b[0]) << 8
	}
	return sum
}

func foldSum(sum uint32) uint16 {
	for sum > 0xffff {
		sum = sum>>16 + sum&0xffff
	}
	return ^uint16(sum)
}

// wrapUDP adds IP and UDP headers: with no address yet the kernel won't.
func wrapUDP(src, dst netip.Addr, sport, dport uint16, payload []byte) []byte {
	b := make([]byte, 28+len(payload))
	b[0], b[8], b[9] = 0x45, 64, 17
	binary.BigEndian.PutUint16(b[2:], uint16(len(b)))
	copy(b[12:16], src.AsSlice())
	copy(b[16:20], dst.AsSlice())
	binary.BigEndian.PutUint16(b[10:], foldSum(onesSum(0, b[:20])))

	udp := b[20:]
	binary.BigEndian.PutUint16(udp[0:], sport)
	binary.BigEndian.PutUint16(udp[2:], dport)
	binary.BigEndian.PutUint16(udp[4:], uint16(len(udp)))
	copy(udp[8:], payload)
	sum := onesSum(uint32(17+len(udp)), b[12:20])
	c := foldSum(onesSum(sum, udp))
	if c == 0 {
		c = 0xffff
	}
	binary.BigEndian.PutUint16(udp[6:], c)
	return b
}

// unwrapUDP returns what was sent to our port. The checksum isn't looked at:
// a virtual card leaves it unfinished.
func unwrapUDP(b []byte, dport uint16) ([]byte, bool) {
	if len(b) < 28 || b[0]>>4 != 4 || b[9] != 17 {
		return nil, false
	}
	ihl := int(b[0]&0x0f) * 4
	total := int(binary.BigEndian.Uint16(b[2:]))
	if ihl < 20 || total > len(b) || total < ihl+8 || binary.BigEndian.Uint16(b[6:])&0x1fff != 0 {
		return nil, false
	}
	udp := b[ihl:total]
	n := int(binary.BigEndian.Uint16(udp[4:]))
	if binary.BigEndian.Uint16(udp[2:]) != dport || n < 8 || n > len(udp) {
		return nil, false
	}
	return udp[8:n], true
}

// dhcpWire carries raw IP packets on one port.
type dhcpWire interface {
	Send(pkt []byte) error
	// Recv returns os.ErrDeadlineExceeded when nothing came in time.
	Recv(until time.Time) ([]byte, error)
}

// How long to wait for each try. Four tries is about seven seconds.
var dhcpWaits = []time.Duration{time.Second, 2 * time.Second, 2 * time.Second, 2 * time.Second}

// How long a stop still waits for the answer once we asked for the address.
const dhcpLate = time.Second

// askDHCP gets an address without giving it to the kernel. The caller decides
// where it goes, so nothing lands in the main table.
func askDHCP(ctx context.Context, w dhcpWire, mac net.HardwareAddr) (*DHCPLease, error) {
	if len(mac) != 6 {
		return nil, fmt.Errorf("no hardware address")
	}
	xid := rand.Uint32()
	broadcast := netip.AddrFrom4([4]byte{255, 255, 255, 255})
	exchange := func(ctx context.Context, m dhcpMessage, accept func(dhcpReply) bool) (*dhcpReply, error) {
		pkt := wrapUDP(netip.IPv4Unspecified(), broadcast, dhcpClientPort, dhcpServerPort, m.encode())
		for _, wait := range dhcpWaits {
			if err := w.Send(pkt); err != nil {
				return nil, err
			}
			until := time.Now().Add(wait)
			for time.Now().Before(until) {
				if err := ctx.Err(); err != nil {
					return nil, err
				}
				// Short reads, so a stop isn't kept waiting
				step := time.Now().Add(200 * time.Millisecond)
				if step.After(until) {
					step = until
				}
				raw, err := w.Recv(step)
				if err != nil {
					var ne net.Error
					if errors.As(err, &ne) && ne.Timeout() {
						continue
					}
					return nil, err
				}
				body, ok := unwrapUDP(raw, dhcpClientPort)
				if !ok {
					continue
				}
				if r, ok := parseDHCP(body, xid, mac); ok && accept(r) {
					return &r, nil
				}
			}
		}
		return nil, ErrNoDHCP
	}

	// Once asked, the modem writes the address down for us, stop or not. Only who
	// hears the answer can hand it back.
	late, giveUp := context.WithCancel(context.WithoutCancel(ctx))
	defer giveUp()
	defer context.AfterFunc(ctx, func() { time.AfterFunc(dhcpLate, giveUp) })()

	for range 2 {
		offer, err := exchange(ctx, dhcpMessage{Type: dhcpDiscover, XID: xid, MAC: mac}, func(r dhcpReply) bool {
			return r.Type == dhcpOffer && r.Lease.Addr.IsValid() && r.Lease.Server.IsValid()
		})
		if err != nil {
			return nil, err
		}
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		ack, err := exchange(late, dhcpMessage{Type: dhcpRequest, XID: xid, MAC: mac,
			Wanted: offer.Lease.Addr.Addr(), Server: offer.Lease.Server}, func(r dhcpReply) bool {
			return r.Type == dhcpAck && r.Lease.Addr.IsValid() || r.Type == dhcpNak
		})
		if err != nil {
			return nil, err
		}
		if ack.Type == dhcpNak {
			xid++
			continue
		}
		l := ack.Lease
		if !l.Server.IsValid() {
			l.Server = offer.Lease.Server
		}
		return &l, nil
	}
	return nil, ErrNoDHCP
}
