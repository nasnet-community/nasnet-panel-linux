package usecase

import (
	"context"
	"errors"
	"regexp"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	homevpn "github.com/nasnet-community/nasnet-panel-linux/internal/homevpn/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/network/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/network/system"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/logger"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/nft"
	"github.com/sirupsen/logrus"
	logtest "github.com/sirupsen/logrus/hooks/test"
)

// kernelNft keeps the last table, the way the kernel does while panels come and go.
type kernelNft struct {
	mu     sync.Mutex
	table  string
	writes []string
	refuse string // a table with this in it doesn't load
}

func (k *kernelNft) Apply(_ context.Context, ruleset string) error {
	k.mu.Lock()
	defer k.mu.Unlock()
	if strings.Contains(ruleset, "{  }") || (k.refuse != "" && strings.Contains(ruleset, k.refuse)) {
		return errors.New("nft: the table doesn't load")
	}
	k.table, k.writes = ruleset, append(k.writes, ruleset)
	return nil
}

func (k *kernelNft) Delete(context.Context) error {
	k.mu.Lock()
	defer k.mu.Unlock()
	k.table = ""
	return nil
}

var guardLine = regexp.MustCompile(`iifname \{ (.*) \} tcp dport \{ (.*) \} tcp flags & \(fin \| syn \| rst \| ack\) == syn drop`)

func closedIn(table string) string {
	m := guardLine.FindStringSubmatch(table)
	if m == nil {
		return "open"
	}
	return m[2] + " closed on " + strings.ReplaceAll(m[1], `"`, "")
}

// login is where the kernel closes the panel right now.
func (k *kernelNft) login() string {
	k.mu.Lock()
	defer k.mu.Unlock()
	return closedIn(k.table)
}

func (k *kernelNft) loaded() string {
	k.mu.Lock()
	defer k.mu.Unlock()
	return k.table
}

func newGuardBox(t *testing.T) (*setupBox, *kernelNft) {
	b, k := newSetupBox(t), &kernelNft{}
	b.deps.Nft = nft.NewManager(k)
	b.uc = b.start()
	return b, k
}

// restart is a new panel process. With reboot the kernel starts empty too.
func (b *setupBox) restart(k *kernelNft, reboot bool) {
	b.t.Helper()
	b.uc.stopSetupChecks()
	if reboot {
		_ = k.Delete(context.Background())
	}
	b.deps.Nft = nft.NewManager(k)
	b.uc = b.start()
	if err := b.uc.Reconcile(context.Background()); err != nil {
		b.t.Fatal(err)
	}
}

func (b *setupBox) homeOnly() bool {
	b.t.Helper()
	lan, err := b.deps.LANRepo.Get(context.Background())
	if err != nil {
		b.t.Fatal(err)
	}
	return lan.PanelHomeOnly
}

// keep applies a setup and says yes from home.
func (b *setupBox) keep(req domain.SetupRequest) {
	b.t.Helper()
	b.apply(req)
	b.until("waiting", inPhase(domain.SetupWaiting))
	if err := b.uc.ConfirmSetup(domain.WithCaller(context.Background(), atHome), 0); err != nil {
		b.t.Fatal(err)
	}
	b.until("the VPN is on", func(*domain.SetupRun) bool { return len(b.enabledVPNs()) == 1 })
}

// changeLAN saves the home network, once the VPN's own work leaves room for it.
func (b *setupBox) changeLAN(lan domain.LANConfig) {
	b.t.Helper()
	err := whenFree(context.Background(), func() error {
		vs, view, err := b.uc.UpdateLAN(context.Background(), lan)
		if err == nil && view == nil {
			b.t.Fatalf("refused: %+v", vs)
		}
		return err
	})
	if err != nil {
		b.t.Fatal(err)
	}
}

const linesClosed = "9761 closed on home0, nasnet-wg0, star0"

func TestPanelGuard_ASetupClosesTheLoginFromOutside(t *testing.T) {
	b, k := newGuardBox(t)
	b.keep(b.request())
	if !b.homeOnly() {
		t.Error("the setup didn't write it down")
	}
	b.until("closed on the VPN too", func(*domain.SetupRun) bool { return k.login() == linesClosed })

	// It is closed with the first write after a reboot, and by nothing before it.
	k.writes = nil
	b.restart(k, true)
	if got := closedIn(k.writes[0]); got != linesClosed {
		t.Errorf("the first table after a reboot: %s", got)
	}
	// Xray starts right after it, with a VPN server or without one.
	if !strings.Contains(k.writes[0], "ip saddr 127.0.0.2 ") {
		t.Errorf("Xray may meet a closed port:\n%s", k.writes[0])
	}
	b.restart(k, false)
	if got := k.login(); got != linesClosed {
		t.Errorf("after a restart: %s", got)
	}
}

