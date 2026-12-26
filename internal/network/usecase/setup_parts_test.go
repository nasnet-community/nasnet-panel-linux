package usecase

import (
	"context"
	"errors"
	"net/netip"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/nasnet-community/nasnet-panel-linux/internal/network/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/network/system"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/agent"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/nft"
)

// openingAir lets 5 GHz in once the country is set, like a real card.
type openingAir struct {
	system.Air
	caps *system.FakeRadioProber
}

func (a openingAir) SetCountry(ctx context.Context, code string) error {
	for _, c := range a.caps.Caps {
		for i := range c.Bands[system.Band5G] {
			c.Bands[system.Band5G][i].NoIR = false
		}
	}
	return a.Air.SetCountry(ctx, code)
}

// dualBandCards gives the box two cards for both bands. opens says whether the
// country lets them use 5 GHz.
func (b *setupBox) dualBandCards(opens bool) {
	prober := &system.FakeRadioProber{Caps: []system.RadioCaps{dualBand("phy0"), dualBand("phy1")}}
	b.deps.RadioProber = prober
	if opens {
		b.deps.Air = openingAir{system.NewAir(), prober}
	}
	b.uc = b.start()
}

func (b *setupBox) country() string {
	reg, _ := os.ReadFile(filepath.Join(b.dir, "reg"))
	return strings.TrimSpace(string(reg))
}

func (b *setupBox) apFiles() []string {
	entries, _ := os.ReadDir(b.deps.Paths.HostapdDir)
	names := []string{}
	for _, e := range entries {
		if strings.HasPrefix(e.Name(), "nasnet-") {
			names = append(names, e.Name())
		}
	}
	return names
}

func TestSetup_HomeWifiOnBothBandsAndUndone(t *testing.T) {
	b := newSetupBox(t)
	ctx := context.Background()
	b.dualBandCards(true)
	req := b.request()
	req.Wifi.BothBands = true

	plan, err := b.uc.PlanSetup(ctx, req)
	if err != nil || len(plan.Verdicts) != 0 || !slices.Contains(plan.Ops, `Turn on the home Wi-Fi "Lamp post" on 2.4 and 5 GHz`) {
		t.Fatalf("plan = %+v %v", plan, err)
	}
	if b.country() != "country 00:" {
		t.Fatalf("a plan set the country: %s", b.country())
	}

	b.apply(req)
	run := b.vpnOn(domain.NasNetProfileName)
	if stepOf(run, domain.StepWifi) != (domain.SetupStep{ID: domain.StepWifi, State: domain.StepOK}) {
		t.Errorf("wifi step = %+v", stepOf(run, domain.StepWifi))
	}
	lead, second := b.wifiRow("wlan0"), b.wifiRow("wlan1")
	if !lead.Enabled || !lead.BothBands || lead.Band != "2g" || lead.Channel == 0 || lead.CountryCode == "" {
		t.Errorf("first card: band %s channel %d country %q both %v", lead.Band, lead.Channel, lead.CountryCode, lead.BothBands)
	}
	if !second.Enabled || second.FollowsID != b.ids["wlan0"] || second.Band != "5g" || second.Channel == 0 ||
		second.SSID != lead.SSID || second.PSK != homePSK || second.CountryCode != lead.CountryCode {
		t.Errorf("second card: %q band %s channel %d follows %d", second.SSID, second.Band, second.Channel, second.FollowsID)
	}
	if b.row("wlan1").Role != domain.RoleLANMember || !slices.Equal(b.apFiles(), []string{"nasnet-ap-2.conf", "nasnet-ap.conf"}) {
		t.Errorf("second card is %s, files %v", b.row("wlan1").Role, b.apFiles())
	}
	if b.country() != "country "+lead.CountryCode+":" {
		t.Errorf("the cards run with %s", b.country())
	}

	b.uc.stopSetupChecks()
	if did, err := b.timer(time.Now().Add(185 * time.Second)); err != nil || !did {
		t.Fatalf("timer: %v %v", did, err)
	}
	if b.row("wlan0").Role != domain.RoleUnassigned || b.row("wlan1").Role != domain.RoleUnassigned {
		t.Errorf("roles after the undo: %s and %s", b.row("wlan0").Role, b.row("wlan1").Role)
	}
	if rows, _ := b.deps.WifiRepo.List(ctx); len(rows) != 0 || len(b.apFiles()) != 0 || b.country() != "country 00:" || b.running("hostapd") {
		t.Errorf("left behind: %d rows, files %v, %s, hostapd %v", len(rows), b.apFiles(), b.country(), b.running("hostapd"))
	}
}

