//go:build linux

package usecase

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/vishvananda/netlink"
	"golang.org/x/sys/unix"
	"golang.zx2c4.com/wireguard/wgctrl/wgtypes"

	"github.com/nasnet-community/nasnet-panel-linux/internal/network/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/network/system"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/httpclient"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/netmark"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/nft"
)

// Opt-in, on a real kernel: sudo NASNET_SETUP_DRILL=1 go test
// ./internal/network/usecase -run '^TestSetupLinux$' -v. Every kind of home gets
// a network namespace of its own, and systemd is a script, so the host is safe.
func TestSetupLinux(t *testing.T) {
	if os.Getenv("NASNET_SETUP_DRILL") != "1" {
		t.Skip("set NASNET_SETUP_DRILL=1 to run the isolated Linux drill")
	}
	if kind := domain.SetupKind(os.Getenv("NASNET_SETUP_DRILL_KIND")); kind != "" {
		drillHome(t, kind)
		return
	}
	drillKinds(t, "^TestSetupLinux$")
}

// The same homes with a VPN that works: a WireGuard server at the far end of the
// line, in a namespace of its own, and the overview counting what moves.
func TestSetupVPNLinux(t *testing.T) {
	if os.Getenv("NASNET_SETUP_DRILL") != "1" {
		t.Skip("set NASNET_SETUP_DRILL=1 to run the isolated Linux drill")
	}
	if kind := domain.SetupKind(os.Getenv("NASNET_SETUP_DRILL_KIND")); kind != "" {
		drillHomeWithVPN(t, kind)
		return
	}
	drillKinds(t, "^TestSetupVPNLinux$")
}

// What a router lives through later: a start, another home address, and a page
// that was open before the rules came.
func TestSetupLaterLinux(t *testing.T) {
	if os.Getenv("NASNET_SETUP_DRILL") != "1" {
		t.Skip("set NASNET_SETUP_DRILL=1 to run the isolated Linux drill")
	}
	drills := map[domain.SetupKind]func(*testing.T){
		"boot": drillBoot, "new address": drillNewAddress, "old connections": drillOldConnections}
	if drill := drills[domain.SetupKind(os.Getenv("NASNET_SETUP_DRILL_KIND"))]; drill != nil {
		drill(t)
		return
	}
	drillEach(t, "^TestSetupLaterLinux$", "boot", "new address", "old connections")
}

const drillPath = "/usr/sbin:/usr/bin:/sbin:/bin"

func drillKinds(t *testing.T, test string) {
	drillEach(t, test, domain.SetupTwoLines, domain.SetupStarlinkOnly, domain.SetupDomesticOnly)
}

func drillEach(t *testing.T, test string, kinds ...domain.SetupKind) {
	t.Setenv("PATH", drillPath)
	for _, kind := range kinds {
		cmd := exec.Command("unshare", "--net", "--mount", os.Args[0], "-test.run="+test, "-test.v")
		cmd.Env = append(os.Environ(), "NASNET_SETUP_DRILL_KIND="+string(kind))
		out, err := cmd.CombinedOutput()
		t.Logf("%s:\n%s", kind, out)
		if err != nil {
			t.Errorf("%s: %v", kind, err)
		}
	}
}

// drillBoxOn is a setup box on this namespace's own kernel. A line in cables is
// one end of a cable, with the other end under the name given.
func drillBoxOn(t *testing.T, cables map[string]string) (*setupBox, system.Backend, func(string) string) {
	t.Setenv("PATH", drillPath)
	tools := map[string]string{}
	for _, name := range []string{"ip", "nft"} {
		at, err := exec.LookPath(name)
		if err != nil {
			t.Fatal(err)
		}
		tools[name] = at
	}
	b := newSetupBox(t) // from here on only its own programs are in PATH
	for name, at := range tools {
		if err := os.Symlink(at, filepath.Join(b.dir, "bin", name)); err != nil {
			t.Fatal(err)
		}
	}
	ip := func(line string) string {
		t.Helper()
		out, err := exec.Command("ip", strings.Fields(line)...).CombinedOutput()
		if err != nil {
			t.Fatalf("ip %s: %v: %s", line, err, out)
		}
		return string(out)
	}
	// The carrier files are read there, and they belong to a namespace.
	if err := unix.Mount("sysfs", "/sys", "sysfs", 0, ""); err != nil {
		t.Fatal(err)
	}
	ip("link set lo up")
	for _, name := range []string{"home0", "star0", "lan1", "lan2"} {
		if far := cables[name]; far != "" {
			ip("link add " + name + " type veth peer name " + far)
		} else {
			ip("link add " + name + " type dummy")
		}
		ip("link set " + name + " up")
	}
	ip("link add lan0 type bridge")
	ip("link set lan0 up")
	ip("address add 10.77.0.1/24 dev lan0")
	ip("address add 192.168.1.34/24 dev home0 noprefixroute")
	ip("address add 100.64.0.5/24 dev star0 noprefixroute")

	be, err := system.NewNetlinkBackend()
	if err != nil {
		t.Fatal(err)
	}
	b.deps.Backend, b.deps.Nft = be, nft.NewManager(nft.NewCmdApplier(tools["nft"]))
	b.uc = b.start()
	return b, be, ip
}