// The browser that starts it is often on the modem's side. It can watch until
// the end, so the login closes last.
func TestPanelGuard_ClosesLastAndOnlyAfterAYes(t *testing.T) {
	b, k := newGuardBox(t)
	req := b.request()
	req.Caller = onLine
	vs, run, err := b.uc.ApplySetup(context.Background(), req)
	if err != nil || run != nil || !slices.Equal(vs, []domain.Verdict{sayHome}) {
		t.Fatalf("without a yes: %+v %+v %v", vs, run, err)
	}
	if b.homeOnly() || k.table != "" {
		t.Fatal("it changed something without a yes")
	}
	req.Confirmed = true
	if run := b.apply(req); !run.AddressChanges || !slices.Equal(run.PanelURLs, []string{"https://10.77.0.1:9761/secret"}) {
		t.Errorf("the page isn't told to move: %v %v", run.AddressChanges, run.PanelURLs)
	}
	b.until("waiting", inPhase(domain.SetupWaiting))
	k.mu.Lock()
	first := slices.IndexFunc(k.writes, func(s string) bool { return closedIn(s) != "open" })
	fences := slices.IndexFunc(k.writes, func(s string) bool { return strings.Contains(s, "chain filter_fwd") })
	k.mu.Unlock()
	if fences < 0 || first <= fences {
		t.Errorf("closed in write %d, the network switched in write %d", first, fences)
	}
}

// An open page keeps its connection, so its yes doesn't show that home works.
func TestPanelGuard_OnlyAYesFromHomeCounts(t *testing.T) {
	outside, home := domain.WithCaller(context.Background(), onLine), domain.WithCaller(context.Background(), atHome)
	for name, keep := range map[string]func(*networkUsecase, context.Context, *domain.SetupRun) error{
		"the wizard": func(u *networkUsecase, ctx context.Context, r *domain.SetupRun) error {
			return u.ConfirmSetup(ctx, r.PlanID)
		},
		"the older page": func(u *networkUsecase, ctx context.Context, r *domain.SetupRun) error {
			return u.Confirm(ctx, r.PlanID)
		},
		"the link to the new address": func(u *networkUsecase, ctx context.Context, r *domain.SetupRun) error {
			return u.ConfirmByToken(ctx, r.ConfirmToken)
		},
	} {
		t.Run(name, func(t *testing.T) {
			b, k := newGuardBox(t)
			req := b.request()
			req.Caller, req.Confirmed = onLine, true
			b.apply(req)
			run := b.until("waiting", inPhase(domain.SetupWaiting))
			if err := keep(b.uc, outside, run); !errors.Is(err, domain.ErrKeepFromHome) {
				t.Fatalf("kept from outside: %v", err)
			}
			if m, _ := system.ReadMarker(b.deps.Paths); m == nil || b.run().Phase != domain.SetupWaiting {
				t.Fatal("nothing would undo it anymore")
			}
			if err := keep(b.uc, home, run); err != nil || b.run().Phase != domain.SetupKept || k.login() == "open" {
				t.Errorf("from home: %v, %s", err, k.login())
			}
		})
	}
}

