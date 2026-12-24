//go:build linux

package system

import (
	"context"
	"encoding/binary"
	"errors"
	"fmt"
	"net"
	"net/netip"
	"os"
	"strconv"
	"strings"
	"syscall"
	"time"

	"github.com/vishvananda/netlink"
	"golang.org/x/sys/unix"
)

type netlinkLines struct{}

func NewLineKernel() LineKernel { return netlinkLines{} }

// Link reads sysfs: the page asks every second, for every port.
func (netlinkLines) Link(_ context.Context, ifName string) (LinkState, error) {
	dir := "/sys/class/net/" + ifName + "/"
	read := func(name string) string {
		b, err := os.ReadFile(dir + name)
		if err != nil {
			return ""
		}
		return strings.TrimSpace(string(b))
	}
	num := func(name string) int { n, _ := strconv.Atoi(read(name)); return n }

	var st LinkState
	st.Index = num("ifindex")
	if st.Index == 0 {
		return st, fmt.Errorf("no such port %s", ifName)
	}
	flags, _ := strconv.ParseUint(strings.TrimPrefix(read("flags"), "0x"), 16, 32)
	st.Up = flags&unix.IFF_UP != 0
	// Reading carrier fails while the port is down, which is also "no"
	st.Carrier = read("carrier") == "1"
	st.Changes = num("carrier_changes")
	if st.Carrier {
		st.SpeedMbit = max(num("speed"), 0)
	}
	if _, err := os.Lstat(dir + "master"); err == nil {
		st.Enslaved = true
	}
	st.Managed = networkdManages(st.Index)
	return st, nil
}

func networkdManages(index int) bool {
	b, err := os.ReadFile("/run/systemd/netif/links/" + strconv.Itoa(index))
	if err != nil {
		return false
	}
	for _, line := range strings.Split(string(b), "\n") {
		if v, ok := strings.CutPrefix(line, "ADMIN_STATE="); ok {
			return v == "configuring" || v == "configured"
		}
	}
	return false
}

func (netlinkLines) SetUp(_ context.Context, ifName string, up bool) error {
	link, err := netlink.LinkByName(ifName)
	if err != nil {
		return fmt.Errorf("%s: %w", ifName, err)
	}
	if up {
		return netlink.LinkSetUp(link)
	}
	return netlink.LinkSetDown(link)
}

// packetWire sends and reads whole IP packets on one port, before it has an address.
type packetWire struct {
	fd    int
	index int
}

func htons(v uint16) uint16 { return v<<8 | v>>8 }

func openPacketWire(index int) (*packetWire, error) {
	proto := htons(unix.ETH_P_IP)
	fd, err := unix.Socket(unix.AF_PACKET, unix.SOCK_DGRAM|unix.SOCK_CLOEXEC, int(proto))
	if err != nil {
		return nil, fmt.Errorf("packet socket: %w", err)
	}
	if err := unix.Bind(fd, &unix.SockaddrLinklayer{Protocol: proto, Ifindex: index}); err != nil {
		unix.Close(fd)
		return nil, fmt.Errorf("bind packet socket: %w", err)
	}
	return &packetWire{fd: fd, index: index}, nil
}

func (w *packetWire) Send(pkt []byte) error {
	to := &unix.SockaddrLinklayer{Protocol: htons(unix.ETH_P_IP), Ifindex: w.index, Halen: 6}
	for i := range 6 {
		to.Addr[i] = 0xff
	}
	return unix.Sendto(w.fd, pkt, 0, to)
}

func (w *packetWire) Recv(until time.Time) ([]byte, error) {
	left := time.Until(until)
	if left <= 0 {
		return nil, os.ErrDeadlineExceeded
	}
	tv := unix.NsecToTimeval(max(left, time.Millisecond).Nanoseconds())
	if err := unix.SetsockoptTimeval(w.fd, unix.SOL_SOCKET, unix.SO_RCVTIMEO, &tv); err != nil {
		return nil, err
	}
	buf := make([]byte, 2048)
	n, _, err := unix.Recvfrom(w.fd, buf, 0)
	switch {
	case errors.Is(err, unix.EAGAIN), errors.Is(err, unix.EINTR):
		return nil, os.ErrDeadlineExceeded
	case err != nil:
		return nil, err
	}
	return buf[:n], nil
}

func (netlinkLines) Lease(ctx context.Context, ifName string) (*DHCPLease, error) {
	link, err := netlink.LinkByName(ifName)
	if err != nil {
		return nil, fmt.Errorf("%s: %w", ifName, err)
	}
	w, err := openPacketWire(link.Attrs().Index)
	if err != nil {
		return nil, err
	}
	defer unix.Close(w.fd)
	return askDHCP(ctx, w, link.Attrs().HardwareAddr)
}

