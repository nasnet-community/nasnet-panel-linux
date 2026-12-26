package usecase

import (
	"context"
	"path/filepath"
	"testing"
	"time"

	"github.com/glebarez/sqlite"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"

	"github.com/nasnet-community/nasnet-panel-linux/internal/network/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/network/repository"
	"github.com/nasnet-community/nasnet-panel-linux/internal/network/system"
)

// A zone that isn't a whole number of hours off, which is where hour buckets go
// wrong first.
var tehran = time.FixedZone("+0330", 3*3600+1800)

type keeperFixture struct {
	*trafficKeeper
	repo repository.TrafficRepository
	db   *gorm.DB
	at   time.Time
	t    *testing.T
}

func newKeeperFixture(t *testing.T) *keeperFixture {
	t.Helper()
	db, err := gorm.Open(sqlite.Open(filepath.Join(t.TempDir(), "t.db")), &gorm.Config{
		Logger: logger.Default.LogMode(logger.Silent)})
	if err != nil {
		t.Fatal(err)
	}
	if err := db.AutoMigrate(&domain.TrafficHour{}, &domain.PathSpan{}, &domain.TrafficCounter{}, &domain.VPNTraffic{}); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if s, err := db.DB(); err == nil {
			s.Close()
		}
	})
	f := &keeperFixture{db: db, t: t, repo: repository.NewTrafficRepository(db),
		at: time.Date(2026, 12, 22, 21, 10, 0, 0, tehran)}
	f.start("boot-1")
	return f
}

// start is a new run of the panel, in the boot it is told.
func (f *keeperFixture) start(boot string) {
	f.trafficKeeper = newTrafficKeeper(f.repo)
	f.bootID, f.bootAt = boot, f.at
}

func home(rx, tx uint64) map[string]system.LinkStat {
	return map[string]system.LinkStat{"enp1s0": {RxBytes: rx, TxBytes: tx, RxPackets: rx / 1000, TxPackets: tx / 1000}}
}

func (f *keeperFixture) step(d time.Duration, links map[string]system.LinkStat, tunnels []tunnelTick, states map[string]spanState) {
	f.at = f.at.Add(d)
	var lines []lineTick
	for _, l := range []lineTick{{"enp1s0", true}, {"enp2s0", false}} {
		if _, ok := links[l.ifName]; ok {
			lines = append(lines, l)
		}
	}
	f.tick(context.Background(), trafficTick{at: f.at, links: links, lines: lines, tunnels: tunnels, states: states})
}

func (f *keeperFixture) hours(kind, subject string) map[int64]byteCount {
	f.t.Helper()
	rows, err := f.repo.HoursSince(context.Background(), 0, kind)
	if err != nil {
		f.t.Fatal(err)
	}
	out := map[int64]byteCount{}
	for _, r := range rows {
		if r.Subject == subject {
			out[r.HourUnix] = byteCount{r.RxBytes, r.TxBytes}
		}
	}
	return out
}

func (f *keeperFixture) todayOf(kind, subject string) byteCount {
	return f.now(f.at).today[trafficKey{kind, subject}]
}

func at(h, m int) int64 { return time.Date(2026, 12, 22, h, m, 0, 0, tehran).Unix() }

func TestTraffic_CountsFromTheFirstReading(t *testing.T) {
	f := newKeeperFixture(t)
	f.step(0, home(5_000_000, 1_000_000), nil, nil)
	if got := f.todayOf(domain.TrafficLine, "enp1s0"); got != (byteCount{}) {
		t.Fatalf("counted %+v from before the panel was there", got)
	}
	f.step(5*time.Second, home(5_500_000, 1_100_000), nil, nil)
	if got := f.todayOf(domain.TrafficLine, "enp1s0"); got != (byteCount{500_000, 100_000}) {
		t.Fatalf("today = %+v", got)
	}
	if got := f.now(f.at).rates[trafficKey{domain.TrafficLine, "enp1s0"}]; got != (byteCount{800_000, 160_000}) {
		t.Fatalf("rate = %+v, want bits a second", got)
	}
}

