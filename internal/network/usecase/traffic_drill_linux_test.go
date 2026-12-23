//go:build linux

package usecase

import (
	"context"
	"fmt"
	"io"
	"net"
	"os"
	"runtime"
	"testing"
	"time"

	"github.com/vishvananda/netlink"
	"golang.org/x/sys/unix"
	"golang.zx2c4.com/wireguard/wgctrl"
	"golang.zx2c4.com/wireguard/wgctrl/wgtypes"

	"github.com/nasnet-community/nasnet-panel-linux/internal/network/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/network/system"
)

// A real WireGuard link over a real line, to see that what the VPN carries comes
// off the line's own count. Needs root in a network namespace of its own:
// TRAFFIC_DRILL=1 usecase.test -test.run TrafficDrill -test.v
func TestTrafficDrill(t *testing.T) {
	if os.Getenv("TRAFFIC_DRILL") == "" {
		t.Skip("not in the drill")
	}
	runtime.LockOSThread() // the other half may have got the process's first thread
	defer runtime.UnlockOSThread()
	near, far := newDrillKey(t), newDrillKey(t)
	ns, start, done := make(chan string), make(chan struct{}), make(chan error, 1)
	go func() {
		runtime.LockOSThread() // never given back: the thread stays in the other namespace
		if err := unix.Unshare(unix.CLONE_NEWNET); err != nil {
			done <- err
			return
		}
		ns <- fmt.Sprintf("/proc/%d/task/%d/ns/net", os.Getpid(), unix.Gettid())
		<-start
		if err := drillEnd("far0", "10.70.0.2/24", "10.71.0.2/24", far, near.PublicKey(), "10.70.0.1"); err != nil {
			done <- err
			return
		}
		for _, at := range []string{"10.70.0.2:7000", "10.71.0.2:7000"} {
			l, err := net.Listen("tcp", at)
			if err != nil {
				done <- err
				return
			}
			go drillServe(l)
		}
		done <- nil
	}()
	var path string
	select {
	case path = <-ns:
	case err := <-done:
		t.Fatal(err)
	}
	fd, err := os.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer fd.Close()
	if err := netlink.LinkAdd(&netlink.Veth{LinkAttrs: netlink.LinkAttrs{Name: "near0"}, PeerName: "far0"}); err != nil {
		t.Fatal(err)
	}
	peer, err := netlink.LinkByName("far0")
	if err != nil {
		t.Fatal(err)
	}
	if err := netlink.LinkSetNsFd(peer, int(fd.Fd())); err != nil {
		t.Fatal(err)
	}
	close(start)
	if err := <-done; err != nil {
		t.Fatal(err)
	}
	if err := drillEnd("near0", "10.70.0.1/24", "10.71.0.1/24", near, far.PublicKey(), "10.70.0.2"); err != nil {
		t.Fatal(err)
	}

	k := newTrafficKeeper(nil)
	src := &system.LiveFlowSource{ProcNetDev: "/proc/thread-self/net/dev"}
	tick := func() {
		links, err := src.LinkStats(context.Background())
		if err != nil {
			t.Fatal(err)
		}
		k.tick(context.Background(), trafficTick{at: time.Now(), links: links,
			lines: []lineTick{{ifName: "near0", domestic: true}}, tunnels: []tunnelTick{{ifName: "wg0", owner: "1", rides: "near0"}}})
	}
	const down, up, direct = 40_000_000, 8_000_000, 5_000_000
	drillFetch(t, "10.71.0.2:7000", 1000, 0) // the handshake
	tick()
	drillFetch(t, "10.71.0.2:7000", down, up)
	drillFetch(t, "10.70.0.2:7000", direct, 0)
	time.Sleep(200 * time.Millisecond)
	tick()

	foreign := k.today[trafficKey{domain.TrafficPath, domain.PathForeign}]
	home := k.today[trafficKey{domain.TrafficPath, domain.PathDomestic}]
	line := k.today[trafficKey{domain.TrafficLine, "near0"}]
	t.Logf("line %d down %d up; foreign %d down %d up; domestic %d down %d up", line.rx, line.tx, foreign.rx, foreign.tx, home.rx, home.tx)
	near5 := func(what string, got, want int64) {
		if got < want || got > want+want/20+100_000 {
			t.Errorf("%s = %d, want a little over %d", what, got, want)
		}
	}
	near5("foreign down", foreign.rx, down)
	near5("domestic down", home.rx, direct)
	if foreign.tx < up || home.tx == 0 || home.tx > 300_000 {
		t.Errorf("up: foreign %d, domestic %d, want nothing but replies on the second", foreign.tx, home.tx)
	}
}

func newDrillKey(t *testing.T) wgtypes.Key {
	k, err := wgtypes.GeneratePrivateKey()
	if err != nil {
		t.Fatal(err)
	}
	return k
}

// drillEnd sets up one side: the line, and a tunnel over it.
func drillEnd(ifName, lineAddr, wgAddr string, own, peer wgtypes.Key, endpoint string) error {
	if err := netlink.LinkAdd(&netlink.Wireguard{LinkAttrs: netlink.LinkAttrs{Name: "wg0"}}); err != nil {
		return fmt.Errorf("wg0: %w", err)
	}
	port := 51820
	_, all, _ := net.ParseCIDR("0.0.0.0/0")
	c, err := wgctrl.New()
	if err != nil {
		return err
	}
	defer c.Close()
	if err := c.ConfigureDevice("wg0", wgtypes.Config{PrivateKey: &own, ListenPort: &port, Peers: []wgtypes.PeerConfig{{
		PublicKey: peer, Endpoint: &net.UDPAddr{IP: net.ParseIP(endpoint), Port: port}, AllowedIPs: []net.IPNet{*all}}}}); err != nil {
		return err
	}
	for name, cidr := range map[string]string{ifName: lineAddr, "wg0": wgAddr} {
		l, err := netlink.LinkByName(name)
		if err != nil {
			return err
		}
		a, err := netlink.ParseAddr(cidr)
		if err != nil {
			return err
		}
		if err := netlink.AddrAdd(l, a); err != nil {
			return err
		}
		if err := netlink.LinkSetUp(l); err != nil {
			return err
		}
	}
	return nil
}

// drillServe is asked for "down up": it sends the first and reads the second.
func drillServe(l net.Listener) {
	for {
		c, err := l.Accept()
		if err != nil {
			return
		}
		go func() {
			defer c.Close()
			var down, up int64
			if _, err := fmt.Fscanf(c, "%d %d\n", &down, &up); err != nil {
				return
			}
			_, _ = io.CopyN(c, drillZeros{}, down)
			_, _ = io.CopyN(io.Discard, c, up)
			_, _ = c.Write([]byte("."))
		}()
	}
}

func drillFetch(t *testing.T, addr string, down, up int64) {
	t.Helper()
	c, err := net.DialTimeout("tcp", addr, 5*time.Second)
	if err != nil {
		t.Fatal(err)
	}
	defer c.Close()
	_ = c.SetDeadline(time.Now().Add(time.Minute))
	fmt.Fprintf(c, "%d %d\n", down, up)
	if _, err := io.CopyN(io.Discard, c, down); err != nil {
		t.Fatal(err)
	}
	if _, err := io.CopyN(c, drillZeros{}, up); err != nil {
		t.Fatal(err)
	}
	if _, err := io.ReadFull(c, make([]byte, 1)); err != nil {
		t.Fatal(err)
	}
}

type drillZeros struct{}

func (drillZeros) Read(b []byte) (int, error) { return len(b), nil }