func TestSetup_BothBandsAgainAndBackToOne(t *testing.T) {
	b := newSetupBox(t)
	ctx := context.Background()
	b.dualBandCards(true)
	req := b.request()
	req.Wifi.BothBands = true
	b.apply(req)
	b.vpnOn(domain.NasNetProfileName)
	if err := b.uc.ConfirmSetup(ctx, 0); err != nil {
		t.Fatal(err)
	}

	cur, err := b.uc.CurrentSetup(ctx)
	if err != nil || cur.Wifi == nil || cur.Wifi.InterfaceID != b.ids["wlan0"] || !cur.Wifi.BothBands {
		t.Fatalf("current = %+v %v", cur, err)
	}
	cur.RequestID, cur.Caller = "again", req.Caller
	if view, err := b.uc.PlanSetup(ctx, *cur); err != nil || len(view.Verdicts) != 0 {
		t.Fatalf("the same setup again: %+v %v", view, err)
	}
	channel := b.wifiRow("wlan1").Channel
	b.apply(*cur)
	b.until("waiting", inPhase(domain.SetupWaiting))
	if two := b.wifiRow("wlan1"); !two.Enabled || two.PSK != homePSK || two.Channel != channel || b.row("wlan1").Role != domain.RoleLANMember {
		t.Errorf("second card after the same setup: on %v channel %d, %s", two.Enabled, two.Channel, b.row("wlan1").Role)
	}
	if err := b.uc.ConfirmSetup(ctx, 0); err != nil {
		t.Fatal(err)
	}

	cur.RequestID, cur.Wifi.BothBands = "one", false
	b.apply(*cur)
	b.until("waiting", inPhase(domain.SetupWaiting))
	if one, two := b.wifiRow("wlan0"), b.wifiRow("wlan1"); !one.Enabled || one.BothBands || two.Enabled || two.FollowsID != 0 {
		t.Errorf("back to one band: %+v and %+v", one.BothBands, two.Enabled)
	}
	if b.row("wlan1").Role != domain.RoleUnassigned || !slices.Equal(b.apFiles(), []string{"nasnet-ap.conf"}) {
		t.Errorf("second card is %s, files %v", b.row("wlan1").Role, b.apFiles())
	}
	if _, err := b.uc.UndoSetup(ctx); err != nil {
		t.Fatal(err)
	}
	if two := b.wifiRow("wlan1"); !two.Enabled || two.FollowsID != b.ids["wlan0"] || b.row("wlan1").Role != domain.RoleLANMember {
		t.Errorf("the undo didn't bring the second band back: on %v, %s", two.Enabled, b.row("wlan1").Role)
	}
}

// Some cards refuse 5 GHz whatever the country. That's no reason to undo it all.
func TestSetup_OneBandWhenTheCardsRefuseTheOther(t *testing.T) {
	b := newSetupBox(t)
	b.dualBandCards(false)
	req := b.request()
	req.Wifi.BothBands = true
	b.apply(req)
	run := b.until("waiting", inPhase(domain.SetupWaiting))
	if st := stepOf(run, domain.StepWifi); st.State != domain.StepOK || !strings.Contains(st.Detail, "one band") {
		t.Errorf("wifi step = %+v", st)
	}
	if ap := b.wifiRow("wlan0"); !ap.Enabled || ap.Band != "2g" || ap.BothBands || b.row("wlan1").Role != domain.RoleUnassigned {
		t.Errorf("first card on %v band %s, second %s", ap.Enabled, ap.Band, b.row("wlan1").Role)
	}
}