// drillRequest has the line the VPN rides next to it.
func (b *setupBox) drillRequest(kind domain.SetupKind) (domain.SetupRequest, string) {
	req := b.request()
	req.Setup, req.Wifi = kind, nil
	req.Domestic.WAN = staticWAN("192.168.1.34/24", "192.168.1.1")
	req.Starlink.WAN = staticWAN("100.64.0.5/24", "100.64.0.1")
	switch kind {
	case domain.SetupStarlinkOnly:
		req.Domestic = nil
	case domain.SetupDomesticOnly:
		req.Starlink = nil
		return req, "home0"
	}
	return req, "star0"
}

func drillHome(t *testing.T, kind domain.SetupKind) {
	b, be, ip := drillBoxOn(t, nil)
	b.api.err = errors.New("no way out") // the VPN stays down: the case that must not leak
	req, guarded := b.drillRequest(kind) // the firewall itself closes this line to foreign traffic
	ctx := context.Background()
	rulesBefore, tableBefore := ip("rule show"), nftTable(t)

	b.apply(req)
	b.until("waiting without a VPN", func(r *domain.SetupRun) bool {
		return r.Phase == domain.SetupWaiting && r.VPN.State == domain.SetupVPNFailed
	})

	playNetworkd(t, b.deps.Paths.NetworkdDir, ip)

	goesTo := func(group uint32) string {
		r, err := be.RouteGet(ctx, "203.0.113.10", netmark.GroupMark(group))
		if err != nil {
			return "nowhere"
		}
		return r.OifName
	}
	if got := goesTo(netmark.GroupForeign); got == "home0" || got == "star0" {
		t.Errorf("foreign traffic goes out %s with the VPN down", got)
	}
	want := "home0"
	if kind == domain.SetupStarlinkOnly {
		want = "nowhere"
	}
	if got := goesTo(netmark.GroupDomestic); got != want {
		t.Errorf("domestic traffic goes to %s, want %s\n%s%s", got, want, ip("rule show"), ip("route show table all"))
	}

	// The rules can be gone for a moment. The firewall has to hold on its own.
	ip("rule flush")
	ip("rule add pref 32766 table main")
	ip("route replace default dev " + guarded)
	if err := sendMarked(netmark.GroupMark(netmark.GroupForeign)); !errors.Is(err, unix.EPERM) {
		t.Errorf("a foreign packet left by %s: %v", guarded, err)
	}
	if kind == domain.SetupDomesticOnly {
		if err := sendMarked(netmark.PinMark(uplinkIndexFor(domain.SlotDomestic))); err != nil {
			t.Errorf("the VPN's own packets can't leave: %v", err)
		}
		if err := sendMarked(netmark.GroupMark(netmark.GroupDomestic)); err != nil {
			t.Errorf("domestic traffic can't leave: %v", err)
		}
	}
	ip("route del default")

	b.uc.stopSetupChecks()
	b.uc.setup.checks.Wait()
	did, err := b.timer(time.Now().Add(185 * time.Second))
	if err != nil || !did {
		t.Fatalf("timer: %v %v", did, err)
	}
	if after := ip("rule show"); !sameRules(rulesBefore, after) {
		t.Errorf("rules before:\n%safter:\n%s", rulesBefore, after)
	}
	if after := nftTable(t); after != tableBefore {
		t.Errorf("the firewall before:\n%safter:\n%s", tableBefore, after)
	}
	for name := range b.ids {
		if b.row(name).Role != domain.RoleUnassigned {
			t.Errorf("%s kept its role", name)
		}
	}
	t.Logf("%s: nothing left in the clear, and the timer put it all back", kind)
}

