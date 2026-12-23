//go:build linux

package usecase

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"syscall"
	"testing"
	"time"

	"github.com/vishvananda/netlink"
	"golang.org/x/net/dns/dnsmessage"
	"golang.org/x/sys/unix"
	"google.golang.org/grpc"

	"github.com/nasnet-community/nasnet-panel-linux/internal/network/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/network/system"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/starlink/pb"
)

// The kernel drill: the whole search on real ports, with a process in its own
// namespace on the far end of every cable. It changes the namespace it runs in,
// so give it a throwaway one with nothing else in it. Skipped unless asked for:
//
//	CGO_ENABLED=0 GOOS=linux go test -c -o /tmp/drill/usecase.test ./internal/network/usecase
//	docker run --rm --privileged --network none -v /tmp/drill:/drill:ro -e DETECT_DRILL=1 \
//	  busybox:musl /drill/usecase.test -test.v -test.run TestDrillDetect
const (
	drillBusybox = "/bin/busybox" // its udhcpd hands out the addresses
	drillPeer    = "192.168.1.20"
)

func TestDrillDetect(t *testing.T) {
	switch os.Getenv("DETECT_DRILL") {
	case "":
		t.Skip("not asked for")
	case "far":
		drillFarEnd(t)
	case "crash":
		drillCrash(t)
	default:
		drillBox(t)
	}
}

// farEnd is what sits on the other end of one cable.
type farEnd struct {
	Addr string
	// Lo are addresses it answers for: the dish behind it, and the internet.
	Lo     []string
	DHCP   string // first and last address
	Dish   string // "", "up" or "searching"
	Web    bool   // an ordinary web server where the dish would be
	Public string
}

// Four far ends own 192.168.100.1, and one uses the home's own subnet.
var drillFars = map[string]farEnd{
	"enp1s0": {Addr: drillPeer + "/24"},
	"enp2s0": {Addr: "192.168.1.1/24", DHCP: "192.168.1.50 192.168.1.60", Dish: "up", Public: "203.0.113.9",
		Lo: []string{"192.168.100.1/32", "192.0.2.80/32", "1.1.1.1/32"}},
	"enp3s0": {Addr: "192.168.100.1/24", Dish: "searching"},
	"enp4s0": {Addr: "172.16.5.1/24", Public: "198.51.100.44", Lo: []string{"192.0.2.80/32", "217.218.155.155/32"}},
	"enp5s0": {Addr: "100.64.0.1/24", DHCP: "100.64.0.50 100.64.0.60", Dish: "up", Public: "203.0.113.10",
		Lo: []string{"192.168.100.1/32", "192.0.2.80/32", "1.1.1.1/32"}},
	"enp10s0": {Addr: "10.0.0.1/24", DHCP: "10.0.0.50 10.0.0.60", Web: true, Public: "198.51.100.7",
		Lo: []string{"192.168.100.1/32", "192.0.2.80/32", "217.218.155.155/32"}},
	"enp11s0": {},
}

var drillPorts = []string{"enp1s0", "enp2s0", "enp3s0", "enp4s0", "enp5s0", "enp10s0", "enp11s0"}

// drillSlow is how long the boxes at the dish's address take to answer, so the
// ports really are asked at the same moment.
const drillSlow = time.Second

func must(t *testing.T, err error) {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
}

func drillLink(t *testing.T, name string) netlink.Link {
	t.Helper()
	l, err := netlink.LinkByName(name)
	must(t, err)
	return l
}

func drillAddr(t *testing.T, dev, cidr string) {
	t.Helper()
	a, err := netlink.ParseAddr(cidr)
	must(t, err)
	must(t, netlink.AddrAdd(drillLink(t, dev), a))
}