// The wizard has no choice of band or country, so neither may stop it.
func TestSetup_ACardWithOnly5GHz(t *testing.T) {
	for _, country := range []string{"", "98"} {
		t.Run("country "+country, func(t *testing.T) {
			b := newSetupBox(t)
			b.dualBandCards(true)
			for _, c := range b.deps.RadioProber.(*system.FakeRadioProber).Caps {
				delete(c.Bands, system.Band2G)
			}
			req := b.request()
			if country != "" {
				if err := os.WriteFile(filepath.Join(b.dir, "reg"), []byte("country "+country+":\n"), 0o644); err != nil {
					t.Fatal(err)
				}
			}
			b.apply(req)
			run := b.until("the work to end", func(r *domain.SetupRun) bool { return r.Phase != domain.SetupApplying })
			if st := stepOf(run, domain.StepWifi); run.Phase != domain.SetupWaiting || st.State != domain.StepOK {
				t.Fatalf("%s, wifi step = %+v", run.Phase, st)
			}
			ap := b.wifiRow("wlan0")
			if !ap.Enabled || ap.Band != "5g" || (ap.Channel != 36 && ap.Channel != 40) || ap.CountryCode == "" || ap.CountryCode == "98" {
				t.Errorf("on %v band %s channel %d country %q", ap.Enabled, ap.Band, ap.Channel, ap.CountryCode)
			}
		})
	}
}

// movingStation counts, and knows only the card's name of the moment.
type movingStation struct {
	*system.FakeStationClient
	mu     sync.Mutex
	joins  map[string]int
	leaves map[string]int
	knows  func(string) bool
}

func (s *movingStation) Connect(ctx context.Context, ifName, ssid, psk string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.knows != nil && !s.knows(ifName) {
		return os.ErrNotExist
	}
	s.joins[ifName]++
	return s.FakeStationClient.Connect(ctx, ifName, ssid, psk)
}

func (s *movingStation) Disconnect(ctx context.Context, ifName string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.leaves[ifName]++
	return s.FakeStationClient.Disconnect(ctx, ifName)
}

func TestSetup_TakesTheWifiOverFromTheSearch(t *testing.T) {
	b := newSetupBox(t)
	ctx := context.Background()
	sta := &movingStation{FakeStationClient: b.sta, joins: map[string]int{}, leaves: map[string]int{}}
	b.deps.Station = sta
	b.uc = b.start()
	far := &world{dish: map[string]string{"wlan1": dishBehindRouter}, public: map[string]string{},
		dialled: map[string]int{}, marked: map[string]int{}}
	b.uc.asker, b.lines.DialFn = far, far.dial
	b.lines.Lines["wlan1"].State.Carrier = true
	b.lines.Lines["wlan1"].Offer = offer("192.168.5.60/24", "192.168.5.1")

	if _, err := b.uc.JoinSetupWifi(ctx, b.ids["wlan1"], "STARLINK", starPSK, ""); err != nil {
		t.Fatal(err)
	}
	deadline := time.Now().Add(5 * time.Second)
	for {
		v, err := b.uc.DetectState(ctx, "")
		if err != nil || time.Now().After(deadline) {
			t.Fatalf("the search never ended: %+v %v", v, err)
		}
		if v.State == detectDone {
			break
		}
		time.Sleep(2 * time.Millisecond)
	}
	if !b.running("iwd") {
		t.Fatal("iwd doesn't run during the search")
	}

	req := b.request()
	req.Starlink = &domain.SetupLine{InterfaceID: b.ids["wlan1"], Label: "Starlink", Join: &domain.SetupJoin{SSID: "STARLINK", PSK: starPSK}}
	// The address the search borrows says nothing; the network it found does.
	b.be.AddrList = append(b.be.AddrList, system.Addr{IfName: "wlan1", CIDR: "10.77.0.60/32"})
	if view, err := b.uc.PlanSetup(ctx, req); err != nil || len(view.Verdicts) != 0 {
		t.Errorf("the plan minds a borrowed address: %+v %v", view, err)
	}
	clash := req
	clash.Home.CIDR = "192.168.5.1/24"
	if view, err := b.uc.PlanSetup(ctx, clash); err != nil || len(view.Verdicts) != 1 || view.Verdicts[0].Field != "home.cidr" ||
		!strings.Contains(view.Verdicts[0].Message, "Starlink already has it") {
		t.Errorf("the home gets the network of the line: %+v %v", view, err)
	}
	b.be.AddrList[len(b.be.AddrList)-1].CIDR = "192.168.5.60/24"

	b.apply(req)
	b.until("waiting", inPhase(domain.SetupWaiting))
	sta.mu.Lock()
	joins, leaves := sta.joins["wlan1"], sta.leaves["wlan1"]
	sta.mu.Unlock()
	if joins != 2 || leaves != 1 || b.sta.Connected["wlan1"] != "STARLINK" || !b.running("iwd") {
		t.Errorf("joined %d times and left %d times, now on %q, iwd %v", joins, leaves, b.sta.Connected["wlan1"], b.running("iwd"))
	}
	if _, err := os.Stat(b.uc.leftPath()); !os.IsNotExist(err) {
		t.Error("the search's note is still there, so the next start would drop the line")
	}
	if n := b.lines.Busy(); n != 0 {
		t.Errorf("%d things of the search are left", n)
	}

	// The search started iwd, so before the setup it didn't run.
	b.uc.stopSetupChecks()
	if did, err := b.timer(time.Now().Add(185 * time.Second)); err != nil || !did {
		t.Fatalf("timer: %v %v", did, err)
	}
	if b.running("iwd") || b.row("wlan1").Role != domain.RoleUnassigned {
		t.Errorf("after the undo: iwd %v, card %s", b.running("iwd"), b.row("wlan1").Role)
	}
}