// otherSide is a machine at the far end of a cable: a thread in a network of its own.
type otherSide struct {
	t  *testing.T
	do chan func()
}

func newOtherSide(t *testing.T, link, addr, gateway string, more ...string) *otherSide {
	t.Helper()
	s := &otherSide{t: t, do: make(chan func())}
	ready := make(chan error, 1)
	path := ""
	go func() {
		runtime.LockOSThread() // never given back: the thread stays in the other network
		path = fmt.Sprintf("/proc/%d/task/%d/ns/net", os.Getpid(), unix.Gettid())
		ready <- unix.Unshare(unix.CLONE_NEWNET)
		for f := range s.do {
			f()
		}
	}()
	t.Cleanup(func() { close(s.do) })
	if err := <-ready; err != nil {
		t.Fatal(err)
	}
	fd, err := os.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer fd.Close()
	l, err := netlink.LinkByName(link)
	if err != nil {
		t.Fatal(err)
	}
	if err := netlink.LinkSetNsFd(l, int(fd.Fd())); err != nil {
		t.Fatal(err)
	}
	s.run(func() error {
		l, err := netlink.LinkByName(link)
		if err != nil {
			return err
		}
		for _, a := range append([]string{addr}, more...) {
			at, err := netlink.ParseAddr(a)
			if err != nil {
				return err
			}
			if err := netlink.AddrAdd(l, at); err != nil {
				return err
			}
		}
		if err := netlink.LinkSetUp(l); err != nil {
			return err
		}
		return netlink.RouteAdd(&netlink.Route{LinkIndex: l.Attrs().Index, Gw: net.ParseIP(gateway)})
	})
	return s
}

func (s *otherSide) run(f func() error) {
	s.t.Helper()
	done := make(chan error)
	s.do <- func() { done <- f() }
	if err := <-done; err != nil {
		s.t.Fatal(err)
	}
}

// A home that keeps sending, through a panel restart and through a boot. What is
// foreign may never show up at the home internet provider.
func drillBoot(t *testing.T) {
	b, _, ip := drillBoxOn(t, map[string]string{"home0": "far0"})
	ctx := context.Background()
	b.api.err = errors.New("no way out")
	req, _ := b.drillRequest(domain.SetupTwoLines)
	b.apply(req)
	b.until("waiting without a VPN", func(r *domain.SetupRun) bool {
		return r.Phase == domain.SetupWaiting && r.VPN.State == domain.SetupVPNFailed
	})
	if err := errors.Join(b.uc.ConfirmSetup(ctx, 0), b.uc.StopSetup(ctx)); err != nil {
		t.Fatal(err)
	}
	ip("link add pc0 type veth peer name pc1")
	ip("link set pc0 master lan0 up")

	const foreign, domestic = "203.0.113.10", "5.22.0.5"
	isp := newOtherSide(t, "far0", "192.168.1.1/24", "192.168.1.34", foreign+"/32", domestic+"/32")
	pc := newOtherSide(t, "pc1", "10.77.0.50/24", "10.77.0.1")
	playNetworkd(t, b.deps.Paths.NetworkdDir, ip)

	var mu sync.Mutex
	count, last, gap := map[string]int{}, time.Now(), time.Duration(0)
	isp.run(func() error {
		for _, at := range []string{foreign, domestic} {
			c, err := net.ListenPacket("udp4", at+":4000")
			if err != nil {
				return err
			}
			go func() {
				buf := make([]byte, 64)
				for {
					if _, _, err := c.ReadFrom(buf); err != nil {
						return
					}
					mu.Lock()
					count[at]++
					if at == domestic {
						gap, last = max(gap, time.Since(last)), time.Now()
					}
					mu.Unlock()
				}
			}()
		}
		return nil
	})
	stop := make(chan struct{})
	defer close(stop)
	pc.run(func() error {
		// A socket stays in the network it was made in
		var out []net.PacketConn
		for range 40 {
			c, err := net.ListenPacket("udp4", "10.77.0.50:0")
			if err != nil {
				return err
			}
			out = append(out, c)
		}
		go func() {
			for i := 0; ; i++ {
				select {
				case <-stop:
					return
				case <-time.After(time.Millisecond):
				}
				for _, to := range []string{foreign, domestic} {
					_, _ = out[i%len(out)].WriteTo([]byte("x"), &net.UDPAddr{IP: net.ParseIP(to), Port: 4000})
				}
			}
		}()
		return nil
	})
	look := func(what string, wait time.Duration) (n int, longest time.Duration) {
		t.Helper()
		time.Sleep(wait)
		mu.Lock()
		defer mu.Unlock()
		if count[foreign] > 0 {
			t.Errorf("%s: %d foreign packets on the home internet line", what, count[foreign])
		}
		n, longest = count[domestic], max(gap, time.Since(last))
		count, gap, last = map[string]int{}, 0, time.Now()
		return n, longest
	}
	look("settling", 300*time.Millisecond)
	if n, _ := look("before", 500*time.Millisecond); n == 0 {
		t.Fatalf("nothing domestic gets through\n%s%s", ip("rule show"), nftTable(t))
	}

	restart := func() {
		b.deps.Nft = nft.NewManager(nft.NewCmdApplier("nft"))
		b.uc = b.start()
		if err := b.uc.Reconcile(ctx); err != nil {
			t.Fatal(err)
		}
	}
	restart()
	n, longest := look("a panel restart", 300*time.Millisecond)
	t.Logf("a panel restart: %d domestic packets, the longest gap %s", n, longest)
	if longest > 200*time.Millisecond {
		t.Errorf("the home was cut off for %s", longest)
	}

	// The next start: forwarding is on, and nothing of ours is there yet.
	ip("rule flush")
	ip("rule add pref 32766 table main")
	if out, err := exec.Command("nft", "delete", "table", "inet", "nasnet").CombinedOutput(); err != nil {
		t.Fatalf("%v: %s", err, out)
	}
	look("the start", 300*time.Millisecond)
	restart()
	if n, _ := look("after the start", 300*time.Millisecond); n == 0 {
		t.Error("nothing domestic after the start")
	}
}