func TestPanelGuard_AnUndoneSetupOpensItAgain(t *testing.T) {
	broken := func(b *setupBox, step string) {
		b.uc.reconfigureWAN = func(context.Context, string) error { return errors.New(step) }
	}
	for name, c := range map[string]struct {
		before func(*setupBox, *kernelNft)
		undo   func(*testing.T, *setupBox, *kernelNft)
	}{
		"nobody came home": {undo: func(t *testing.T, b *setupBox, k *kernelNft) {
			b.until("waiting", inPhase(domain.SetupWaiting))
			b.uc.stopSetupChecks()
			b.deps.Nft = nft.NewManager(k) // the timer is a process of its own
			if did, err := b.timer(time.Now().Add(185 * time.Second)); !did || err != nil {
				t.Fatalf("timer: %v %v", did, err)
			}
			b.uc.watchForRollback(context.Background())
		}},
		"the power went, then the timer was first": {undo: func(t *testing.T, b *setupBox, k *kernelNft) {
			b.until("waiting", inPhase(domain.SetupWaiting))
			b.uc.stopSetupChecks()
			_ = k.Delete(context.Background())
			b.deps.Nft = nft.NewManager(k)
			if did, err := b.timer(time.Now().Add(185 * time.Second)); !did || err != nil {
				t.Fatalf("timer: %v %v", did, err)
			}
			b.restart(k, false)
		}},
		"the power went, then the panel was first": {undo: func(t *testing.T, b *setupBox, k *kernelNft) {
			b.until("waiting", inPhase(domain.SetupWaiting))
			b.restart(k, true)
			b.deps.Nft = nft.NewManager(k)
			if did, err := b.timer(time.Now().Add(185 * time.Second)); !did || err != nil {
				t.Fatalf("timer: %v %v", did, err)
			}
			b.uc.watchForRollback(context.Background())
		}},
		"by hand": {undo: func(t *testing.T, b *setupBox, _ *kernelNft) {
			b.until("waiting", inPhase(domain.SetupWaiting))
			if _, err := b.uc.UndoSetup(context.Background()); err != nil {
				t.Fatal(err)
			}
		}},
		"a step before it failed": {before: func(b *setupBox, _ *kernelNft) { broken(b, "no such port") }},
		"its own step failed":     {before: func(_ *setupBox, k *kernelNft) { k.refuse = "chain panel_guard" }},
	} {
		t.Run(name, func(t *testing.T) {
			b, k := newGuardBox(t)
			if c.before != nil {
				c.before(b, k)
			}
			req := b.request()
			req.Caller, req.Confirmed = onLine, true
			b.apply(req)
			if c.undo != nil {
				c.undo(t, b, k)
			}
			b.until("undone", inPhase(domain.SetupRolledBack))
			if b.homeOnly() || k.login() != "open" {
				t.Errorf("wish %v, kernel %s", b.homeOnly(), k.login())
			}
			// The timer's own Reconcile came last; the others have theirs here.
			if err := b.uc.Reconcile(context.Background()); err != nil {
				t.Fatal(err)
			}
			if left := k.loaded(); left != "" {
				t.Errorf("the firewall of the undone setup is still there:\n%s", left)
			}
			b.restart(k, true)
			if k.login() != "open" {
				t.Errorf("closed again after a reboot: %s", k.login())
			}
		})
	}
}

// A Wi-Fi or a setup that didn't work must not open the login on the way back.
func TestPanelGuard_AnUndoneChangeLeavesItClosed(t *testing.T) {
	ctx := context.Background()
	timer := func(t *testing.T, b *setupBox, k *kernelNft) {
		b.uc.stopSetupChecks()
		b.deps.Nft = nft.NewManager(k)
		if did, err := b.timer(time.Now().Add(185 * time.Second)); !did || err != nil {
			t.Fatalf("timer: %v %v", did, err)
		}
		b.uc.watchForRollback(ctx)
	}
	for name, undo := range map[string]func(*testing.T, *setupBox, *kernelNft){
		"another setup, by the timer": func(t *testing.T, b *setupBox, k *kernelNft) {
			req := b.request()
			req.RequestID, req.Home.CIDR = "req-2", "192.168.50.1/24"
			b.apply(req)
			b.until("waiting", inPhase(domain.SetupWaiting))
			timer(t, b, k)
		},
		"another setup, a step fails": func(t *testing.T, b *setupBox, _ *kernelNft) {
			b.uc.reconfigureWAN = func(context.Context, string) error { return errors.New("no such port") }
			req := b.request()
			req.RequestID, req.Domestic.InterfaceID, req.Starlink.InterfaceID = "req-2", b.ids["star0"], b.ids["home0"]
			b.apply(req)
			b.until("undone", inPhase(domain.SetupRolledBack))
		},
		"a setup without a home network": func(t *testing.T, b *setupBox, k *kernelNft) {
			req := b.request()
			req.RequestID, req.Home.InterfaceIDs, req.Wifi, req.Confirmed = "req-2", nil, nil, true
			b.apply(req)
			b.until("waiting", inPhase(domain.SetupWaiting))
			if b.homeOnly() || k.login() != "open" {
				t.Fatalf("nothing is left to open it from: wish %v, kernel %s", b.homeOnly(), k.login())
			}
			timer(t, b, k)
		},
		"the home network, by the timer": func(t *testing.T, b *setupBox, k *kernelNft) {
			lan, _ := b.deps.LANRepo.Get(ctx)
			lan.CIDR, lan.DHCPRangeLow, lan.DHCPRangeHigh = "192.168.50.1/24", "192.168.50.100", "192.168.50.200"
			b.changeLAN(*lan)
			timer(t, b, k)
		},
		"the home network, by hand": func(t *testing.T, b *setupBox, _ *kernelNft) {
			lan, _ := b.deps.LANRepo.Get(ctx)
			lan.LeaseHours = 48
			b.changeLAN(*lan)
			if err := b.uc.Rollback(ctx); err != nil {
				t.Fatal(err)
			}
		},
	} {
		t.Run(name, func(t *testing.T) {
			b, k := newGuardBox(t)
			b.keep(b.request())
			b.until("closed", func(*domain.SetupRun) bool { return k.login() == linesClosed })
			undo(t, b, k)
			if !b.homeOnly() || k.login() != linesClosed {
				t.Errorf("wish %v, kernel %s", b.homeOnly(), k.login())
			}
		})
	}
}