// The wizard on a router that already works: a tunnel that comes on, or any
// other change of the network, must not end the Wi-Fi being tried out.
func TestSearch_KeepsItsWifiWhileTheNetworkSettles(t *testing.T) {
	b := newSetupBox(t)
	ctx := context.Background()
	req := b.request()
	req.Setup, req.Starlink, req.Wifi = domain.SetupDomesticOnly, nil, nil
	b.apply(req)
	b.vpnOn(domain.NasNetProfileName)
	if err := b.uc.ConfirmSetup(ctx, 0); err != nil {
		t.Fatal(err)
	}
	if err := b.uc.StopSetup(ctx); err != nil {
		t.Fatal(err)
	}
	far := &world{dish: map[string]string{"wlan1": dishBehindRouter}, public: map[string]string{},
		dialled: map[string]int{}, marked: map[string]int{}}
	b.uc.asker, b.lines.DialFn = far, far.dial
	b.lines.Lines["wlan1"].State.Carrier = true
	b.lines.Lines["wlan1"].Offer = offer("192.168.5.60/24", "192.168.5.1")
	if _, err := b.uc.JoinSetupWifi(ctx, b.ids["wlan1"], "STARLINK", starPSK, ""); err != nil {
		t.Fatal(err)
	}
	if err := b.uc.Reconcile(ctx); err != nil {
		t.Fatal(err)
	}
	if !b.running("iwd") {
		t.Error("iwd was stopped under the search")
	}
	if err := b.uc.StopDetect(ctx); err != nil {
		t.Fatal(err)
	}
	if b.running("iwd") {
		t.Error("iwd runs on after the search")
	}
}

// A home with one line starts without it when its adapter is out. The home
// network and Wi-Fi have to come up all the same: that's how people get in.
func TestReconcile_TheOnlyLineIsNotPluggedIn(t *testing.T) {
	b := newSetupBox(t)
	ctx := context.Background()
	req := b.request()
	req.Setup, req.Domestic = domain.SetupStarlinkOnly, nil
	b.apply(req)
	b.vpnOn(domain.NasNetProfileName)
	if err := b.uc.ConfirmSetup(ctx, 0); err != nil {
		t.Fatal(err)
	}
	if err := b.uc.StopSetup(ctx); err != nil {
		t.Fatal(err)
	}
	for _, unit := range []string{"hostapd", "dnsmasq"} {
		if err := os.Remove(filepath.Join(b.dir, "units", unit)); err != nil {
			t.Fatal(err)
		}
	}
	if err := b.db.Model(&domain.NetworkInterface{}).Where("id = ?", b.ids["star0"]).Update("present", false).Error; err != nil {
		t.Fatal(err)
	}
	b.deps.Nft = nft.NewManager(&pickyNft{})
	b.uc = b.start()
	if err := b.uc.Reconcile(ctx); err != nil {
		t.Fatal(err)
	}
	if !b.running("hostapd") || !b.running("dnsmasq") || b.deps.Nft.Snapshot().FilterForward == nil {
		t.Errorf("hostapd %v, dnsmasq %v, forward chain %v", b.running("hostapd"), b.running("dnsmasq"), b.deps.Nft.Snapshot().FilterForward)
	}
}

// bootLog keeps the order of what the kernel is told.
type bootLog struct {
	*homeLink
	picky pickyNft
	mu    sync.Mutex
	did   []string
}

func (l *bootLog) note(what string) {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.did = append(l.did, what)
}