func TestTraffic_ARestartedPanelCountsOnAndNeverTwice(t *testing.T) {
	f := newKeeperFixture(t)
	f.step(0, home(1000_000, 0), nil, nil)
	f.step(5*time.Second, home(1500_000, 0), nil, nil)
	f.Flush(context.Background())
	// Killed after this tick, before it was written.
	f.step(5*time.Second, home(1700_000, 0), nil, nil)

	f.start("boot-1")
	f.step(20*time.Second, home(1900_000, 0), nil, nil)
	f.step(5*time.Second, home(2000_000, 0), nil, nil)
	if got := f.todayOf(domain.TrafficLine, "enp1s0").rx; got != 1000_000 {
		t.Fatalf("today = %d, want all of the 1,000,000 since the first reading", got)
	}
	f.Flush(context.Background())
	if got := f.hours(domain.TrafficLine, "enp1s0")[at(21, 0)].rx; got != 1000_000 {
		t.Fatalf("stored = %d", got)
	}
}

func TestTraffic_ARebootStartsTheCountersOver(t *testing.T) {
	f := newKeeperFixture(t)
	f.step(0, home(1000_000, 0), nil, nil)
	f.step(5*time.Second, home(3000_000, 0), nil, nil)
	f.Flush(context.Background())

	f.at = f.at.Add(2 * time.Minute)
	f.start("boot-2")
	// Higher than the last reading, so only the boot ID gives it away.
	f.step(30*time.Second, home(4000_000, 0), nil, nil)
	if got := f.todayOf(domain.TrafficLine, "enp1s0").rx; got != 6000_000 {
		t.Fatalf("today = %d, want 2,000,000 before and 4,000,000 after", got)
	}
}

func TestTraffic_ARecreatedTunnelStartsFromZero(t *testing.T) {
	f := newKeeperFixture(t)
	index := 6
	wg := func(rx uint64) map[string]system.LinkStat {
		return map[string]system.LinkStat{"nasnet-wg0": {RxBytes: rx, Index: index}}
	}
	mine, other := []tunnelTick{{"nasnet-wg0", "1", "enp2s0"}}, []tunnelTick{{"nasnet-wg0", "2", "enp2s0"}}
	f.step(0, wg(100_000), mine, nil)
	f.step(5*time.Second, wg(150_000), mine, nil)
	index++
	f.step(5*time.Second, wg(20_000), mine, nil) // recreated
	if got := f.todayOf(domain.TrafficVPN, "1").rx; got != 70_000 {
		t.Fatalf("today = %d, want 50,000 + 20,000", got)
	}
	// The slot went to another VPN on an interface of its own, whose count is
	// already past the old one.
	index++
	f.step(5*time.Second, wg(90_000), other, nil)
	if got := f.todayOf(domain.TrafficVPN, "2").rx; got != 90_000 {
		t.Fatalf("the other VPN = %d, want all 90,000 of its own", got)
	}
	if got := f.todayOf(domain.TrafficVPN, "1").rx; got != 70_000 {
		t.Fatalf("the first VPN moved to %d", got)
	}
}

// Turning on another VPN gives it the same interface, and its counter goes on.
func TestTraffic_TheNextVPNDoesNotGetTheLastOnesBytes(t *testing.T) {
	f := newKeeperFixture(t)
	wg := func(rx uint64) map[string]system.LinkStat {
		return map[string]system.LinkStat{"nasnet-wg0": {RxBytes: rx, Index: 9}}
	}
	mine, other := []tunnelTick{{"nasnet-wg0", "1", "enp2s0"}}, []tunnelTick{{"nasnet-wg0", "2", "enp2s0"}}
	f.step(0, wg(100_000), mine, nil)
	f.step(5*time.Second, wg(900_000), mine, nil)
	f.step(5*time.Second, wg(930_000), other, nil)
	if a, b := f.todayOf(domain.TrafficVPN, "1").rx, f.todayOf(domain.TrafficVPN, "2").rx; a != 800_000 || b != 30_000 {
		t.Errorf("today = %d and %d, want 800,000 and 30,000", a, b)
	}
	if got := f.todayOf(domain.TrafficPath, domain.PathForeign).rx; got != 830_000 {
		t.Errorf("foreign today = %d, want 830,000", got)
	}
}