// With no way in from home left the login has to open, or nobody could undo it.
func TestPanelGuard_FollowsTheWaysIn(t *testing.T) {
	b, k := newGuardBox(t)
	ctx := context.Background()
	req := b.request()
	req.Home.InterfaceIDs = []uint{b.ids["lan1"]}
	b.keep(req)
	b.until("closed", func(*domain.SetupRun) bool { return k.login() == linesClosed })
	set := func(name string, change map[string]any) {
		if err := b.db.Model(&domain.NetworkInterface{}).Where("id = ?", b.ids[name]).Updates(change).Error; err != nil {
			t.Fatal(err)
		}
	}
	look := func(what, want string) {
		t.Helper()
		if err := b.uc.Reconcile(ctx); err != nil {
			t.Fatal(err)
		}
		if got := k.login(); got != want {
			t.Errorf("%s: %s, want %s", what, got, want)
		}
	}

	set("lan1", map[string]any{"present": false})
	look("the Wi-Fi is left", linesClosed)
	wifi := b.wifiRow("wlan0")
	wifi.Enabled = false
	if err := b.deps.WifiRepo.Save(ctx, &wifi); err != nil {
		t.Fatal(err)
	}
	look("the Wi-Fi is off and the port is out", "open")
	set("lan1", map[string]any{"present": true})
	look("the port is back", linesClosed)
	set("star0", map[string]any{"present": false})
	look("Starlink is out", "9761 closed on home0, nasnet-wg0")
	set("star0", map[string]any{"present": true})

	set("lan1", map[string]any{"role": domain.RoleUnassigned})
	look("no home port and no Wi-Fi", "open")
	set("lan2", map[string]any{"role": domain.RoleMgmt})
	look("the recovery port is one too", linesClosed)

	b.deps.PanelPort = 8443
	b.restart(k, false)
	if got := k.login(); got != "8443 closed on home0, nasnet-wg0, star0" {
		t.Errorf("after the panel moved to another port: %s", got)
	}

	for name := range b.ids {
		set(name, map[string]any{"role": domain.RoleUnassigned, "slot": domain.SlotNone})
	}
	look("no port has a job", "open")
}

func TestPanelGuard_ListsLinesAndNothingElse(t *testing.T) {
	row := func(name string, role domain.InterfaceRole, slot domain.UplinkSlot) domain.NetworkInterface {
		return domain.NetworkInterface{IfName: name, Source: "eth_pci", Present: true, Role: role, Slot: slot}
	}
	home := []domain.NetworkInterface{row("lan1", domain.RoleLAN, ""), row("lan2", domain.RoleLANMember, ""),
		row("mgmt0", domain.RoleMgmt, ""), row("free0", domain.RoleUnassigned, "")}
	lines := []domain.NetworkInterface{row("home0", domain.RoleWAN, domain.SlotDomestic), row("star0", domain.RoleWAN, domain.SlotSecondary),
		row("home1", domain.RoleWAN, domain.SlotDomestic2), row("star1", domain.RoleWAN, domain.SlotSecondary2), row("home2", domain.RoleWAN, domain.SlotDomestic3)}
	lan := &domain.LANConfig{Enabled: true, PanelHomeOnly: true}
	u := &networkUsecase{Deps: Deps{PanelPort: 9761}}
	for _, c := range []struct {
		lines int
		vpn   []string
		want  []string
	}{
		{1, nil, []string{"home0"}},
		{2, []string{"nasnet-wg0"}, []string{"home0", "nasnet-wg0", "star0"}},
		{5, []string{"nasnet-wg0", "nasnet-wg1"}, []string{"home0", "home1", "home2", "nasnet-wg0", "nasnet-wg1", "star0", "star1"}},
	} {
		rows := append(slices.Clone(home), lines[:c.lines]...)
		g := u.panelGuard(context.Background(), lan, uplinksOf(rows), rows, VPNRouteState{IfNames: c.vpn})
		if g == nil || !slices.Equal(g.IfNames, c.want) || !slices.Equal(g.Ports, []int{9761}) {
			t.Errorf("%d lines: %+v, want %v", c.lines, g, c.want)
		}
	}
	rows := append(slices.Clone(home), lines[0])
	for name, u := range map[string]*networkUsecase{"no port": {}, "no lines": {Deps: Deps{PanelPort: 9761}}} {
		if name == "no lines" {
			rows = home
		}
		if g := u.panelGuard(context.Background(), lan, uplinksOf(rows), rows, VPNRouteState{}); g != nil {
			t.Errorf("%s: %+v", name, g)
		}
	}
}