func (netlinkLines) Release(ctx context.Context, ifName string, mark uint32, l *DHCPLease) error {
	if l == nil || !l.Server.IsValid() {
		return nil
	}
	link, err := netlink.LinkByName(ifName)
	if err != nil {
		return fmt.Errorf("%s: %w", ifName, err)
	}
	d := lineDialer(ifName, mark)
	d.LocalAddr = &net.UDPAddr{IP: l.Addr.Addr().AsSlice(), Port: dhcpClientPort}
	conn, err := d.DialContext(ctx, "udp4", netip.AddrPortFrom(l.Server, dhcpServerPort).String())
	if err != nil {
		return err
	}
	defer conn.Close()
	_, err = conn.Write(dhcpMessage{Type: dhcpRelease, XID: uint32(time.Now().UnixNano()),
		MAC: link.Attrs().HardwareAddr, CIAddr: l.Addr.Addr(), Server: l.Server}.encode())
	return err
}

func hostNet(a netip.Addr) *net.IPNet {
	return &net.IPNet{IP: a.AsSlice(), Mask: net.CIDRMask(32, 32)}
}

func (k netlinkLines) OpenLine(ctx context.Context, p LinePath) error {
	if p.Slot < 0 || p.Slot >= MaxLineSlots {
		return fmt.Errorf("no table for slot %d", p.Slot)
	}
	link, err := netlink.LinkByName(p.IfName)
	if err != nil {
		return fmt.Errorf("%s: %w", p.IfName, err)
	}
	give := []netip.Addr{p.Give}
	if p.DirectSource != p.Source {
		give = append(give, p.DirectSource)
	}
	table, index := LineTable(p.Slot), link.Attrs().Index
	for _, a := range give {
		if !a.IsValid() {
			continue
		}
		// Lets the answers past rp_filter: main has no way back to them. It goes
		// first, because clearing up finds the address by it.
		r := netlink.NewRule()
		r.Priority, r.Table, r.Src = lineRuleSource, table, hostNet(a)
		if err := netlink.RuleAdd(r); err != nil && !errors.Is(err, unix.EEXIST) {
			return fmt.Errorf("rule for %s: %w", p.IfName, err)
		}
		// A /32 brings no subnet route into main, and it expires on its own
		addr := &netlink.Addr{IPNet: hostNet(a), ValidLft: int(lineAddrLife.Seconds()),
			PreferedLft: int(lineAddrLife.Seconds()), Flags: unix.IFA_F_NOPREFIXROUTE}
		if err := netlink.AddrReplace(link, addr); err != nil {
			return fmt.Errorf("address on %s: %w", p.IfName, err)
		}
	}

	add := func(r netlink.Route) error {
		r.Table, r.LinkIndex, r.Protocol = table, index, unix.RTPROT_STATIC
		return netlink.RouteReplace(&r)
	}
	if p.Source.IsValid() {
		src := net.IP(p.Source.AsSlice())
		if p.Subnet.IsValid() {
			n := p.Subnet.Masked()
			if err := add(netlink.Route{Scope: netlink.SCOPE_LINK, Src: src, Dst: &net.IPNet{
				IP: n.Addr().AsSlice(), Mask: net.CIDRMask(n.Bits(), 32)}}); err != nil {
				return fmt.Errorf("subnet of %s: %w", p.IfName, err)
			}
		}
		if p.Gateway.IsValid() {
			out := netlink.Route{Src: src, Gw: p.Gateway.AsSlice(), Dst: &net.IPNet{IP: net.IPv4zero, Mask: net.CIDRMask(0, 32)}}
			if p.farGateway() {
				out.Flags = unix.RTNH_F_ONLINK
			}
			if err := add(out); err != nil {
				return fmt.Errorf("way out of %s: %w", p.IfName, err)
			}
		}
	}
	if !p.Direct.IsValid() {
		if err := dropHostRoutes(table); err != nil {
			return err
		}
	} else if p.DirectSource.IsValid() {
		if err := add(netlink.Route{Scope: netlink.SCOPE_LINK, Dst: hostNet(p.Direct),
			Src: p.DirectSource.AsSlice()}); err != nil {
			return fmt.Errorf("direct route on %s: %w", p.IfName, err)
		}
	}

	mask := lineMarkMask
	byMark := netlink.NewRule()
	byMark.Priority, byMark.Table, byMark.Mark, byMark.Mask = lineRuleMark, table, LineMark(p.Slot), &mask
	if err := netlink.RuleAdd(byMark); err != nil && !errors.Is(err, unix.EEXIST) {
		return fmt.Errorf("rule for %s: %w", p.IfName, err)
	}
	return nil
}