func drillFarEnd(t *testing.T) {
	var far farEnd
	must(t, json.Unmarshal([]byte(os.Getenv("DRILL_FAR")), &far))
	deadline := time.Now().Add(10 * time.Second)
	for _, err := netlink.LinkByName("eth0"); err != nil; _, err = netlink.LinkByName("eth0") {
		if time.Now().After(deadline) {
			t.Fatal("no cable arrived")
		}
		time.Sleep(20 * time.Millisecond)
	}
	must(t, netlink.LinkSetUp(drillLink(t, "lo")))
	if far.Addr != "" {
		drillAddr(t, "eth0", far.Addr)
	}
	for _, a := range far.Lo {
		drillAddr(t, "lo", a)
	}
	must(t, netlink.LinkSetUp(drillLink(t, "eth0")))

	page := http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { _, _ = io.WriteString(w, far.Public) })
	listen := func(port string) net.Listener {
		l, err := net.Listen("tcp4", ":"+port)
		must(t, err)
		return l
	}
	if far.Public != "" {
		go func() { _ = http.Serve(listen("80"), page) }()
		go func() { _ = http.Serve(listen("443"), page) }()
		// One socket per address, or the answers come from the wrong one
		for _, a := range append([]string{far.Addr}, far.Lo...) {
			go drillDNS(t, strings.Split(a, "/")[0])
		}
	}
	if far.Web {
		l := listen("9200")
		go func() {
			for {
				c, err := l.Accept()
				if err != nil {
					return
				}
				go func() {
					time.Sleep(drillSlow)
					_, _ = io.WriteString(c, "HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n")
					_ = c.Close()
				}()
			}
		}()
	}
	if far.Dish != "" {
		srv := grpc.NewServer()
		pb.RegisterDeviceServer(srv, drillDish{searching: far.Dish == "searching"})
		go func() { _ = srv.Serve(listen("9200")) }()
	}
	if from, to, ok := strings.Cut(far.DHCP, " "); ok {
		gw, _, _ := strings.Cut(far.Addr, "/")
		dir := t.TempDir()
		conf := fmt.Sprintf("start %s\nend %s\ninterface eth0\nlease_file %s/leases\npidfile %s/pid\n"+
			"option subnet 255.255.255.0\noption router %s\noption dns %s\noption lease 3600\n", from, to, dir, dir, gw, gw)
		must(t, os.WriteFile(filepath.Join(dir, "conf"), []byte(conf), 0o600))
		c := exec.Command(drillBusybox, "udhcpd", "-f", filepath.Join(dir, "conf"))
		c.Stdout, c.Stderr = os.Stdout, os.Stderr
		c.SysProcAttr = &syscall.SysProcAttr{Pdeathsig: syscall.SIGKILL}
		must(t, c.Start())
	}
	// The box pulls this cable out and puts it back with two signals
	sig := make(chan os.Signal, 4)
	signal.Notify(sig, syscall.SIGUSR1, syscall.SIGUSR2)
	for s := range sig {
		if s == syscall.SIGUSR1 {
			must(t, netlink.LinkSetDown(drillLink(t, "eth0")))
		} else {
			must(t, netlink.LinkSetUp(drillLink(t, "eth0")))
		}
	}
}

func drillDNS(t *testing.T, addr string) {
	pc, err := net.ListenPacket("udp4", addr+":53")
	must(t, err)
	buf := make([]byte, 1500)
	for {
		n, from, err := pc.ReadFrom(buf)
		if err != nil {
			return
		}
		var m dnsmessage.Message
		if m.Unpack(buf[:n]) != nil || len(m.Questions) == 0 {
			continue
		}
		m.Response, m.Additionals = true, nil
		if q := m.Questions[0]; q.Type == dnsmessage.TypeA {
			m.Answers = []dnsmessage.Resource{{Header: dnsmessage.ResourceHeader{Name: q.Name, Type: q.Type,
				Class: q.Class, TTL: 5}, Body: &dnsmessage.AResource{A: [4]byte{192, 0, 2, 80}}}}
		}
		if out, err := m.Pack(); err == nil {
			_, _ = pc.WriteTo(out, from)
		}
	}
}

type drillDish struct {
	pb.UnimplementedDeviceServer
	searching bool
}

func (d drillDish) Handle(context.Context, *pb.Request) (*pb.Response, error) {
	time.Sleep(drillSlow)
	st := &pb.DishGetStatusResponse{PopPingLatencyMs: 30}
	if d.searching {
		st = &pb.DishGetStatusResponse{PopPingDropRate: 1, SecondsToFirstNonemptySlot: -1,
			Outage: &pb.DishOutage{Cause: pb.DishOutage_NO_SATS}}
	}
	return &pb.Response{Response: &pb.Response_DishGetStatus{DishGetStatus: st}}, nil
}