func TestSetPanelAccess(t *testing.T) {
	b, k := newGuardBox(t)
	ctx := context.Background()
	b.keep(b.request())
	set := func(on, confirmed bool, from domain.Caller) (homevpn.PanelAccess, []domain.Verdict, error) {
		t.Helper()
		return b.uc.SetPanelAccess(ctx, on, confirmed, from)
	}
	want := func(what string, on bool) {
		t.Helper()
		kernel := "open"
		if on {
			kernel = linesClosed
		}
		if b.homeOnly() != on || k.login() != kernel {
			t.Fatalf("%s: wish %v, kernel %s", what, b.homeOnly(), k.login())
		}
	}
	b.until("closed", func(*domain.SetupRun) bool { return k.login() == linesClosed })

	// Opening never shuts anybody out.
	if got, vs, err := set(false, false, atHome); err != nil || len(vs) != 0 || got.HomeOnly {
		t.Fatalf("open: %+v %+v %v", got, vs, err)
	}
	want("opened", false)

	proxied := domain.Caller{Peer: "192.168.1.50", Local: "192.168.1.34", Host: "panel.example.com"}
	for name, from := range map[string]domain.Caller{
		"on the modem's side": onLine, "over a proxy there": proxied, "through the modem's port": {Peer: "198.51.100.7", Local: "192.168.1.34"},
		"over the VPN": {Peer: "10.9.0.1", Local: "10.9.0.77"}, "nobody can tell": {},
	} {
		if name == "over the VPN" {
			b.be.AddrList = append(b.be.AddrList, system.Addr{IfName: "nasnet-wg0", CIDR: "10.9.0.77/32"})
		}
		got, vs, err := set(true, false, from)
		if err != nil || got.HomeOnly || !slices.Equal(vs, []domain.Verdict{sayHome}) {
			t.Fatalf("%s: %+v %+v %v", name, got, vs, err)
		}
		want(name+", not asked yet", false)
	}
	if got, vs, err := set(true, true, onLine); err != nil || len(vs) != 0 || !got.HomeOnly {
		t.Fatalf("with a yes: %+v %+v %v", got, vs, err)
	}
	want("with a yes", true)
	for name, from := range map[string]domain.Caller{
		"at home": atHome, "at home, to the line's address": {Peer: atHome.Peer, Local: onLine.Local},
		"a proxy on this router": {Peer: "127.0.0.1", Local: "127.0.0.1"}, "the same over IPv6": {Peer: "::1", Local: "::1"},
	} {
		if _, _, err := set(false, false, atHome); err != nil {
			t.Fatal(err)
		}
		if got, vs, err := set(true, false, from); err != nil || len(vs) != 0 || !got.HomeOnly {
			t.Fatalf("%s: %+v %+v %v", name, got, vs, err)
		}
		want(name, true)
	}

	// It stays through the home network's own form, and through a reboot.
	b.restart(k, true)
	want("after a reboot", true)

	// The setting never says something the kernel doesn't do.
	k.refuse = "table inet"
	if got, _, err := set(false, false, atHome); err == nil || !got.HomeOnly {
		t.Fatalf("a failed write: %+v %v", got, err)
	}
	k.refuse = ""
	want("after a failed write", true)
}