// One MiB through the VPN over a line of its own: the line carries it plus the
// wrapping, and none of that is domestic.
func TestTraffic_TheVPNsOwnPacketsAreNotDomestic(t *testing.T) {
	f := newKeeperFixture(t)
	const packets, payload = 1000, 1_000_000
	links := func(n uint64, direct uint64) map[string]system.LinkStat {
		return map[string]system.LinkStat{
			"nasnet-wg0": {RxBytes: n * (payload + 32*packets), TxBytes: n * (payload/10 + 32*packets),
				RxPackets: n * packets, TxPackets: n * packets},
			"enp1s0": {RxBytes: n*(payload+74*packets) + direct, TxBytes: n*(payload/10+74*packets) + direct/10,
				RxPackets: n*packets + direct/1000, TxPackets: n*packets + direct/1000},
		}
	}
	tunnels := []tunnelTick{{"nasnet-wg0", "1", "enp1s0"}}
	f.step(0, links(0, 0), tunnels, nil)
	f.step(5*time.Second, links(1, 0), tunnels, nil)
	f.step(5*time.Second, links(2, 300_000), tunnels, nil)

	if got := f.todayOf(domain.TrafficPath, domain.PathForeign); got != (byteCount{2 * payload, 2 * payload / 10}) {
		t.Errorf("foreign = %+v, want just what went through", got)
	}
	if got := f.todayOf(domain.TrafficPath, domain.PathDomestic); got != (byteCount{300_000, 30_000}) {
		t.Errorf("domestic = %+v, want only the direct part", got)
	}
	if got := f.todayOf(domain.TrafficLine, "enp1s0").rx; got != 2*(payload+74*packets)+300_000 {
		t.Errorf("the line = %d, want everything on the wire", got)
	}
}

// The tunnel's counter is read a moment ahead of the line's.
func TestTraffic_WhatTheLineHasNotCountedYetComesOffLater(t *testing.T) {
	f := newKeeperFixture(t)
	links := func(wg, line uint64) map[string]system.LinkStat {
		return map[string]system.LinkStat{"nasnet-wg0": {RxBytes: wg}, "enp1s0": {RxBytes: line}}
	}
	tunnels := []tunnelTick{{"nasnet-wg0", "1", "enp1s0"}}
	f.step(0, links(0, 0), tunnels, nil)
	f.step(5*time.Second, links(100_000, 60_000), tunnels, nil)
	f.step(5*time.Second, links(100_000, 100_000), tunnels, nil)
	if got := f.todayOf(domain.TrafficPath, domain.PathDomestic); got != (byteCount{}) {
		t.Errorf("domestic = %+v, want nothing", got)
	}
}

func TestTraffic_AnotherLineIsNeverDomestic(t *testing.T) {
	f := newKeeperFixture(t)
	links := func(n uint64) map[string]system.LinkStat {
		return map[string]system.LinkStat{"enp2s0": {RxBytes: n}}
	}
	f.step(0, links(0), nil, nil)
	f.step(5*time.Second, links(9000), nil, nil)
	if got := f.now(f.at).today; len(got) != 1 || got[trafficKey{domain.TrafficLine, "enp2s0"}].rx != 9000 {
		t.Errorf("today = %+v, want only the line itself", got)
	}
}

func TestTraffic_LocalHoursAndDays(t *testing.T) {
	f := newKeeperFixture(t)
	f.at = time.Date(2026, 12, 22, 23, 59, 50, 0, tehran)
	f.step(0, home(0, 0), nil, nil)
	f.step(5*time.Second, home(1000, 0), nil, nil)
	f.step(10*time.Second, home(5000, 0), nil, nil) // 5 s each side of midnight
	f.Flush(context.Background())
	midnight := time.Date(2026, 12, 23, 0, 0, 0, 0, tehran).Unix()
	got := f.hours(domain.TrafficLine, "enp1s0")
	if got[at(23, 0)].rx != 3000 || got[midnight].rx != 2000 {
		t.Errorf("hours = %+v", got)
	}
	if today := f.todayOf(domain.TrafficLine, "enp1s0").rx; today != 2000 {
		t.Errorf("today = %d, want only what came after midnight", today)
	}
}