func (l *bootLog) RuleAdd(ctx context.Context, r system.Rule) error {
	l.note("rule")
	return l.homeLink.RuleAdd(ctx, r)
}

func (l *bootLog) Apply(ctx context.Context, ruleset string) error {
	l.note(ruleset)
	return l.picky.Apply(ctx, ruleset)
}

func (l *bootLog) Delete(ctx context.Context) error { return l.picky.Delete(ctx) }

// keptHome is a router with a finished setup, right after the panel stopped.
func keptHome(t *testing.T) *setupBox {
	t.Helper()
	b := newSetupBox(t)
	ctx := context.Background()
	b.apply(b.request())
	b.vpnOn(domain.NasNetProfileName)
	if err := b.uc.ConfirmSetup(ctx, 0); err != nil {
		t.Fatal(err)
	}
	if err := b.uc.StopSetup(ctx); err != nil {
		t.Fatal(err)
	}
	return b
}

// At boot the kernel forwards before the panel runs, and while the panel was
// away its table stayed. Neither may see a moment with half the table.
func TestReconcile_TheHomeIsFencedInOnePiece(t *testing.T) {
	b := keptHome(t)
	ctx := context.Background()
	if err := b.db.Create(&domain.PortForward{Proto: "tcp", DPort: 8443, ToAddr: "10.77.0.9", ToPort: 443, Enabled: true}).Error; err != nil {
		t.Fatal(err)
	}
	seen := &bootLog{homeLink: b.home}
	b.be.Rules = nil
	for _, unit := range []string{"hostapd", "dnsmasq"} {
		if err := os.Remove(filepath.Join(b.dir, "units", unit)); err != nil {
			t.Fatal(err)
		}
	}
	b.wg.EnsureErr = errors.New("no such module")
	b.deps.Backend, b.deps.Nft = seen, nft.NewManager(seen)
	b.uc = b.start()
	if err := b.uc.Reconcile(ctx); err == nil {
		t.Error("nothing said about the VPN that can't start")
	}

	if len(seen.did) == 0 || seen.did[0] == "rule" {
		t.Fatalf("a rule came before the table: %.80q", seen.did)
	}
	rules := 0
	for i, what := range seen.did {
		if what == "rule" {
			rules++
			continue
		}
		for _, part := range []string{"chain filter_fwd", "chain killswitch_fwd", "chain nat_post", "10.77.0.9:443",
			`iifname "lan0" meta mark and 0xff0000 == 0x0`, `iifname "home0" ct state new`} {
			if !strings.Contains(what, part) {
				t.Errorf("write %d has no %s", i, part)
			}
		}
	}
	if rules == 0 || !b.running("dnsmasq") || !b.running("hostapd") {
		t.Errorf("one bad VPN stopped the rest: %d rules, dnsmasq %v, hostapd %v", rules, b.running("dnsmasq"), b.running("hostapd"))
	}
}

// Without a home network nothing may be forwarded once its filter is gone.
func TestReconcile_ForwardingEndsBeforeItsFilter(t *testing.T) {
	b := keptHome(t)
	ctx := context.Background()
	lan, err := b.deps.LANRepo.Get(ctx)
	if err != nil {
		t.Fatal(err)
	}
	lan.Enabled = false
	if err := b.deps.LANRepo.Save(ctx, lan); err != nil {
		t.Fatal(err)
	}
	b.be.Sysctls["net.ipv4.ip_forward"] = "1"
	open := &openForward{be: b.be}
	b.deps.Nft = nft.NewManager(open)
	b.uc = b.start()
	if err := b.uc.Reconcile(ctx); err != nil {
		t.Fatal(err)
	}
	if open.times > 0 {
		t.Errorf("%d writes left the box forwarding without a filter", open.times)
	}
}

// lateCards is a box whose card shows up a while after the panel.
type lateCards struct {
	boxCards
	late string
}

func (c *lateCards) ListInterfaces(ctx context.Context) ([]agent.NetInterface, error) {
	all, err := c.boxCards.ListInterfaces(ctx)
	return slices.DeleteFunc(all, func(in agent.NetInterface) bool { return in.IfName == c.late }), err
}