// Undoing a change puts the firewall back, and would take this along.
func TestSetPanelAccess_NotWhileAChangeWaits(t *testing.T) {
	b, k := newGuardBox(t)
	ctx := context.Background()
	b.apply(b.request())
	b.until("waiting", inPhase(domain.SetupWaiting))
	if _, _, err := b.uc.SetPanelAccess(ctx, false, true, atHome); !errors.Is(err, homevpn.ErrNetworkBusy) {
		t.Fatalf("err = %v", err)
	}
	if !b.homeOnly() || k.login() == "open" {
		t.Error("it changed all the same")
	}
	if _, err := b.uc.UndoSetup(ctx); err != nil {
		t.Fatal(err)
	}
	got, vs, err := b.uc.SetPanelAccess(ctx, true, true, onLine)
	if err != nil || got.HomeOnly || len(vs) != 1 || vs[0].Level != domain.LevelReject || vs[0].Message != sayNoWayIn {
		t.Errorf("without a home network: %+v %+v %v", got, vs, err)
	}
	if b.homeOnly() || k.login() != "open" {
		t.Error("closed with nothing left to open it from")
	}
	if _, _, err := (&networkUsecase{}).SetPanelAccess(ctx, true, true, atHome); !errors.Is(err, homevpn.ErrNotReady) {
		t.Errorf("not a router: %v", err)
	}
}

// Better open for a while than shut for good, but it has to be in the log.
func TestPanelGuard_AStartThatFailsEarlySaysTheLoginIsOpen(t *testing.T) {
	log := logger.GetLogger()
	was := log.ReplaceHooks(logrus.LevelHooks{})
	defer log.ReplaceHooks(was)
	logs := logtest.NewLocal(log)
	said := func() bool {
		defer logs.Reset()
		return slices.ContainsFunc(logs.AllEntries(), func(e *logrus.Entry) bool {
			return strings.Contains(e.Message, "the panel's login may be open from outside")
		})
	}
	b, k := newGuardBox(t)
	ctx := context.Background()
	b.keep(b.request())
	if said() {
		t.Error("said without a reason")
	}
	cards := b.deps.Agent
	boot := func() {
		t.Helper()
		b.uc.stopSetupChecks()
		_ = k.Delete(ctx)
		b.deps.Nft, b.deps.Agent = nft.NewManager(k), brokenCards{}
		b.uc = b.start()
		if err := b.uc.Reconcile(ctx); err == nil {
			t.Fatal("no error")
		}
	}

	boot()
	if k.login() != "open" || !said() {
		t.Errorf("login %s, and the log doesn't say so", k.login())
	}
	b.uc.Agent = cards
	if err := b.uc.Reconcile(ctx); err != nil {
		t.Fatal(err)
	}
	if k.login() != linesClosed || said() {
		t.Errorf("the next try worked: login %s", k.login())
	}
	b.uc.Agent = brokenCards{}
	if err := b.uc.Reconcile(ctx); err == nil {
		t.Fatal("no error")
	}
	if k.login() != linesClosed || said() {
		t.Errorf("a later failure opens nothing: login %s", k.login())
	}

	if err := b.deps.LANRepo.SetPanelHomeOnly(ctx, false); err != nil {
		t.Fatal(err)
	}
	boot()
	if said() {
		t.Error("it is meant to be open here")
	}
}

// An update may not close anything on a router that was set up before.
func TestPanelGuard_ARouterFromBeforeStaysOpen(t *testing.T) {
	b, k := newGuardBox(t)
	ctx := context.Background()
	b.keep(b.request())
	if err := b.deps.LANRepo.SetPanelHomeOnly(ctx, false); err != nil {
		t.Fatal(err)
	}
	b.restart(k, true)
	if strings.Contains(k.table, "panel_guard") || strings.Contains(k.table, "hook input") {
		t.Errorf("a new rule:\n%s", k.table)
	}
	if !strings.Contains(k.table, "ip saddr 127.0.0.2 ") {
		t.Errorf("a VPN server set up here may meet a closed port:\n%s", k.table)
	}
	lan, _ := b.deps.LANRepo.Get(ctx)
	lan.LeaseHours = 48
	b.changeLAN(*lan)
	if err := b.uc.Confirm(domain.WithCaller(ctx, onLine), 0); err != nil {
		t.Errorf("a yes from outside counts here: %v", err)
	}
	if b.homeOnly() || k.login() != "open" {
		t.Errorf("wish %v, kernel %s", b.homeOnly(), k.login())
	}
}