func TestTraffic_AGapIsSpreadOverItsHours(t *testing.T) {
	f := newKeeperFixture(t)
	f.at = time.Date(2026, 12, 22, 18, 30, 0, 0, tehran)
	f.step(0, home(0, 0), nil, nil)
	f.Flush(context.Background())
	f.start("boot-1")
	f.step(2*time.Hour, home(4000, 0), nil, nil)
	f.Flush(context.Background())
	got := f.hours(domain.TrafficLine, "enp1s0")
	if got[at(18, 0)].rx != 1000 || got[at(19, 0)].rx != 2000 || got[at(20, 0)].rx != 1000 {
		t.Errorf("hours = %+v, want 1000, 2000, 1000", got)
	}
}

func TestTraffic_WritesRarely(t *testing.T) {
	f := newKeeperFixture(t)
	writes := 0
	if err := f.db.Callback().Create().After("gorm:create").Register("count", func(*gorm.DB) { writes++ }); err != nil {
		t.Fatal(err)
	}
	f.at = time.Date(2026, 12, 22, 21, 0, 0, 0, tehran)
	for i := 0; i < 59*12; i++ { // 59 minutes of ticks
		f.step(5*time.Second, home(uint64(i)*1000, 0), nil, map[string]spanState{domain.PathDomestic: {state: domain.SpanWorking}})
	}
	// Hours and counters each time, plus the one new span.
	if writes > 2*12+1 {
		t.Errorf("%d inserts in an hour", writes)
	}
}

func TestTraffic_NothingIsStoredBeforeTheClockIsSet(t *testing.T) {
	f := newKeeperFixture(t)
	f.at = time.Date(1970, 1, 1, 0, 1, 0, 0, tehran)
	f.step(0, home(0, 0), nil, map[string]spanState{domain.PathDomestic: {state: domain.SpanWorking}})
	f.step(5*time.Second, home(1000, 0), nil, nil)
	if n := f.now(f.at); len(n.open) != 0 || len(n.today) != 0 {
		t.Errorf("stored %+v in 1970", n)
	}
}

func TestTraffic_AFailedWriteIsTriedAgain(t *testing.T) {
	f := newKeeperFixture(t)
	works := map[string]spanState{domain.PathDomestic: {state: domain.SpanWorking}}
	f.step(0, home(0, 0), nil, works)
	if err := f.db.Exec("ALTER TABLE network_traffic_counters RENAME TO gone").Error; err != nil {
		t.Fatal(err)
	}
	f.step(5*time.Minute, home(1000, 0), nil, works)
	f.step(5*time.Second, home(1500, 0), nil, map[string]spanState{domain.PathDomestic: {state: domain.SpanDown}})
	if err := f.db.Exec("ALTER TABLE gone RENAME TO network_traffic_counters").Error; err != nil {
		t.Fatal(err)
	}
	f.Flush(context.Background())
	if got := f.hours(domain.TrafficLine, "enp1s0")[at(21, 0)].rx; got != 1500 {
		t.Errorf("stored %d, want 1500 once", got)
	}
	spans, err := f.repo.SpansSince(context.Background(), 0)
	if err != nil || len(spans) != 2 {
		t.Fatalf("spans = %+v, %v", spans, err)
	}
}

func TestTraffic_OldRowsGo(t *testing.T) {
	f := newKeeperFixture(t)
	f.step(0, home(0, 0), nil, map[string]spanState{domain.PathDomestic: {state: domain.SpanWorking}})
	f.step(5*time.Second, home(1000, 0), nil, nil)
	f.Flush(context.Background())
	f.step(36*24*time.Hour, home(1000, 0), nil, nil)
	if got := f.hours(domain.TrafficLine, "enp1s0"); len(got) != 0 {
		t.Errorf("hours = %+v after 36 days", got)
	}
	if spans, _ := f.repo.SpansSince(context.Background(), 0); len(spans) != 0 {
		t.Errorf("spans = %+v after 36 days", spans)
	}
}

func pathIs(state string) map[string]spanState {
	return map[string]spanState{domain.PathForeign: {state: state}}
}

func (f *keeperFixture) spanList() []HistorySpan {
	f.t.Helper()
	v, err := f.history(context.Background(), 24, f.at)
	if err != nil {
		f.t.Fatal(err)
	}
	return v.Spans
}

func wantSpans(t *testing.T, got []HistorySpan, want ...string) {
	t.Helper()
	var have []string
	for _, s := range got {
		have = append(have, s.State+" "+s.From.In(tehran).Format("15:04:05")+"-"+s.To.In(tehran).Format("15:04:05"))
	}
	if len(have) != len(want) {
		t.Fatalf("spans = %v, want %v", have, want)
	}
	for i := range want {
		if have[i] != want[i] {
			t.Fatalf("spans = %v, want %v", have, want)
		}
	}
}