// The bridge gets its new address a second after networkd was told, like the
// real one, and the resolver can only use an address that is there.
func drillNewAddress(t *testing.T) {
	b, be, _ := drillBoxOn(t, nil)
	ctx := context.Background()
	b.api.err = errors.New("no way out")
	move := `while read -r l; do case "$l" in Address=*) want="${l#*=}" ;; esac; done < "` + b.deps.Paths.NetworkdDir + `/30-nasnet-lan.network"
( /bin/sleep 1
case "$(ip -o -4 address show dev lan0)" in *" $want "*) exit ;; esac
ip address flush dev lan0; ip address add "$want" dev lan0 ) > /dev/null 2>&1 &
`
	b.program("networkctl", `[ "$1" = reload ] || exit 0
`+move)
	b.program("systemctl", "UNITS=\""+b.dir+"/units\"\n"+`case "$1 $2" in
"restart systemd-networkd") `+move+` ;;
"restart dnsmasq")
  while read -r l; do case "$l" in listen-address=*) want="${l#*=}" ;; esac; done < "`+b.deps.Paths.DNSMasqConf+`"
  case "$(ip -o -4 address show dev lan0)" in *" $want/"*) ;; *) echo "cannot bind $want"; exit 1 ;; esac ;;
esac
`+systemctlBody)
	first, _ := b.drillRequest(domain.SetupTwoLines)
	b.apply(first)
	b.until("the first setup", inPhase(domain.SetupWaiting))
	if err := b.uc.ConfirmSetup(ctx, 0); err != nil {
		t.Fatal(err)
	}
	next := first
	next.RequestID, next.Home.CIDR = "req-2", "192.168.50.1/24"
	b.apply(next)
	run := b.until("the second setup", func(r *domain.SetupRun) bool { return r.Phase != domain.SetupApplying })
	home := func() string {
		addrs, err := be.Addrs(ctx)
		if err != nil {
			t.Fatal(err)
		}
		var on []string
		for _, a := range addrs {
			if a.IfName == "lan0" && !strings.Contains(a.CIDR, ":") {
				on = append(on, a.CIDR)
			}
		}
		return strings.Join(on, " ")
	}
	if run.Phase != domain.SetupWaiting || home() != "192.168.50.1/24" {
		t.Fatalf("%s with %s: %+v\n%s", run.Phase, home(), run.Error, b.calls())
	}
	b.uc.stopSetupChecks()
	b.uc.setup.checks.Wait()
	if did, err := b.timer(time.Now().Add(185 * time.Second)); err != nil || !did {
		t.Fatalf("timer: %v %v\n%s", did, err, b.calls())
	}
	if home() != "10.77.0.1/24" || !b.running("dnsmasq") {
		t.Errorf("after the timer lan0 has %s, dnsmasq runs: %v", home(), b.running("dnsmasq"))
	}
	t.Logf("there and back: %s", home())
}