// drillRoutes lists a table, or every table for 0.
func drillRoutes(family, table int) []string {
	routes, err := netlink.RouteListFiltered(family, &netlink.Route{Table: table}, netlink.RT_FILTER_TABLE)
	if err != nil {
		return []string{err.Error()}
	}
	var out []string
	for _, r := range routes {
		out = append(out, fmt.Sprintf("table %d dst %v gw %v dev %d src %v type %d", r.Table, r.Dst, r.Gw, r.LinkIndex, r.Src, r.Type))
	}
	slices.Sort(out)
	return out
}

func drillAddrs(name string) string {
	l, err := netlink.LinkByName(name)
	if err != nil {
		return err.Error()
	}
	addrs, _ := netlink.AddrList(l, netlink.FAMILY_ALL)
	var out []string
	for _, a := range addrs {
		out = append(out, a.IPNet.String())
	}
	slices.Sort(out)
	return name + " " + strings.Join(out, " ")
}

func drillRules() []string {
	var out []string
	for _, family := range []int{netlink.FAMILY_V4, netlink.FAMILY_V6} {
		rules, _ := netlink.RuleList(family)
		for _, r := range rules {
			out = append(out, fmt.Sprintf("%d: %d from %v table %d mark %#x", family, r.Priority, r.Src, r.Table, r.Mark))
		}
	}
	return out
}

// drillKernel is everything a search could leave behind.
func drillKernel() string {
	var b strings.Builder
	line := func(s string) { b.WriteString(s + "\n") }
	for _, r := range drillRules() {
		line("rule " + r)
	}
	for _, r := range append(drillRoutes(netlink.FAMILY_V4, 0), drillRoutes(netlink.FAMILY_V6, 0)...) {
		line("route " + r)
	}
	for _, name := range drillPorts {
		line("addr " + drillAddrs(name))
		if l, err := netlink.LinkByName(name); err == nil {
			at := l.Attrs()
			line(fmt.Sprintf("link %s up %v mtu %d mac %s", name, at.Flags&net.FlagUp != 0, at.MTU, at.HardwareAddr))
		}
		for _, key := range []string{"ipv4/conf/%/arp_ignore", "ipv4/conf/%/arp_announce", "ipv4/conf/%/rp_filter", "ipv6/conf/%/disable_ipv6"} {
			key = strings.Replace(key, "%", name, 1)
			v, _ := os.ReadFile("/proc/sys/net/" + key)
			line(key + " = " + strings.TrimSpace(string(v)))
		}
	}
	return b.String()
}

// drillDiff names only what differs, so a failure can be read.
func drillDiff(before, after string) string {
	var out []string
	b, a := strings.Split(before, "\n"), strings.Split(after, "\n")
	for _, l := range b {
		if !slices.Contains(a, l) {
			out = append(out, "gone: "+l)
		}
	}
	for _, l := range a {
		if !slices.Contains(b, l) {
			out = append(out, "left: "+l)
		}
	}
	return strings.Join(out, "\n")
}

// drillOutside is what the box's own traffic lives by. It may not change for a
// moment, not even while a search runs.
func drillOutside() string {
	resolv, _ := os.ReadFile("/etc/resolv.conf")
	parts := []string{string(resolv), drillAddrs("enp1s0"), drillAddrs("enp4s0")}
	parts = append(parts, drillRoutes(netlink.FAMILY_V4, unix.RT_TABLE_MAIN)...)
	for _, r := range drillRoutes(netlink.FAMILY_V6, unix.RT_TABLE_MAIN) {
		if strings.Contains(r, "dst <nil>") || strings.Contains(r, "dst ::/0") {
			parts = append(parts, "IPv6 way out: "+r)
		}
	}
	return strings.Join(parts, "\n")
}

func drillUsecase(t *testing.T, stateDir string) *networkUsecase {
	t.Helper()
	publicAddrURLs = []string{"http://ip.test/"}
	cableWait, addressWait, settleStep, detectTick = 6*time.Second, 6*time.Second, 200*time.Millisecond, 500*time.Millisecond
	detectGateMax = 6 * time.Second
	backend, err := system.NewNetlinkBackend()
	must(t, err)
	var rows []domain.NetworkInterface
	for i, name := range drillPorts {
		rows = append(rows, ethRow(uint(i+1), name))
	}
	p := testPaths(t)
	p.StateDir = stateDir
	u := &networkUsecase{Deps: Deps{Paths: p, Backend: backend, IfRepo: &stubIfRepo{rows: rows}}}
	cacheRanges(t, u, "198.51.100.0/24")
	return u
}