func TestSpans_ARestartIsNotABreak(t *testing.T) {
	f := newKeeperFixture(t)
	f.step(0, nil, nil, pathIs(domain.SpanWorking))
	f.step(5*time.Second, nil, nil, pathIs(domain.SpanWorking))
	f.Flush(context.Background())
	f.start("boot-1")
	f.step(time.Minute, nil, nil, pathIs("")) // warming up
	f.step(5*time.Second, nil, nil, pathIs(domain.SpanWorking))
	wantSpans(t, f.spanList(), "working 21:10:00-21:11:10")
}

func TestSpans_ACrashEndsWhereThePanelLastKnew(t *testing.T) {
	f := newKeeperFixture(t)
	f.step(0, home(0, 0), nil, pathIs(domain.SpanWorking))
	f.step(5*time.Minute, home(1, 0), nil, pathIs(domain.SpanWorking)) // written
	f.step(2*time.Minute, home(2, 0), nil, pathIs(domain.SpanWorking)) // lost with the power
	f.at = time.Date(2026, 12, 22, 22, 0, 0, 0, tehran)
	f.start("boot-2")
	f.step(0, home(0, 0), nil, pathIs(domain.SpanBlocked))
	f.step(time.Minute, home(1, 0), nil, pathIs(domain.SpanBlocked))
	wantSpans(t, f.spanList(), "working 21:10:00-21:15:00", "off 21:15:00-22:00:00", "blocked 22:00:00-22:01:00")
}

func TestSpans_AQuickRebootIsStillOff(t *testing.T) {
	f := newKeeperFixture(t)
	f.step(0, home(0, 0), nil, pathIs(domain.SpanWorking))
	f.step(5*time.Minute, home(1, 0), nil, pathIs(domain.SpanWorking))
	f.start("boot-2")
	f.step(90*time.Second, home(1, 0), nil, pathIs(domain.SpanWorking))
	f.step(30*time.Second, home(1, 0), nil, pathIs(domain.SpanWorking))
	wantSpans(t, f.spanList(), "working 21:10:00-21:15:00", "off 21:15:00-21:16:30", "working 21:16:30-21:17:00")
}

func TestSpans_StartWhenItReallyBegan(t *testing.T) {
	f := newKeeperFixture(t)
	f.step(0, nil, nil, pathIs(domain.SpanWorking))
	f.step(time.Minute, nil, nil, pathIs(domain.SpanWorking))
	f.at = f.at.Add(time.Minute)
	f.step(0, nil, nil, map[string]spanState{domain.PathForeign: {state: domain.SpanBlocked, since: f.at.Add(-25 * time.Second)}})
	f.step(5*time.Second, nil, nil, pathIs(domain.SpanBlocked))
	wantSpans(t, f.spanList(), "working 21:10:00-21:11:35", "blocked 21:11:35-21:12:05")
}

func TestSpans_APathThatIsTakenAwayLeavesNoOffTime(t *testing.T) {
	f := newKeeperFixture(t)
	f.step(0, nil, nil, pathIs(domain.SpanWorking))
	f.step(time.Minute, nil, nil, pathIs(domain.SpanWorking))
	f.step(5*time.Second, nil, nil, nil)
	f.step(time.Hour, nil, nil, pathIs(domain.SpanWorking))
	f.step(time.Minute, nil, nil, pathIs(domain.SpanWorking))
	wantSpans(t, f.spanList(), "working 21:10:00-21:11:00", "working 22:11:05-22:12:05")
}

func TestHistory_EveryHourIsThere(t *testing.T) {
	f := newKeeperFixture(t)
	f.step(0, home(0, 0), nil, nil)
	f.step(5*time.Second, home(700, 70), nil, nil)
	v, err := f.history(context.Background(), 24, f.at)
	if err != nil {
		t.Fatal(err)
	}
	if len(v.Hours) != 24 || v.Hours[0].At.Unix() != at(22, 0)-24*3600 || v.Hours[23].At.Unix() != at(21, 0) {
		t.Fatalf("hours run from %v to %v", v.Hours[0].At, v.Hours[len(v.Hours)-1].At)
	}
	if h := v.Hours[23]; h.DomesticRx != 700 || h.DomesticTx != 70 || h.ForeignRx != 0 {
		t.Errorf("this hour = %+v, want what isn't stored yet too", h)
	}
	f.Flush(context.Background())
	again, _ := f.history(context.Background(), 24, f.at)
	if again.Hours[23] != v.Hours[23] {
		t.Errorf("storing it changed the hour: %+v", again.Hours[23])
	}
}