// A page opened before the rules has a socket without a mark, and with a VPN on
// its answers would go in there.
func drillOldConnections(t *testing.T) {
	b, be, ip := drillBoxOn(t, map[string]string{"home0": "far0", "star0": "far1"})
	ctx := context.Background()
	near := newOtherSide(t, "far0", "192.168.1.20/24", "192.168.1.34")
	dish := newOtherSide(t, "far1", "100.64.0.9/24", "100.64.0.5")
	ip("route add 192.168.1.0/24 dev home0")
	ip("route add 100.64.0.0/24 dev star0")
	l, err := net.Listen("tcp4", "0.0.0.0:9761")
	if err != nil {
		t.Fatal(err)
	}
	defer l.Close()
	open := func(from *otherSide, to string) (far, own net.Conn) {
		from.run(func() (err error) {
			far, err = net.DialTimeout("tcp4", to+":9761", 3*time.Second)
			return err
		})
		if own, err = l.Accept(); err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { far.Close(); own.Close() })
		return far, own
	}
	says := func(to net.Conn, text string) {
		if _, err := to.Write([]byte(text)); err != nil {
			t.Fatal(err)
		}
	}
	hears := func(c net.Conn, wait time.Duration) string {
		buf := make([]byte, 16)
		_ = c.SetReadDeadline(time.Now().Add(wait))
		n, _ := c.Read(buf)
		return string(buf[:n])
	}
	askFar, askOwn := open(near, "192.168.1.34")
	pushFar, pushOwn := open(near, "192.168.1.34")
	skyFar, skyOwn := open(dish, "100.64.0.5")
	bareFar, bareOwn := open(near, "192.168.1.34")

	for name, slot := range map[string]domain.UplinkSlot{"home0": domain.SlotDomestic, "star0": domain.SlotSecondary} {
		if err := b.db.Model(&domain.NetworkInterface{}).Where("id = ?", b.ids[name]).
			Updates(map[string]any{"role": domain.RoleWAN, "slot": slot}).Error; err != nil {
			t.Fatal(err)
		}
	}
	if err := b.deps.GroupRepo.EnsureDefaults(ctx); err != nil {
		t.Fatal(err)
	}
	groups, err := b.deps.GroupRepo.List(ctx)
	if err != nil {
		t.Fatal(err)
	}
	uplinks, err := b.uc.uplinks(ctx)
	if err != nil || len(uplinks) != 2 {
		t.Fatalf("%v %v", uplinks, err)
	}
	vpn := VPNRouteState{IfNames: []string{system.WGLinkName}}
	ip("link add " + system.WGLinkName + " type dummy")
	ip("link set " + system.WGLinkName + " up")
	ip(fmt.Sprintf("route add default dev %s table %d", system.WGLinkName, system.WGTable))
	for _, up := range uplinks {
		ip(fmt.Sprintf("route add %s dev %s table %d", map[string]string{"home0": "192.168.1.0/24", "star0": "100.64.0.0/24"}[up.IfName], up.IfName, up.Table))
	}
	if err := errors.Join(b.uc.fence(ctx, nil, uplinks, nil, vpn), ReconcileRules(ctx, be, AllRules(groups, uplinks, vpn)),
		ApplySysctls(ctx, be, uplinks, false, "")); err != nil {
		t.Fatal(err)
	}
	ip("route del 192.168.1.0/24 dev home0")
	ip("route del 100.64.0.0/24 dev star0")

	answers := func(far, own net.Conn, wait time.Duration) bool {
		says(far, "ask")
		if got := hears(own, wait); got != "ask" {
			t.Errorf("the question never came: %q", got)
		}
		says(own, "answer")
		return hears(far, wait) == "answer"
	}
	if !answers(askFar, askOwn, 2*time.Second) {
		t.Errorf("an open page gets no answer\n%s", nftTable(t))
	}
	if !answers(skyFar, skyOwn, 2*time.Second) {
		t.Error("an open page over the second line gets no answer")
	}
	// The router speaks first, so the kernel takes our side for the caller.
	says(pushOwn, "news")
	time.Sleep(100 * time.Millisecond)
	says(pushFar, "still here")
	if got := hears(pushFar, 3*time.Second); got != "news" {
		t.Errorf("what the router sent on its own never came: %q", got)
	}
	if out, err := exec.Command("nft", "delete", "chain", "inet", "nasnet", "mangle_out").CombinedOutput(); err != nil {
		t.Fatalf("%v: %s", err, out)
	}
	if answers(bareFar, bareOwn, time.Second) {
		t.Error("it works without the chain too, so this drill proves nothing")
	}
}