func (netlinkLines) CloseLine(_ context.Context, p LinePath) error {
	link, err := netlink.LinkByName(p.IfName)
	if err != nil {
		return clearSlot(p.Slot, -1) // unplugged: the address went with it
	}
	return clearSlot(p.Slot, link.Attrs().Index)
}

// dropHostRoutes takes only the direct route out: the other checks on this port
// are still talking through the rest of the table.
func dropHostRoutes(table int) error {
	routes, err := netlink.RouteListFiltered(unix.AF_INET, &netlink.Route{Table: table}, netlink.RT_FILTER_TABLE)
	if err != nil {
		return fmt.Errorf("route list %d: %w", table, err)
	}
	for i := range routes {
		if routes[i].Dst == nil {
			continue
		}
		if ones, _ := routes[i].Dst.Mask.Size(); ones != 32 {
			continue
		}
		if err := netlink.RouteDel(&routes[i]); err != nil && !errors.Is(err, unix.ESRCH) {
			return fmt.Errorf("route del %d: %w", table, err)
		}
	}
	return nil
}

// clearSlot removes one slot's rules, its routes and the addresses it gave to a
// port.
func clearSlot(slot, port int) error {
	table := LineTable(slot)
	rules, err := netlink.RuleList(unix.AF_INET)
	if err != nil {
		return fmt.Errorf("rule list: %w", err)
	}
	var named []netip.Addr
	for i := range rules {
		r := rules[i]
		if r.Table != table || (r.Priority != lineRuleMark && r.Priority != lineRuleSource) {
			continue
		}
		if r.Src != nil {
			if a, ok := netip.AddrFromSlice(r.Src.IP); ok {
				named = append(named, a.Unmap())
			}
		}
	}
	// The addresses go while their rules still name them, or a second crash here
	// would lose track of them
	if err := takeBack(named, port); err != nil {
		return err
	}
	for i := range rules {
		r := rules[i]
		if r.Table != table || (r.Priority != lineRuleMark && r.Priority != lineRuleSource) {
			continue
		}
		if err := netlink.RuleDel(&r); err != nil && !errors.Is(err, unix.ENOENT) {
			return fmt.Errorf("rule del: %w", err)
		}
	}
	routes, err := netlink.RouteListFiltered(unix.AF_INET, &netlink.Route{Table: table}, netlink.RT_FILTER_TABLE)
	if err != nil {
		return fmt.Errorf("route list %d: %w", table, err)
	}
	for i := range routes {
		if err := netlink.RouteDel(&routes[i]); err != nil && !errors.Is(err, unix.ESRCH) {
			return fmt.Errorf("route del %d: %w", table, err)
		}
	}
	return nil
}

// takeBack removes the addresses a search gave to a port.
func takeBack(named []netip.Addr, port int) error {
	if len(named) == 0 {
		return nil
	}
	addrs, err := netlink.AddrList(nil, unix.AF_INET)
	if err != nil {
		return fmt.Errorf("address list: %w", err)
	}
	have := make([]heldAddr, 0, len(addrs))
	for _, a := range addrs {
		if ip, ok := netip.AddrFromSlice(a.IP); ok {
			ones, _ := a.Mask.Size()
			have = append(have, heldAddr{port: a.LinkIndex, addr: netip.PrefixFrom(ip.Unmap(), ones), left: a.ValidLft})
		}
	}
	for _, h := range toTakeBack(have, named, port) {
		link, err := netlink.LinkByIndex(h.port)
		if err != nil {
			continue // unplugged: the address went with it
		}
		if err := netlink.AddrDel(link, &netlink.Addr{IPNet: hostNet(h.addr.Addr())}); err != nil && !errors.Is(err, unix.EADDRNOTAVAIL) {
			return fmt.Errorf("take the address off %s: %w", link.Attrs().Name, err)
		}
	}
	return nil
}

func (netlinkLines) SweepLines(context.Context) error {
	for slot := range MaxLineSlots {
		if err := clearSlot(slot, anyPort); err != nil {
			return err
		}
	}
	return nil
}

func lineDialer(ifName string, mark uint32) *net.Dialer {
	return &net.Dialer{Control: func(_, _ string, c syscall.RawConn) error {
		var serr error
		if err := c.Control(func(fd uintptr) {
			if ifName != "" {
				serr = unix.SetsockoptString(int(fd), unix.SOL_SOCKET, unix.SO_BINDTODEVICE, ifName)
			}
			if serr == nil && mark != 0 {
				serr = unix.SetsockoptInt(int(fd), unix.SOL_SOCKET, unix.SO_MARK, int(mark))
			}
		}); err != nil {
			return err
		}
		return serr
	}}
}