func vpns(foreign, one, two string) map[string]spanState {
	return map[string]spanState{
		domain.PathForeign: {state: foreign},
		"vpn:1":            {state: one, name: "NasNet VPN"},
		"vpn:2":            {state: two, name: "Frankfurt"},
	}
}

func TestVPNDrop_AnotherOneTookOver(t *testing.T) {
	f := newKeeperFixture(t)
	f.step(0, nil, nil, vpns("working", "in_use", "spare"))
	if f.now(f.at).drop != nil {
		t.Fatal("a drop before anything dropped")
	}
	f.step(time.Minute, nil, nil, vpns("blocked", "down", "down"))
	d := f.now(f.at).drop
	if d == nil || d.From.Unix() != at(21, 11) || d.To != nil || d.TakenOverBy != "" {
		t.Fatalf("drop = %+v, want one still going on", d)
	}
	f.step(2*time.Minute, nil, nil, vpns("working", "down", "in_use"))
	d = f.now(f.at).drop
	if d.To == nil || d.To.Unix() != at(21, 13) || d.TakenOverBy != "Frankfurt" {
		t.Fatalf("drop = %+v, want Frankfurt at 21:13", d)
	}
	// Coming back later is not part of it, and a restart keeps the story.
	f.step(time.Hour/10, nil, nil, vpns("working", "in_use", "spare"))
	f.Flush(context.Background())
	f.start("boot-1")
	f.step(5*time.Second, nil, nil, vpns("working", "in_use", "spare"))
	d = f.now(f.at).drop
	if d == nil || d.TakenOverBy != "Frankfurt" || d.To.Unix() != at(21, 13) {
		t.Fatalf("after a restart the drop is %+v", d)
	}
}

func TestVPNDrop_TheSameOneCameBack(t *testing.T) {
	f := newKeeperFixture(t)
	f.step(0, nil, nil, vpns("working", "in_use", "down"))
	f.step(time.Minute, nil, nil, vpns("blocked", "down", "down"))
	f.step(time.Minute, nil, nil, vpns("working", "in_use", "down"))
	d := f.now(f.at).drop
	if d == nil || d.To == nil || d.To.Unix() != at(21, 12) || d.TakenOverBy != "" {
		t.Fatalf("drop = %+v", d)
	}
}

func TestVPNDrop_TurningOneOffIsNotADrop(t *testing.T) {
	f := newKeeperFixture(t)
	f.step(0, nil, nil, vpns("working", "in_use", "spare"))
	off := vpns("working", "", "in_use")
	delete(off, "vpn:1")
	f.step(time.Minute, nil, nil, off)
	if d := f.now(f.at).drop; d != nil {
		t.Fatalf("drop = %+v", d)
	}
}

func wg(rx, tx uint64, index int) map[string]system.LinkStat {
	return map[string]system.LinkStat{"nasnet-wg0": {RxBytes: rx, TxBytes: tx, Index: index}}
}

func (f *keeperFixture) reset(links map[string]system.LinkStat) {
	f.t.Helper()
	if err := f.resetTotal(context.Background(), "3", "nasnet-wg0", f.at, func() map[string]system.LinkStat { return links }); err != nil {
		f.t.Fatal(err)
	}
}

func (f *keeperFixture) total(what string, rx, tx int64) {
	f.t.Helper()
	if got := f.now(f.at).total["3"].byteCount; got != (byteCount{rx, tx}) {
		f.t.Errorf("%s: total %+v, want %d and %d", what, got, rx, tx)
	}
}

