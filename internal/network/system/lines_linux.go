//go:build linux

package system

import (
	"context"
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

func (netlinkLines) CloseLine(_ context.Context, p LinePath) error { return clearSlot(p.Slot) }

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

// clearSlot removes one slot's rules, its routes and the addresses it gave.
func clearSlot(slot int) error {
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
	if err := takeBack(named); err != nil {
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
func takeBack(named []netip.Addr) error {
	if len(named) == 0 {
		return nil
	}
	addrs, err := netlink.AddrList(nil, unix.AF_INET)
	if err != nil {
		return fmt.Errorf("address list: %w", err)
	}
	for i := range addrs {
		ip, ok := netip.AddrFromSlice(addrs[i].IP)
		ones, _ := addrs[i].Mask.Size()
		if !ok || !givenAddr(netip.PrefixFrom(ip.Unmap(), ones), addrs[i].ValidLft, named) {
			continue
		}
		link, err := netlink.LinkByIndex(addrs[i].LinkIndex)
		if err != nil {
			continue // unplugged: the address went with it
		}
		if err := netlink.AddrDel(link, &netlink.Addr{IPNet: addrs[i].IPNet}); err != nil && !errors.Is(err, unix.EADDRNOTAVAIL) {
			return fmt.Errorf("take the address off %s: %w", link.Attrs().Name, err)
		}
	}
	return nil
}

func (netlinkLines) SweepLines(context.Context) error {
	for slot := range MaxLineSlots {
		if err := clearSlot(slot); err != nil {
			return err
		}
	}
	return nil
}

func lineDialer(ifName string, mark uint32) *net.Dialer {
	return &net.Dialer{Control: func(_, _ string, c syscall.RawConn) error {
		var serr error
		if err := c.Control(func(fd uintptr) {
			serr = unix.SetsockoptString(int(fd), unix.SOL_SOCKET, unix.SO_BINDTODEVICE, ifName)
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