// The panel no longer waits for the network, so a slow adapter may come after it.
func TestCatchUp_ALineThatShowsUpLate(t *testing.T) {
	b := keptHome(t)
	ctx := context.Background()
	cards := &lateCards{boxCards: boxCards{b}, late: "star0"}
	b.deps.Agent = cards
	b.be.LinkNames = slices.DeleteFunc(b.be.LinkNames, func(n string) bool { return n == "star0" })
	b.be.Rules = nil
	seen := &bootLog{homeLink: b.home}
	b.deps.Nft = nft.NewManager(seen)
	b.uc = b.start()
	if err := b.uc.Reconcile(ctx); err != nil {
		t.Fatal(err)
	}
	hasLine := func() bool {
		return slices.ContainsFunc(b.be.Rules, func(r system.Rule) bool { return r.OifName == "star0" })
	}
	if hasLine() {
		t.Fatal("the line is there already")
	}
	writes := len(seen.did)
	b.uc.catchUp(ctx)
	if len(seen.did) != writes {
		t.Error("worked again with nothing new")
	}
	cards.late = ""
	b.be.LinkNames = append(b.be.LinkNames, "star0")
	b.uc.catchUp(ctx)
	if !hasLine() {
		t.Error("the late line has no rule")
	}
	writes = len(seen.did)
	b.uc.catchUp(ctx)
	if len(seen.did) != writes {
		t.Error("worked again with nothing new")
	}
}

func TestCatchUp_AStartThatFailedIsTriedAgain(t *testing.T) {
	b := keptHome(t)
	ctx := context.Background()
	b.wg.EnsureErr = errors.New("not yet")
	b.uc = b.start()
	if err := b.uc.Reconcile(ctx); err == nil {
		t.Fatal("no error")
	}
	b.wg.EnsureErr = nil
	before := b.wg.EnsureCalls()
	b.uc.catchUp(ctx)
	if b.wg.EnsureCalls() != before {
		t.Error("tried again at once")
	}
	b.uc.start.at = time.Now()
	b.uc.catchUp(ctx)
	if b.wg.EnsureCalls() == before || b.uc.start.tries != 0 {
		t.Errorf("not tried again, %d tries noted", b.uc.start.tries)
	}
	// A change that fails later is undone by its own undo, not tried again.
	b.wg.EnsureErr = errors.New("no")
	if err := b.uc.Reconcile(ctx); err == nil || !b.uc.start.at.IsZero() {
		t.Errorf("%v, next try %v", err, b.uc.start.at)
	}
}

func TestStartState_TriesSlowDownButNeverStop(t *testing.T) {
	var s startState
	var waits []time.Duration
	for range 100 {
		s.note(errors.New("port 53 is taken"))
		waits = append(waits, time.Until(s.at).Round(time.Second))
	}
	if waits[0] != 10*time.Second || waits[1] != 20*time.Second || waits[99] != startEvery {
		t.Errorf("waits %v", waits)
	}
}

// A revert that can't be finished must not restart the home's services every tick.
func TestWatchForRollback_AFailureIsTriedAgainSlowly(t *testing.T) {
	b := keptHome(t)
	ctx := context.Background()
	seen := &bootLog{homeLink: b.home}
	b.deps.Nft = nft.NewManager(seen)
	b.uc = b.start()
	if err := b.uc.Reconcile(ctx); err != nil {
		t.Fatal(err)
	}
	if err := b.deps.ApplyRepo.Create(ctx, &domain.ApplyRecord{Phase: domain.PhaseRolledBack}); err != nil {
		t.Fatal(err)
	}
	b.wg.EnsureErr = errors.New("not yet")
	before := len(seen.did)
	b.uc.watchForRollback(ctx)
	first := len(seen.did)
	if first == before {
		t.Fatal("the revert was not taken in")
	}
	for range 3 {
		b.uc.watchForRollback(ctx)
		b.uc.catchUp(ctx)
	}
	if len(seen.did) != first {
		t.Error("tried again on every tick")
	}
	b.wg.EnsureErr = nil
	b.uc.start.at = time.Now()
	b.uc.catchUp(ctx)
	if len(seen.did) == first || !b.uc.start.at.IsZero() {
		t.Errorf("not finished later, next try %v", b.uc.start.at)
	}
}