func TestVPNTotal_SurvivesANewInterfaceAndAReboot(t *testing.T) {
	f := newKeeperFixture(t)
	mine := []tunnelTick{{ifName: "nasnet-wg0", owner: "3"}}
	f.step(0, wg(0, 0, 4), mine, nil)
	f.step(5*time.Second, wg(1000, 100, 4), mine, nil)
	f.step(5*time.Second, wg(300, 30, 9), mine, nil) // made again
	f.total("a new interface", 1300, 130)
	f.step(5*time.Second, nil, nil, nil) // off for a while
	f.step(5*time.Second, wg(50, 5, 11), mine, nil)
	f.total("off and on", 1350, 135)
	f.Flush(context.Background())

	f.start("boot-2")
	f.step(time.Minute, wg(700, 70, 4), mine, nil)
	f.total("a reboot", 2050, 205)
}

func TestVPNTotal_AResetIsOnlyAboutTheTotal(t *testing.T) {
	f := newKeeperFixture(t)
	mine := []tunnelTick{{ifName: "nasnet-wg0", owner: "3"}}
	f.step(0, wg(0, 0, 4), mine, nil)
	f.step(5*time.Second, wg(1000, 100, 4), mine, nil)
	f.at = f.at.Add(3 * time.Second)
	f.reset(wg(1600, 160, 4))
	f.total("right after", 0, 0)
	if since := f.now(f.at).total["3"].since; since != f.at.Unix() {
		t.Errorf("counted since %d, want now", since)
	}
	f.step(2*time.Second, wg(2000, 200, 4), mine, nil)
	f.total("the next tick, without what came before the reset", 400, 40)
	if got := f.todayOf(domain.TrafficVPN, "3"); got != (byteCount{2000, 200}) {
		t.Errorf("today = %+v, a reset has no say in it", got)
	}
	f.Flush(context.Background())
	if got := f.hours(domain.TrafficVPN, "3")[at(21, 0)]; got != (byteCount{2000, 200}) {
		t.Errorf("the hour = %+v", got)
	}
}

// The power goes right after the reset: the old total must not come back.
func TestVPNTotal_AResetIsWrittenAtOnce(t *testing.T) {
	f := newKeeperFixture(t)
	mine := []tunnelTick{{ifName: "nasnet-wg0", owner: "3"}}
	f.step(0, wg(0, 0, 4), mine, nil)
	f.step(5*time.Second, wg(5000, 500, 4), mine, nil)
	f.Flush(context.Background())
	f.reset(wg(5000, 500, 4))

	f.start("boot-2")
	f.step(time.Minute, wg(20, 2, 4), mine, nil)
	f.total("after the power cut", 20, 2)
}

func TestVPNTotal_AResetThatCantBeStoredChangesNothing(t *testing.T) {
	f := newKeeperFixture(t)
	mine := []tunnelTick{{ifName: "nasnet-wg0", owner: "3"}}
	f.step(0, wg(0, 0, 4), mine, nil)
	f.step(5*time.Second, wg(1000, 100, 4), mine, nil)
	if err := f.db.Migrator().DropTable(&domain.VPNTraffic{}); err != nil {
		t.Fatal(err)
	}
	if err := f.resetTotal(context.Background(), "3", "nasnet-wg0", f.at, func() map[string]system.LinkStat { return wg(1500, 150, 4) }); err == nil {
		t.Fatal("a reset that wasn't stored passed")
	}
	f.step(5*time.Second, wg(1500, 150, 4), mine, nil)
	f.total("still counted", 1500, 150)
}

// An update brings the totals. They start from the hours that are there.
func TestVPNTotal_StartsFromTheKeptHours(t *testing.T) {
	f := newKeeperFixture(t)
	err := f.repo.Flush(context.Background(), []domain.TrafficHour{
		{HourUnix: at(3, 0), Kind: domain.TrafficVPN, Subject: "3", RxBytes: 70, TxBytes: 7},
		{HourUnix: at(9, 0), Kind: domain.TrafficVPN, Subject: "3", RxBytes: 30, TxBytes: 3},
		{HourUnix: at(9, 0), Kind: domain.TrafficPath, Subject: domain.PathForeign, RxBytes: 30, TxBytes: 3},
	}, nil, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	f.step(0, nil, nil, nil)
	f.total("after an update", 100, 10)
	if since := f.now(f.at).total["3"].since; since != at(3, 0) {
		t.Errorf("since %d", since)
	}
	f.reset(nil)
	f.start("boot-1")
	f.step(time.Second, nil, nil, nil)
	f.total("a reset one stays at zero", 0, 0)
}
