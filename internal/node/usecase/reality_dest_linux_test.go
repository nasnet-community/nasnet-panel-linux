//go:build linux

package usecase

import (
	"context"
	"net"
	"net/netip"
	"os"
	"runtime"
	"testing"
	"time"

	"github.com/nasnet-community/nasnet-panel-linux/pkg/httpclient"
	"github.com/vishvananda/netlink"
	"golang.org/x/sys/unix"
)

// The kernel's side of it, in a network of its own.
func TestADomesticSiteTakesTheHomeLine(t *testing.T) {
	if os.Geteuid() != 0 {
		t.Skip("marking a socket needs root")
	}
	runtime.LockOSThread() // never given back: the thread stays in the other namespace
	if err := unix.Unshare(unix.CLONE_NEWNET); err != nil {
		t.Skipf("no network of its own: %v", err)
	}
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	lo, err := netlink.LinkByName("lo")
	must(err)
	must(netlink.LinkSetUp(lo))
	for _, a := range []string{"192.0.2.9/32", "203.0.113.5/32"} {
		addr, err := netlink.ParseAddr(a)
		must(err)
		must(netlink.AddrAdd(lo, addr))
	}
	l, err := net.Listen("tcp4", "0.0.0.0:0")
	must(err)
	defer l.Close()
	_, port, _ := net.SplitHostPort(l.Addr().String())

	u := &nodeUsecase{domesticAddr: func(_ context.Context, ip netip.Addr) bool { return ip.String() == "192.0.2.9" }}
	mark := func(ctx context.Context, to string) (int, error) {
		t.Helper()
		ctx, cancel := context.WithTimeout(ctx, homeLineWait+2*time.Second)
		defer cancel()
		c, err := u.dialRealitySite(ctx, "tcp", net.JoinHostPort(to, port))
		if err != nil {
			return -1, err
		}
		defer c.Close()
		raw, err := c.(*net.TCPConn).SyscallConn()
		must(err)
		got := -1
		must(raw.Control(func(fd uintptr) { got, err = unix.GetsockoptInt(int(fd), unix.SOL_SOCKET, unix.SO_MARK) }))
		return got, err
	}
	home := httpclient.EgressDomestic.Mark()
	vpnServer, byHand := context.Background(), AnyLine(context.Background())
	for _, who := range []context.Context{vpnServer, byHand} {
		if got, err := mark(who, "192.0.2.9"); got != int(home) {
			t.Errorf("a domestic site: mark %#x, %v", got, err)
		}
		if got, err := mark(who, "203.0.113.5"); got != 0 {
			t.Errorf("a foreign site: mark %#x, %v", got, err)
		}
	}

	// our addresses come after the mark, or none of its rules would count
	local := netlink.NewRule()
	local.Priority, local.Table = 200, unix.RT_TABLE_LOCAL
	must(netlink.RuleAdd(local))
	first := netlink.NewRule()
	first.Priority, first.Table = 0, unix.RT_TABLE_LOCAL
	must(netlink.RuleDel(first))
	must(netlink.LinkAdd(&netlink.Dummy{LinkAttrs: netlink.LinkAttrs{Name: "modem0"}}))
	modem, err := netlink.LinkByName("modem0")
	must(err)
	must(netlink.LinkSetUp(modem))
	_, sites, _ := net.ParseCIDR("192.0.2.0/24")
	must(netlink.RouteAdd(&netlink.Route{LinkIndex: modem.Attrs().Index, Dst: sites, Table: 100, Scope: netlink.SCOPE_LINK}))

	none, silent := netlink.NewRule(), netlink.NewRule()
	none.Priority, none.Mark, none.Type = 100, home, unix.FR_ACT_BLACKHOLE
	silent.Priority, silent.Mark, silent.Table = 100, home, 100
	for name, rule := range map[string]*netlink.Rule{"there is no home line": none, "the home line is dead": silent} {
		must(netlink.RuleAdd(rule))
		if got, err := mark(vpnServer, "192.0.2.9"); err == nil {
			t.Errorf("%s: the VPN server's check took another one, mark %#x", name, got)
		}
		if got, err := mark(byHand, "192.0.2.9"); got != 0 {
			t.Errorf("%s: made by hand: mark %#x, %v", name, got, err)
		}
		must(netlink.RuleDel(rule))
	}
}