// Whoever writes the table before a start got that far must not open the home.
func TestReconcile_AStartThatStopsEarlyStaysShut(t *testing.T) {
	b := keptHome(t)
	ctx := context.Background()
	guests := visitors(domain.WifiSplit)
	if err := b.deps.WifiNetworks.Save(ctx, &guests); err != nil {
		t.Fatal(err)
	}
	seen := &bootLog{homeLink: b.home}
	b.deps.Nft, b.deps.Agent = nft.NewManager(seen), brokenCards{}
	b.uc = b.start()
	if err := b.uc.Reconcile(ctx); err == nil {
		t.Fatal("no error")
	}
	if err := b.uc.OnInboundsChanged(ctx); err != nil {
		t.Fatal(err)
	}
	if len(seen.did) == 0 {
		t.Fatal("nothing written")
	}
	for _, what := range seen.did {
		if !strings.Contains(what, "chain filter_fwd") {
			t.Errorf("the home is open:\n%s", what)
		}
		if !strings.Contains(what, "chain guest_in") {
			t.Errorf("the router is open to its guests:\n%s", what)
		}
	}
}

type brokenCards struct{}

func (brokenCards) ListInterfaces(context.Context) ([]agent.NetInterface, error) {
	return nil, errors.New("sysfs is not there")
}

// openForward counts the writes that leave forwarding on with no filter.
type openForward struct {
	pickyNft
	be    *system.FakeBackend
	times int
}

func (o *openForward) Apply(ctx context.Context, ruleset string) error {
	if on, _ := o.be.SysctlGet(ctx, "net.ipv4.ip_forward"); on == "1" && !strings.Contains(ruleset, "chain filter_fwd") {
		o.times++
	}
	return o.pickyNft.Apply(ctx, ruleset)
}

// boxCards lists the box's ports, one of them under the name iwd gave it.
type boxCards struct{ b *setupBox }

func (c boxCards) ListInterfaces(context.Context) ([]agent.NetInterface, error) {
	var out []agent.NetInterface
	var rows []domain.NetworkInterface
	if err := c.b.db.Order("id").Find(&rows).Error; err != nil {
		return nil, err
	}
	for _, r := range rows {
		name := strings.TrimPrefix(r.Key, "key-")
		if name == "wlan1" && c.b.running("iwd") {
			name = "wlan7"
		}
		out = append(out, agent.NetInterface{IfName: name, Key: r.Key, KeyKind: r.KeyKind, Source: r.Source, Phy: r.PhyName, Assignable: true})
	}
	return out, nil
}

func TestSetup_AJoinedCardMayGetANewName(t *testing.T) {
	b := newSetupBox(t)
	sta := &movingStation{FakeStationClient: b.sta, joins: map[string]int{}, leaves: map[string]int{},
		knows: func(name string) bool { return name == "wlan7" }}
	b.deps.Station, b.deps.Agent = sta, boxCards{b}
	b.uc = b.start()
	var started []string
	b.uc.reconfigureWAN = func(_ context.Context, ifName string) error { started = append(started, ifName); return nil }
	b.be.LinkNames = append(b.be.LinkNames, "wlan7")
	b.be.AddrList = append(b.be.AddrList, system.Addr{IfName: "wlan7", CIDR: "100.70.0.5/24"})
	req := b.request()
	req.Starlink = &domain.SetupLine{InterfaceID: b.ids["wlan1"], Label: "Starlink", Join: &domain.SetupJoin{SSID: "STARLINK", PSK: starPSK}}
	b.apply(req)
	run := b.until("Starlink up", func(r *domain.SetupRun) bool {
		return r.Phase == domain.SetupWaiting && stepOf(r, domain.StepStarlink).State == domain.StepOK
	})
	if b.sta.Connected["wlan7"] != "STARLINK" || !slices.Contains(started, "wlan7") {
		t.Errorf("joined %v, started %v, run %+v", b.sta.Connected, started, run.Steps)
	}
	units := ""
	entries, _ := os.ReadDir(b.deps.Paths.NetworkdDir)
	for _, e := range entries {
		body, _ := os.ReadFile(filepath.Join(b.deps.Paths.NetworkdDir, e.Name()))
		units += string(body)
	}
	if !strings.Contains(units, "wlan7") {
		t.Errorf("no unit for the new name:\n%s", units)
	}
}