func drillHomeWithVPN(t *testing.T, kind domain.SetupKind) {
	cables := map[string]string{"star0": "far0"}
	gateway := "100.64.0.1/24"
	if kind == domain.SetupDomesticOnly {
		cables, gateway = map[string]string{"home0": "far0"}, "192.168.1.1/24"
	}
	b, be, ip := drillBoxOn(t, cables)
	const server, site, inside = "203.0.113.10", "198.51.100.7", "10.9.0.77"
	own, far := newDrillKey(t), newDrillKey(t)
	stopServer := drillServer(t, gateway, far, own.PublicKey(), server, site)

	runtime.LockOSThread() // the far end may have got the process's first thread
	defer runtime.UnlockOSThread()
	b.deps.WG, b.deps.Flow = system.NewWGDevice(), &system.LiveFlowSource{ProcNetDev: "/proc/thread-self/net/dev"}
	b.deps.Devices = &system.FakeDeviceSource{Ageing: 300}
	b.uc = b.start()
	req, line := b.drillRequest(kind)
	req.VPN = domain.SetupVPN{Source: domain.VPNSourceOwn, Name: "Far end", Text: "[Interface]\nPrivateKey = " + own.String() +
		"\nAddress = " + inside + "/32\n\n[Peer]\nPublicKey = " + far.PublicKey().String() + "\nAllowedIPs = 0.0.0.0/0\nEndpoint = " + server + ":51820\n"}
	ctx := context.Background()
	rulesBefore, tableBefore := ip("rule show"), nftTable(t)

	b.apply(req)
	b.until("waiting", inPhase(domain.SetupWaiting))
	playNetworkd(t, b.deps.Paths.NetworkdDir, ip)
	ticks := func(n int) {
		for range n {
			b.uc.probeOnce(ctx)
			b.uc.checkVPNHealth(ctx)
			b.uc.recordTraffic(ctx)
		}
	}
	b.until("the VPN connected", func(r *domain.SetupRun) bool {
		ticks(1)
		return r.VPN.State == domain.SetupVPNConnected
	})
	ticks(8)

	// Who the site sees is the way a packet took.
	seen := func(group uint32) string {
		c, err := httpclient.MarkedDialer(netmark.GroupMark(group), 3*time.Second).DialContext(ctx, "tcp4", site+":7001")
		if err != nil {
			return "nobody"
		}
		defer c.Close()
		_ = c.SetDeadline(time.Now().Add(3 * time.Second))
		who, _ := io.ReadAll(c)
		return string(who)
	}
	direct := inside
	if kind == domain.SetupDomesticOnly {
		direct = "192.168.1.34"
	}
	if got := seen(netmark.GroupForeign); got != inside {
		t.Errorf("a foreign site sees %s, want the VPN's %s\n%s%s", got, inside, ip("rule show"), ip("route show table all"))
	}
	if kind == domain.SetupTwoLines {
		if r, err := be.RouteGet(ctx, "203.0.113.10", netmark.GroupMark(netmark.GroupDomestic)); err != nil || r.OifName != "home0" {
			t.Errorf("domestic traffic: %+v %v", r, err)
		}
	} else if got := seen(netmark.GroupDomestic); got != direct {
		t.Errorf("a domestic site sees %s, want %s", got, direct)
	}

	const viaVPN, onDomestic = 20_000_000, 4_000_000
	before, err := b.uc.Overview(ctx)
	if err != nil {
		t.Fatal(err)
	}
	drillFetchMarked(t, netmark.GroupForeign, site+":7000", viaVPN)
	want := OverviewToday{Foreign: OverviewBytes{Rx: viaVPN}}
	switch kind {
	case domain.SetupStarlinkOnly:
		drillFetchMarked(t, netmark.GroupDomestic, site+":7000", onDomestic)
		want.Foreign.Rx += onDomestic // it all goes through the VPN
	case domain.SetupDomesticOnly:
		drillFetchMarked(t, netmark.GroupDomestic, site+":7000", onDomestic)
		want.Domestic.Rx = onDomestic
	}
	time.Sleep(200 * time.Millisecond)
	ticks(1)
	v, err := b.uc.Overview(ctx)
	if err != nil {
		t.Fatal(err)
	}
	t.Logf("%s: %s, today %+v, down the line %d", kind, v.State, v.Today, v.Lines[len(v.Lines)-1].TodayRx)
	near := func(what string, got, want int64) {
		if got < want || got > want+want/20+200_000 {
			t.Errorf("%s = %d, want a little over %d", what, got, want)
		}
	}
	near("foreign", v.Today.Foreign.Rx-before.Today.Foreign.Rx, want.Foreign.Rx)
	near("domestic", v.Today.Domestic.Rx-before.Today.Domestic.Rx, want.Domestic.Rx)
	if v.State != "working" || v.Paths[0].State != "working" || v.Paths[1].State != "working" || v.VPNs[0].State != "in_use" {
		t.Errorf("state %s, paths %+v, VPN %s", v.State, v.Paths, v.VPNs[0].State)
	}

	// The VPN stops answering. Foreign traffic must not find another way.
	stopServer()
	prober := b.deps.Prober.(*lineProber)
	prober.mu.Lock()
	prober.dead[system.WGLinkName] = true
	prober.mu.Unlock()
	ticks(8)
	if got := seen(netmark.GroupForeign); got != "nobody" {
		t.Errorf("with the VPN down a foreign site sees %s", got)
	}
	if got := seen(netmark.GroupDomestic); kind == domain.SetupDomesticOnly && got != direct || kind == domain.SetupStarlinkOnly && got != "nobody" {
		t.Errorf("with the VPN down a domestic site sees %s", got)
	}
	if v, err := b.uc.Overview(ctx); err != nil || v.State != "vpn_down" {
		t.Errorf("overview with the VPN down: %+v %v", v, err)
	}

	b.uc.stopSetupChecks()
	b.uc.setup.checks.Wait()
	if did, err := b.timer(time.Now().Add(185 * time.Second)); err != nil || !did {
		t.Fatalf("timer: %v %v", did, err)
	}
	if after := ip("rule show"); !sameRules(rulesBefore, after) {
		t.Errorf("rules before:\n%safter:\n%s", rulesBefore, after)
	}
	if after := nftTable(t); after != tableBefore {
		t.Errorf("the firewall before:\n%safter:\n%s", tableBefore, after)
	}
	if links := ip("link show"); strings.Contains(links, system.WGLinkName) {
		t.Errorf("the VPN's interface is still there:\n%s", links)
	}
	t.Logf("%s: with the VPN on %s up and down, and the timer put it all back", kind, line)
}