// drillCrash starts a search and is killed in the middle of it.
func drillCrash(t *testing.T) {
	u := drillUsecase(t, os.Getenv("DRILL_STATE"))
	if _, err := u.StartDetect(context.Background(), true, drillPeer); err != nil {
		t.Fatal(err)
	}
	time.Sleep(time.Minute)
}

func drillBox(t *testing.T) {
	links, err := netlink.LinkList()
	must(t, err)
	for _, l := range links {
		if l.Attrs().Flags&net.FlagUp != 0 && l.Attrs().Name != "lo" {
			t.Fatalf("%s is up: this needs a namespace with nothing in it", l.Attrs().Name)
		}
	}
	self, err := os.Executable()
	must(t, err)
	ctx := context.Background()
	// Strict filtering and IPv6 on, the less friendly defaults
	for key, val := range map[string]string{"ipv4/conf/all/rp_filter": "0", "ipv4/conf/default/rp_filter": "1",
		"ipv6/conf/all/disable_ipv6": "0", "ipv6/conf/default/disable_ipv6": "0"} {
		must(t, os.WriteFile("/proc/sys/net/"+key, []byte(val), 0o644))
	}
	must(t, netlink.LinkSetUp(drillLink(t, "lo")))
	spawn := func(attr *syscall.SysProcAttr, env ...string) *exec.Cmd {
		t.Helper()
		c := exec.Command(self, "-test.run", "TestDrillDetect")
		c.Env = append(os.Environ(), env...)
		c.Stdout, c.Stderr = os.Stdout, os.Stderr
		attr.Pdeathsig = syscall.SIGKILL
		c.SysProcAttr = attr
		must(t, c.Start())
		t.Cleanup(func() { _ = c.Process.Kill(); _ = c.Wait() })
		return c
	}
	far := map[string]*exec.Cmd{}
	for _, name := range drillPorts {
		b, _ := json.Marshal(drillFars[name])
		far[name] = spawn(&syscall.SysProcAttr{Cloneflags: syscall.CLONE_NEWNET}, "DETECT_DRILL=far", "DRILL_FAR="+string(b))
		at := netlink.NewLinkAttrs()
		at.Name = name
		must(t, netlink.LinkAdd(&netlink.Veth{LinkAttrs: at, PeerName: "eth0", PeerNamespace: netlink.NsPid(far[name].Process.Pid)}))
	}
	// The home side, with the same address the dish's router has, and a line
	// that was set up by hand before the panel came
	drillAddr(t, "enp1s0", "192.168.1.1/24")
	drillAddr(t, "enp4s0", "172.16.5.2/24")
	must(t, netlink.LinkSetUp(drillLink(t, "enp1s0")))
	must(t, netlink.LinkSetUp(drillLink(t, "enp4s0")))
	must(t, netlink.RouteAdd(&netlink.Route{Gw: net.IPv4(172, 16, 5, 1), LinkIndex: drillLink(t, "enp4s0").Attrs().Index}))
	time.Sleep(3 * time.Second) // IPv6 settles its own addresses first

	applier, _, p := newApplier(t)
	u := drillUsecase(t, p.StateDir)
	u.applier = applier
	applier.Before = func(ctx context.Context) {
		if err := u.StopDetect(ctx); err != nil {
			t.Errorf("stop before the apply: %v", err)
		}
	}
	before, outside := drillKernel(), drillOutside()

	stopWatch := make(chan struct{})
	var watch sync.WaitGroup
	watch.Go(func() {
		for {
			if now := drillOutside(); now != outside {
				t.Errorf("the box's own network changed:\n%s", drillDiff(outside, now))
				return
			}
			select {
			case <-stopWatch:
				return
			case <-time.After(20 * time.Millisecond):
			}
		}
	})
	defer watch.Wait()
	defer close(stopWatch)

	see := func(t *testing.T) *DetectView {
		t.Helper()
		v, err := u.DetectState(ctx, drillPeer)
		must(t, err)
		return v
	}
	start := func(t *testing.T) {
		t.Helper()
		if _, err := u.StartDetect(ctx, true, drillPeer); err != nil {
			t.Fatal(err)
		}
	}
	until := func(t *testing.T, what string, ok func() bool) {
		t.Helper()
		for began := time.Now(); !ok(); time.Sleep(20 * time.Millisecond) {
			if time.Since(began) > 50*time.Second {
				b, _ := json.MarshalIndent(see(t), "", " ")
				t.Fatalf("never got to: %s\n%s", what, b)
			}
		}
	}
	// The modem has given an address and is being asked things
	halfway := func() bool { return strings.Contains(drillAddrs("enp10s0"), "/32") }
	asBefore := func(t *testing.T) {
		t.Helper()
		if after := drillKernel(); after != before {
			t.Errorf("not as it was:\n%s", drillDiff(before, after))
		}
	}

	t.Run("look", func(t *testing.T) {
		began := time.Now()
		start(t)
		together, same := 0, false
		until(t, "done", func() bool {
			open := map[int]bool{}
			rules, _ := netlink.RuleList(netlink.FAMILY_V4)
			for _, r := range rules {
				if r.Table >= system.LineTable(0) && r.Table < system.LineTable(system.MaxLineSlots) {
					open[r.Table] = true
				}
			}
			together = max(together, len(open))
			// The two dishes and the web server, all at 192.168.100.1
			same = same || strings.Contains(drillAddrs("enp2s0"), "/32") && strings.Contains(drillAddrs("enp5s0"), "/32") &&
				strings.Contains(drillAddrs("enp10s0"), "/32")
			return see(t).State == "done"
		})
		if together < 3 || !same {
			t.Errorf("only %d ports were asked at a time, the three at one address together: %v", together, same)
		}
		v := see(t)
		t.Logf("up to %d ports at once, took %s", together, time.Since(began).Round(100*time.Millisecond))
		for _, p := range v.Ports {
			t.Logf("%s: %s cable %v speed %d address %s gateway %s public %s dish %v reaches %q guess %q reason %q you %v",
				p.IfName, p.State, p.Cable, p.SpeedMbit, p.Address, p.Gateway, p.PublicIP, p.Dish, p.Reaches, p.Guess, p.Reason, p.You)
		}
		t.Logf("suggestion %+v", v.Suggestion)

		router, dish, hand := port(t, v, "enp2s0"), port(t, v, "enp3s0"), port(t, v, "enp4s0")
		modem, silent, home := port(t, v, "enp10s0"), port(t, v, "enp11s0"), port(t, v, "enp1s0")
		if !router.Dish || router.PublicIP != "203.0.113.9" || !strings.HasPrefix(router.Address, "192.168.1.") || router.Reaches != "foreign" {
			t.Errorf("a dish behind its router, which has our own address: %+v", router)
		}
		if p := port(t, v, "enp5s0"); !p.Dish || p.PublicIP != "203.0.113.10" || p.Address != "100.64.0.50" {
			t.Errorf("a second dish at the same address: %+v", p)
		}
		if !dish.Dish || dish.Address != "" || dish.Guess != "starlink" {
			t.Errorf("a dish that sees no satellite: %+v", dish)
		}
		if modem.Dish || modem.Guess != "domestic" || modem.PublicIP != "198.51.100.7" || modem.Reaches != "domestic" {
			t.Errorf("a web server at the dish's address: %+v", modem)
		}
		if silent.Address != "" || silent.Reason != "no_address" || silent.Dish || !silent.Cable {
			t.Errorf("a port nobody answers on: %+v", silent)
		}
		if hand.Address != "172.16.5.2" || hand.Gateway != "172.16.5.1" || hand.PublicIP != "198.51.100.44" || hand.Dish {
			t.Errorf("a port set up by hand: %+v", hand)
		}
		if !home.You || home.Dish || home.Guess != "home" || home.Address != "192.168.1.1" {
			t.Errorf("the browser's port: %+v", home)
		}
		if s := v.Suggestion; s.Setup != "two_lines" || !s.Sure {
			t.Errorf("suggestion = %+v", s)
		}
		for _, r := range drillRules() {
			if strings.Contains(r, "table 23") || strings.Contains(r, "table 24") {
				t.Errorf("a rule outlived the look: %s", r)
			}
		}
		if n := drillRoutes(netlink.FAMILY_V4, system.LineTable(0)); len(n) != 0 {
			t.Errorf("routes outlived the look: %v", n)
		}
		for _, name := range []string{"enp2s0", "enp3s0", "enp5s0", "enp10s0", "enp11s0"} {
			if got := drillAddrs(name); got != name+" " {
				t.Errorf("an address outlived the look: %s", got)
			}
		}
	})

	t.Run("cable", func(t *testing.T) {
		for _, in := range []bool{false, true} {
			s := syscall.SIGUSR1
			if in {
				s = syscall.SIGUSR2
			}
			since := time.Now()
			must(t, far["enp3s0"].Process.Signal(s))
			until(t, "the cable to show", func() bool {
				p := port(t, see(t), "enp3s0")
				return p.Cable == in && p.CableChangedAt != nil && p.CableChangedAt.After(since)
			})
			t.Logf("in %v: seen after %s", in, time.Since(since).Round(time.Millisecond))
		}
		until(t, "the port to be asked again", func() bool { return see(t).State == "running" })
		until(t, "done again", func() bool { return see(t).State == "done" })
		if p := port(t, see(t), "enp3s0"); !p.Dish || p.State != "done" {
			t.Errorf("after the cable came back: %+v", p)
		}
	})

	t.Run("stop after done", func(t *testing.T) {
		must(t, u.StopDetect(ctx))
		asBefore(t)
	})

	t.Run("stop halfway", func(t *testing.T) {
		start(t)
		until(t, "halfway", halfway)
		began := time.Now()
		must(t, u.StopDetect(ctx))
		t.Logf("stopped in %s", time.Since(began).Round(time.Millisecond))
		asBefore(t)
	})

	t.Run("apply halfway", func(t *testing.T) {
		start(t)
		until(t, "halfway", halfway)
		began := time.Now()
		_, err := applier.Apply(ctx, system.Plan{Ops: []system.Op{{Desc: "look around", Do: func(context.Context) error {
			t.Logf("the apply went on after %s", time.Since(began).Round(time.Millisecond))
			asBefore(t)
			return nil
		}}}}, false)
		must(t, err)
		must(t, system.DeleteMarker(p))
	})

	t.Run("killed halfway", func(t *testing.T) {
		c := spawn(&syscall.SysProcAttr{}, "DETECT_DRILL=crash", "DRILL_STATE="+p.StateDir)
		until(t, "halfway", halfway)
		must(t, c.Process.Kill())
		_ = c.Wait()
		if drillKernel() == before {
			t.Fatal("the crash left nothing, so this proves nothing")
		}
		must(t, u.CleanDetect(ctx)) // what every start of the panel does first
		asBefore(t)
	})

	t.Run("packet size and MAC", func(t *testing.T) {
		u.Links = drillTuner{system.NewLinkTuner()}
		rows, _ := u.IfRepo.List(ctx)
		line := rows[5]
		line.Role, line.Slot, line.LinkMTU, line.LinkMAC = domain.RoleWAN, domain.SlotDomestic, 1400, "02:00:5e:00:53:01"
		must(t, u.applyLinkAttrs(ctx, []domain.NetworkInterface{line}))
		at := drillLink(t, "enp10s0").Attrs()
		if at.MTU != 1400 || at.HardwareAddr.String() != "02:00:5e:00:53:01" {
			t.Errorf("mtu %d mac %s", at.MTU, at.HardwareAddr)
		}
		line.LinkMTU, line.LinkMAC = 0, ""
		must(t, u.applyLinkAttrs(ctx, []domain.NetworkInterface{line}))
		asBefore(t)
	})
}

// drillTuner sees the drill's cables, which the real list leaves out: they are
// virtual. Setting a value is the real thing.
type drillTuner struct{ system.LinkTuner }

func (drillTuner) LinkAttrs(context.Context) (map[string]system.LinkAttr, error) {
	out := map[string]system.LinkAttr{}
	for _, name := range drillPorts {
		l, err := netlink.LinkByName(name)
		if err != nil {
			return nil, err
		}
		out[name] = system.LinkAttr{MTU: l.Attrs().MTU, MAC: l.Attrs().HardwareAddr.String()}
	}
	return out, nil
}