func (netlinkLines) Dial(ctx context.Context, ifName string, mark uint32, network, addr string) (net.Conn, error) {
	return lineDialer(ifName, mark).DialContext(ctx, network, addr)
}

func (netlinkLines) Listen(ctx context.Context, ifName string, mark uint32, at netip.AddrPort) (net.Listener, error) {
	lc := net.ListenConfig{Control: lineDialer(ifName, mark).Control}
	// Go listens with MPTCP by default; the mark has to reach every socket
	lc.SetMultipathTCP(false)
	return lc.Listen(ctx, "tcp4", at.String())
}

// Hop needs no raw socket: the kernel hands the ICMP answer to the connection
// it is about.
func (netlinkLines) Hop(ctx context.Context, t HopTry) (HopAnswer, error) {
	var none HopAnswer
	fd, err := unix.Socket(unix.AF_INET, unix.SOCK_STREAM|unix.SOCK_NONBLOCK|unix.SOCK_CLOEXEC, 0)
	if err != nil {
		return none, err
	}
	defer unix.Close(fd)
	errs := []error{
		unix.SetsockoptString(fd, unix.SOL_SOCKET, unix.SO_BINDTODEVICE, t.IfName),
		unix.SetsockoptInt(fd, unix.IPPROTO_IP, unix.IP_TTL, t.TTL),
		unix.SetsockoptInt(fd, unix.IPPROTO_IP, unix.IP_RECVERR, 1),
		// Nothing of it stays behind when the line closes
		unix.SetsockoptLinger(fd, unix.SOL_SOCKET, unix.SO_LINGER, &unix.Linger{Onoff: 1}),
	}
	if t.Mark != 0 {
		errs = append(errs, unix.SetsockoptInt(fd, unix.SOL_SOCKET, unix.SO_MARK, int(t.Mark)))
	}
	if t.From.IsValid() {
		errs = append(errs, unix.Bind(fd, &unix.SockaddrInet4{Addr: t.From.As4()}))
	}
	if err := errors.Join(errs...); err != nil {
		return none, fmt.Errorf("socket on %s: %w", t.IfName, err)
	}
	err = unix.Connect(fd, &unix.SockaddrInet4{Port: int(t.To.Port()), Addr: t.To.Addr().As4()})
	if err != nil && !errors.Is(err, unix.EINPROGRESS) {
		return none, os.NewSyscallError("connect", err)
	}
	for end := time.Now().Add(t.Wait); time.Now().Before(end); {
		if err := ctx.Err(); err != nil {
			return none, err
		}
		p := []unix.PollFd{{Fd: int32(fd), Events: unix.POLLOUT}}
		if _, err := unix.Poll(p, 100); err != nil && !errors.Is(err, unix.EINTR) {
			return none, err
		}
		if p[0].Revents == 0 {
			continue
		}
		// The queue first: it says who answered, the socket's own error doesn't
		if a, ok := hopError(fd); ok {
			a.Ended = !a.Expired && a.From == t.To.Addr()
			return a, nil
		}
		soErr, err := unix.GetsockoptInt(fd, unix.SOL_SOCKET, unix.SO_ERROR)
		if err != nil {
			return none, err
		}
		switch unix.Errno(soErr) {
		case 0, unix.ECONNREFUSED, unix.ECONNRESET:
			return HopAnswer{Ended: true}, nil
		}
		return none, nil // the kernel gave up, nobody answered
	}
	return none, nil
}

// hopError reads the ICMP error the kernel kept for this socket.
func hopError(fd int) (HopAnswer, bool) {
	oob := make([]byte, 512)
	_, n, _, _, err := unix.Recvmsg(fd, make([]byte, 64), oob, unix.MSG_ERRQUEUE|unix.MSG_DONTWAIT)
	if err != nil {
		return HopAnswer{}, false
	}
	msgs, err := unix.ParseSocketControlMessage(oob[:n])
	if err != nil {
		return HopAnswer{}, false
	}
	for _, m := range msgs {
		if m.Header.Level == unix.IPPROTO_IP && m.Header.Type == unix.IP_RECVERR {
			if a, ok := parseHopError(m.Data); ok {
				return a, true
			}
		}
	}
	return HopAnswer{}, false
}

// parseHopError reads a sock_extended_err: 16 bytes, then the sender's sockaddr_in.
func parseHopError(b []byte) (HopAnswer, bool) {
	if len(b) < 24 || b[4] != unix.SO_EE_ORIGIN_ICMP || binary.NativeEndian.Uint16(b[16:]) != unix.AF_INET {
		return HopAnswer{}, false
	}
	const timeExceeded, inTransit = 11, 0
	return HopAnswer{Expired: b[5] == timeExceeded && b[6] == inTransit,
		From: netip.AddrFrom4([4]byte(b[20:24]))}, true
}