// drillServer is the internet behind far0: the line's gateway, a VPN server and
// a site, in a namespace of its own.
func drillServer(t *testing.T, gateway string, own, peer wgtypes.Key, server, site string) (stopVPN func()) {
	t.Helper()
	ns, start, done, stop := make(chan string), make(chan struct{}), make(chan error, 1), make(chan struct{})
	go func() {
		runtime.LockOSThread() // never given back: the thread stays in the other namespace
		if err := unix.Unshare(unix.CLONE_NEWNET); err != nil {
			done <- err
			return
		}
		ns <- fmt.Sprintf("/proc/%d/task/%d/ns/net", os.Getpid(), unix.Gettid())
		<-start
		done <- func() error {
			if err := drillEnd("far0", gateway, "10.9.0.1/24", own, peer, "192.0.2.1"); err != nil {
				return err
			}
			l, err := netlink.LinkByName("far0")
			if err != nil {
				return err
			}
			for _, at := range []string{server, site} {
				a, err := netlink.ParseAddr(at + "/32")
				if err != nil {
					return err
				}
				if err := netlink.AddrAdd(l, a); err != nil {
					return err
				}
			}
			bytes, err := net.Listen("tcp4", site+":7000")
			if err != nil {
				return err
			}
			go drillServe(bytes)
			who, err := net.Listen("tcp4", site+":7001")
			if err != nil {
				return err
			}
			go func() {
				for {
					c, err := who.Accept()
					if err != nil {
						return
					}
					from, _, _ := net.SplitHostPort(c.RemoteAddr().String())
					_, _ = c.Write([]byte(from))
					c.Close()
				}
			}()
			return nil
		}()
		<-stop
		l, err := netlink.LinkByName("wg0")
		if err == nil {
			err = netlink.LinkDel(l)
		}
		done <- err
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
	l, err := netlink.LinkByName("far0")
	if err != nil {
		t.Fatal(err)
	}
	if err := netlink.LinkSetNsFd(l, int(fd.Fd())); err != nil {
		t.Fatal(err)
	}
	close(start)
	if err := <-done; err != nil {
		t.Fatal(err)
	}
	return func() {
		close(stop)
		if err := <-done; err != nil {
			t.Fatal(err)
		}
	}
}

func drillFetchMarked(t *testing.T, group uint32, addr string, bytes int64) {
	t.Helper()
	c, err := httpclient.MarkedDialer(netmark.GroupMark(group), 5*time.Second).DialContext(context.Background(), "tcp4", addr)
	if err != nil {
		t.Fatal(err)
	}
	defer c.Close()
	_ = c.SetDeadline(time.Now().Add(time.Minute))
	fmt.Fprintf(c, "%d 0\n", bytes)
	if _, err := io.CopyN(io.Discard, c, bytes); err != nil {
		t.Fatal(err)
	}
}

// playNetworkd lays down the routes the panel's own files ask for, the job of
// the systemd-networkd this drill doesn't have.
func playNetworkd(t *testing.T, dir string, ip func(string) string) {
	t.Helper()
	files, err := filepath.Glob(filepath.Join(dir, "*.network"))
	if err != nil {
		t.Fatal(err)
	}
	var near, far []string
	for _, f := range files {
		body, err := os.ReadFile(f)
		if err != nil {
			t.Fatal(err)
		}
		name := ""
		for _, section := range strings.Split(string(body), "\n[") {
			kind, rest, _ := strings.Cut(section, "]")
			set := map[string]string{}
			for _, l := range strings.Split(rest, "\n") {
				if k, v, ok := strings.Cut(l, "="); ok {
					set[k] = v
				}
			}
			switch strings.TrimPrefix(kind, "[") {
			case "Match":
				name = set["Name"]
			case "Route":
				if set["Gateway"] == "" {
					near = append(near, fmt.Sprintf("route replace %s dev %s scope link table %s", set["Destination"], name, set["Table"]))
				} else {
					far = append(far, fmt.Sprintf("route replace default via %s dev %s table %s", set["Gateway"], name, set["Table"]))
				}
			}
		}
	}
	for _, r := range append(near, far...) {
		ip(r)
	}
	if len(far) == 0 {
		t.Fatalf("no line's route in %v", files)
	}
}

// sameRules leaves out the kernel's own rules, which the drill flushed.
func sameRules(a, b string) bool {
	ours := func(s string) string {
		return strings.Join(slices.DeleteFunc(strings.Split(s, "\n"), func(l string) bool {
			return l == "" || strings.HasPrefix(l, "0:") || strings.HasPrefix(l, "3276")
		}), "\n")
	}
	return ours(a) == ours(b)
}

func nftTable(t *testing.T) string {
	t.Helper()
	out, err := exec.Command("nft", "list", "ruleset").CombinedOutput()
	if err != nil {
		t.Fatalf("nft: %v: %s", err, out)
	}
	return string(out)
}

func sendMarked(mark uint32) error {
	fd, err := unix.Socket(unix.AF_INET, unix.SOCK_DGRAM, 0)
	if err != nil {
		return err
	}
	defer unix.Close(fd)
	if err := unix.SetsockoptInt(fd, unix.SOL_SOCKET, unix.SO_MARK, int(mark)); err != nil {
		return err
	}
	to := &unix.SockaddrInet4{Port: 51820}
	copy(to.Addr[:], net.ParseIP("203.0.113.10").To4())
	return unix.Sendto(fd, []byte("x"), 0, to)
}