func TestSetup_PacketSizeAndMACOfALine(t *testing.T) {
	b := newSetupBox(t)
	ctx := context.Background()
	own := system.LinkAttr{MTU: 1500, MAC: "52:54:00:00:00:01"}
	cards := &system.FakeLinkTuner{Links: map[string]system.LinkAttr{"home0": own, "star0": {MTU: 1500, MAC: "52:54:00:00:00:02"}}}
	b.deps.Links = cards
	b.uc = b.start()
	req := b.request()
	req.Domestic.WAN = &domain.WANConfig{Method: domain.MethodDHCP4, MTU: 1492, MAC: "02:11:22:33:44:55"}
	b.apply(req)
	b.vpnOn(domain.NasNetProfileName)
	if got := cards.Links["home0"]; got != (system.LinkAttr{MTU: 1492, MAC: "02:11:22:33:44:55"}) {
		t.Errorf("home0 runs with %+v", got)
	}
	if err := b.uc.ConfirmSetup(ctx, 0); err != nil {
		t.Fatal(err)
	}

	cur, err := b.uc.CurrentSetup(ctx)
	if err != nil || cur.Domestic.WAN.MTU != 1492 || cur.Domestic.WAN.MAC != "02:11:22:33:44:55" {
		t.Fatalf("current line = %+v %v", cur.Domestic.WAN, err)
	}
	// Left out altogether, a line keeps them. An empty value goes back to the card's.
	cur.RequestID, cur.Caller, cur.Domestic.WAN = "again", req.Caller, nil
	b.apply(*cur)
	b.until("waiting", inPhase(domain.SetupWaiting))
	if row := b.row("home0"); row.LinkMTU != 1492 || row.LinkMAC != "02:11:22:33:44:55" {
		t.Errorf("a line nobody touched lost its settings: %d %q", row.LinkMTU, row.LinkMAC)
	}
	if err := b.uc.ConfirmSetup(ctx, 0); err != nil {
		t.Fatal(err)
	}
	cur.RequestID, cur.Domestic.WAN = "plain", &domain.WANConfig{Method: domain.MethodDHCP4}
	b.apply(*cur)
	b.until("waiting", inPhase(domain.SetupWaiting))
	if got := cards.Links["home0"]; got != own {
		t.Errorf("home0 is not back to its own: %+v", got)
	}
	b.uc.stopSetupChecks()
	if did, err := b.timer(time.Now().Add(185 * time.Second)); err != nil || !did {
		t.Fatalf("timer: %v %v", did, err)
	}
	if got := cards.Links["home0"]; got.MTU != 1492 || got.MAC != "02:11:22:33:44:55" || b.row("home0").LinkMTU != 1492 {
		t.Errorf("after the undo: %+v, row %d", got, b.row("home0").LinkMTU)
	}
}

// The country is set before the change starts, so its undo has to be told.
func TestEnableAP_UndoPutsTheCountryBack(t *testing.T) {
	b := newSetupBox(t)
	ctx := context.Background()
	b.apply(b.request())
	b.vpnOn(domain.NasNetProfileName)
	if err := b.uc.ConfirmSetup(ctx, 0); err != nil {
		t.Fatal(err)
	}
	const was = "country DE:" // from a version that still asked
	if err := os.WriteFile(filepath.Join(b.dir, "reg"), []byte(was+"\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	vs, view, err := b.uc.EnableAP(ctx, domain.WifiConfig{InterfaceID: b.ids["wlan0"], SSID: "Lamp post", Band: "2g"})
	if err != nil || view == nil || b.country() != "country "+system.APCountry+":" {
		t.Fatalf("%+v %v, country %s, was %s", vs, err, b.country(), was)
	}
	if did, err := b.timer(time.Now().Add(95 * time.Second)); err != nil || !did {
		t.Fatalf("timer: %v %v", did, err)
	}
	if b.country() != was {
		t.Errorf("the undo left the cards on %s, want %s", b.country(), was)
	}
}

// Cables move, so an old search says nothing about today.
func TestFoundNets_OnlyWhileTheSearchIsRecent(t *testing.T) {
	u := &networkUsecase{}
	u.detect.checks = map[uint]portCheck{1: {checked: true, facts: lineFacts{Addr: netip.MustParsePrefix("192.168.5.60/24")}}, 2: {checked: true}}
	u.detect.lastPoll = time.Now()
	if got := u.foundNets(); len(got) != 1 || got[1].String() != "192.168.5.60/24" {
		t.Errorf("found = %v", got)
	}
	u.detect.lastPoll = time.Now().Add(-2 * time.Hour)
	if got := u.foundNets(); len(got) != 0 {
		t.Errorf("an old search still counts: %v", got)
	}
}
