package usecase

import (
	"context"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/nasnet-community/nasnet-panel-linux/internal/network/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/network/repository"
	"github.com/nasnet-community/nasnet-panel-linux/internal/network/system"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/logger"
)

const (
	// Routers run from SD cards, so the minutes in between stay in memory.
	trafficFlushEvery = 5 * time.Minute
	trafficKeep       = 35 * 24 * time.Hour
	// A panel restart or update fits in this; longer than that nobody knows.
	spanBridge = 10 * time.Minute
	// Boards without a clock battery boot in the past, and hours filed there
	// would never be seen again.
	clockFloor = 1735689600 // 2025-01-01

	// What WireGuard adds to each packet. Its interface counts the header and the
	// tag, and on the line the packet also has UDP, IP and Ethernet around it.
	wgCounted = 32
	wgOnLine  = 42
)

const (
	vpnSubject  = "vpn:"
	lineSubject = "line:"
)

type byteCount struct{ rx, tx int64 }

func (b byteCount) plus(o byteCount) byteCount { return byteCount{b.rx + o.rx, b.tx + o.tx} }

type trafficKey struct{ kind, subject string }

type hourKey struct {
	hour int64
	trafficKey
}

type lineTick struct {
	ifName   string
	domestic bool
}

type tunnelTick struct {
	ifName string
	owner  string // the profile ID, since a tunnel's name is reused
	rides  string // the line its own packets leave by
}

// spanState is what a path, VPN or line is doing. An empty state means it isn't
// known yet. since is when it really began, if that was before anyone noticed.
type spanState struct {
	state, name string
	since       time.Time
}

type trafficTick struct {
	at      time.Time
	links   map[string]system.LinkStat
	lines   []lineTick
	tunnels []tunnelTick
	states  map[string]spanState
}

type seenLink struct {
	stat  system.LinkStat
	owner string
}

// VPNDrop is the last time a VPN in use stopped answering.
type VPNDrop struct {
	From time.Time  `json:"from"`
	To   *time.Time `json:"to"`
	// Empty when the same VPN came back, or nothing has yet.
	TakenOverBy string `json:"taken_over_by"`
}

// trafficKeeper turns what the health loop reads into hours and spans.
type trafficKeeper struct {
	mu     sync.Mutex
	repo   repository.TrafficRepository
	bootID string
	bootAt time.Time
	loaded bool

	seen     map[string]seenLink // nil until the first tick
	stored   map[string]domain.TrafficCounter
	counters []domain.TrafficCounter
	owed     map[string]byteCount
	rates    map[trafficKey]byteCount // bits a second
	lastAt   time.Time

	pending map[hourKey]byteCount
	today   map[trafficKey]byteCount
	day     int64

	open     map[string]*domain.PathSpan
	closed   []*domain.PathSpan // not written yet
	unknown  map[string]time.Time
	before   map[string]bool // open spans of the last run, not looked at yet
	rebooted bool
	drop     *VPNDrop

	lastFlush, lastPrune time.Time
}

func newTrafficKeeper(repo repository.TrafficRepository) *trafficKeeper {
	k := &trafficKeeper{
		repo: repo, owed: map[string]byteCount{}, rates: map[trafficKey]byteCount{},
		pending: map[hourKey]byteCount{}, today: map[trafficKey]byteCount{},
		open: map[string]*domain.PathSpan{}, unknown: map[string]time.Time{}, before: map[string]bool{},
	}
	k.bootID, k.bootAt = system.Boot()
	return k
}

func (k *trafficKeeper) tick(ctx context.Context, t trafficTick) {
	k.mu.Lock()
	defer k.mu.Unlock()
	if t.at.Unix() < clockFloor || !k.load(ctx, t.at) {
		return
	}
	if d := dayStart(t.at); d != k.day {
		k.day, k.today = d, map[trafficKey]byteCount{}
	}
	newHour := !k.lastAt.IsZero() && hourStart(k.lastAt) != hourStart(t.at)
	if t.links != nil {
		k.count(t)
	}

	moved := false
	for subject, s := range t.states {
		moved = k.observe(subject, s, t.at) || moved
	}
	for subject := range k.open {
		if _, ok := t.states[subject]; !ok {
			k.close(subject)
			moved = true
		}
	}
	for subject := range k.unknown {
		if _, ok := t.states[subject]; !ok {
			delete(k.unknown, subject)
		}
	}

	if moved || newHour || t.at.Sub(k.lastFlush) >= trafficFlushEvery {
		k.flush(ctx, t.at)
	}
	if moved {
		k.findDrop(ctx, t.at)
	}
	if k.repo != nil && t.at.Sub(k.lastPrune) >= 24*time.Hour {
		k.lastPrune = t.at
		if err := k.repo.Prune(ctx, t.at.Add(-trafficKeep).Unix()); err != nil {
			logger.GetLogger().WithError(err).Warn("[Network] could not remove old traffic rows")
		}
	}
}

// load picks up where the last run stopped. Until that works nothing is counted:
// guessing would count the same bytes twice.
func (k *trafficKeeper) load(ctx context.Context, now time.Time) bool {
	if k.loaded {
		return true
	}
	k.day, k.lastFlush = dayStart(now), now
	k.stored = map[string]domain.TrafficCounter{}
	if k.repo == nil {
		k.loaded = true
		return true
	}
	counters, err := k.repo.Counters(ctx)
	if err != nil {
		return false
	}
	spans, err := k.repo.OpenSpans(ctx)
	if err != nil {
		return false
	}
	hours, err := k.repo.HoursSince(ctx, k.day, domain.TrafficPath, domain.TrafficLine, domain.TrafficVPN)
	if err != nil {
		return false
	}
	for _, c := range counters {
		k.stored[c.IfName] = c
		k.rebooted = k.rebooted || c.BootID != k.bootID
	}
	for i := range spans {
		if old := k.open[spans[i].Subject]; old != nil {
			k.close(old.Subject)
		}
		k.open[spans[i].Subject], k.before[spans[i].Subject] = &spans[i], true
	}
	for _, h := range hours {
		key := trafficKey{h.Kind, h.Subject}
		k.today[key] = k.today[key].plus(byteCount{h.RxBytes, h.TxBytes})
	}
	k.loaded = true
	k.findDrop(ctx, now)
	return true
}

func (k *trafficKeeper) count(t trafficTick) {
	took := t.at.Sub(k.lastAt).Seconds()
	live := k.seen != nil && took > 0
	k.rates = map[trafficKey]byteCount{}
	k.counters = k.counters[:0]
	owners := map[string]string{}
	add := func(kind, subject string, n byteCount, from time.Time) {
		key := trafficKey{kind, subject}
		if live {
			r := byteCount{int64(float64(n.rx) * 8 / took), int64(float64(n.tx) * 8 / took)}
			k.rates[key] = k.rates[key].plus(r)
		}
		spreadHours(from, t.at, n, func(hour int64, part byteCount) {
			h := hourKey{hour, key}
			k.pending[h] = k.pending[h].plus(part)
			if hour >= k.day {
				k.today[key] = k.today[key].plus(part)
			}
		})
	}
	keep := func(ifName, owner string) {
		c := t.links[ifName]
		owners[ifName] = owner
		k.counters = append(k.counters, domain.TrafficCounter{
			IfName: ifName, Owner: owner, BootID: k.bootID, AtUnix: t.at.Unix(),
			RxBytes: int64(c.RxBytes), TxBytes: int64(c.TxBytes),
			RxPackets: int64(c.RxPackets), TxPackets: int64(c.TxPackets),
		})
	}

	carried := map[string]byteCount{}
	for _, tn := range t.tunnels {
		if _, ok := t.links[tn.ifName]; !ok {
			continue
		}
		d, from, ok := k.delta(tn.ifName, tn.owner, t)
		keep(tn.ifName, tn.owner)
		if !ok {
			continue
		}
		inner := byteCount{
			max(int64(d.RxBytes)-wgCounted*int64(d.RxPackets), 0),
			max(int64(d.TxBytes)-wgCounted*int64(d.TxPackets), 0),
		}
		add(domain.TrafficVPN, tn.owner, inner, from)
		add(domain.TrafficPath, domain.PathForeign, inner, from)
		carried[tn.rides] = carried[tn.rides].plus(byteCount{
			int64(d.RxBytes) + wgOnLine*int64(d.RxPackets),
			int64(d.TxBytes) + wgOnLine*int64(d.TxPackets),
		})
	}
	for _, l := range t.lines {
		if _, ok := t.links[l.ifName]; !ok {
			continue
		}
		d, from, ok := k.delta(l.ifName, "", t)
		keep(l.ifName, "")
		if !ok {
			continue
		}
		all := byteCount{int64(d.RxBytes), int64(d.TxBytes)}
		add(domain.TrafficLine, l.ifName, all, from)
		if !l.domestic {
			continue
		}
		// A VPN on this line is already counted as foreign. The two counters are
		// read a moment apart, so what doesn't fit now comes off the next tick.
		vpn, owed := carried[l.ifName], k.owed[l.ifName]
		direct := byteCount{all.rx - vpn.rx - owed.rx, all.tx - vpn.tx - owed.tx}
		k.owed[l.ifName] = byteCount{
			min(max(-direct.rx, 0), vpn.rx), min(max(-direct.tx, 0), vpn.tx),
		}
		add(domain.TrafficPath, domain.PathDomestic,
			byteCount{max(direct.rx, 0), max(direct.tx, 0)}, from)
	}

	k.seen = make(map[string]seenLink, len(t.links))
	for name, stat := range t.links {
		k.seen[name] = seenLink{stat, owners[name]}
	}
	k.lastAt = t.at
}

// delta is what an interface moved since it was last read, and since when. Not
// ok means there is nothing to compare with yet.
func (k *trafficKeeper) delta(ifName, owner string, t trafficTick) (system.LinkStat, time.Time, bool) {
	cur := t.links[ifName]
	if k.seen != nil {
		// Through the monotonic clock, so setting the time doesn't make a gap.
		from := t.at.Add(-t.at.Sub(k.lastAt))
		// The next VPN gets the same interface, and its counter just goes on.
		prev, was := k.seen[ifName]
		if rebuilt := prev.stat.Index != cur.Index && prev.stat.Index != 0 && cur.Index != 0; was && !rebuilt {
			return counterDelta(prev.stat, cur), from, true
		}
		return cur, from, true
	}
	row, ok := k.stored[ifName]
	if !ok || row.Owner != owner {
		return system.LinkStat{}, time.Time{}, false
	}
	prev := system.LinkStat{
		RxBytes: uint64(row.RxBytes), TxBytes: uint64(row.TxBytes),
		RxPackets: uint64(row.RxPackets), TxPackets: uint64(row.TxPackets),
	}
	from := time.Unix(row.AtUnix, 0)
	if row.BootID != k.bootID {
		prev = system.LinkStat{}
		if k.bootAt.After(from) {
			from = k.bootAt
		}
	}
	if oldest := t.at.Add(-trafficKeep); from.Before(oldest) {
		from = oldest
	}
	if from.After(t.at) {
		from = t.at
	}
	return counterDelta(prev, cur), from.In(t.at.Location()), true
}

// A counter that went down belongs to a new interface under the old name.
func counterDelta(prev, cur system.LinkStat) system.LinkStat {
	if cur.RxBytes < prev.RxBytes || cur.TxBytes < prev.TxBytes ||
		cur.RxPackets < prev.RxPackets || cur.TxPackets < prev.TxPackets {
		return cur
	}
	return system.LinkStat{
		RxBytes: cur.RxBytes - prev.RxBytes, TxBytes: cur.TxBytes - prev.TxBytes,
		RxPackets: cur.RxPackets - prev.RxPackets, TxPackets: cur.TxPackets - prev.TxPackets,
	}
}

// spreadHours files n under the hours it fell in, evenly when a gap covers more
// than one.
func spreadHours(from, to time.Time, n byteCount, add func(hour int64, part byteCount)) {
	if n == (byteCount{}) {
		return
	}
	left, total := n, float64(to.Sub(from))
	for at := from; hourStart(at) < hourStart(to); {
		next := time.Unix(hourStart(at)+3600, 0).In(to.Location())
		share := float64(next.Sub(at)) / total
		part := byteCount{int64(float64(n.rx) * share), int64(float64(n.tx) * share)}
		add(hourStart(at), part)
		left = byteCount{left.rx - part.rx, left.tx - part.tx}
		at = next
	}
	add(hourStart(to), left)
}

// hourStart is the start of the local hour: Tehran's begin at half past in UTC.
func hourStart(t time.Time) int64 {
	_, off := t.Zone()
	local := t.Unix() + int64(off)
	return local - local%3600 - int64(off)
}

func dayStart(t time.Time) int64 {
	y, m, d := t.Date()
	return time.Date(y, m, d, 0, 0, 0, 0, t.Location()).Unix()
}

// observe moves a subject's span along and says whether it changed state.
func (k *trafficKeeper) observe(subject string, s spanState, at time.Time) bool {
	if s.state == "" {
		if _, ok := k.unknown[subject]; !ok {
			k.unknown[subject] = at
		}
		return false
	}
	start := at
	if since, ok := k.unknown[subject]; ok {
		start = since
		delete(k.unknown, subject)
	}
	cur := k.open[subject]
	if cur != nil {
		gap := time.Duration(start.Unix()-cur.ToUnix) * time.Second
		if (k.before[subject] && k.rebooted) || gap > spanBridge {
			k.close(subject)
			if (subject == domain.PathDomestic || subject == domain.PathForeign) && gap > 0 {
				k.closed = append(k.closed, &domain.PathSpan{Subject: subject, State: domain.SpanOff,
					FromUnix: cur.ToUnix, ToUnix: start.Unix()})
			}
			cur = nil
		}
		delete(k.before, subject)
	}
	if cur != nil && cur.State == s.state {
		cur.ToUnix, cur.Name = max(cur.ToUnix, at.Unix()), s.name
		return false
	}
	if cur != nil {
		if s.since.Unix() > cur.FromUnix && s.since.Before(at) {
			start = s.since
		}
		cur.ToUnix = start.Unix()
		k.close(subject)
	}
	k.open[subject] = &domain.PathSpan{Subject: subject, State: s.state, Name: s.name,
		FromUnix: start.Unix(), ToUnix: at.Unix(), Open: true}
	return true
}

// isNew is true for a VPN still in its first minutes of trying. One that was
// already down before a restart isn't.
func (k *trafficKeeper) isNew(subject string, now time.Time) bool {
	if k == nil {
		return false
	}
	k.mu.Lock()
	defer k.mu.Unlock()
	if s := k.open[subject]; s != nil && s.State == domain.SpanDown {
		return false
	}
	since, ok := k.unknown[subject]
	return !ok || now.Sub(since) < vpnConnectWait
}

func (k *trafficKeeper) close(subject string) {
	s := k.open[subject]
	s.Open = false
	k.closed = append(k.closed, s)
	delete(k.open, subject)
	delete(k.before, subject)
}

func (k *trafficKeeper) flush(ctx context.Context, now time.Time) {
	if k.repo == nil || !k.loaded {
		return
	}
	hours := make([]domain.TrafficHour, 0, len(k.pending))
	for h, n := range k.pending {
		hours = append(hours, domain.TrafficHour{HourUnix: h.hour, Kind: h.kind, Subject: h.subject,
			RxBytes: n.rx, TxBytes: n.tx})
	}
	spans := append([]*domain.PathSpan(nil), k.closed...)
	for _, s := range k.open {
		spans = append(spans, s)
	}
	var fresh []*domain.PathSpan
	for _, s := range spans {
		if s.ID == 0 {
			fresh = append(fresh, s)
		}
	}
	k.lastFlush = now
	if err := k.repo.Flush(ctx, hours, spans, k.counters); err != nil {
		// An ID from a write that was undone may go to another row.
		for _, s := range fresh {
			s.ID = 0
		}
		logger.GetLogger().WithError(err).Warn("[Network] could not store traffic, trying again later")
		return
	}
	k.pending, k.closed = map[hourKey]byteCount{}, nil
}

// Flush writes what is still in memory, for a shutdown.
func (k *trafficKeeper) Flush(ctx context.Context) {
	k.mu.Lock()
	defer k.mu.Unlock()
	k.flush(ctx, time.Now())
}

// spansSince joins what is stored with what isn't yet. The caller holds mu.
func (k *trafficKeeper) spansSince(ctx context.Context, since int64) ([]domain.PathSpan, error) {
	var rows []domain.PathSpan
	if k.repo != nil {
		var err error
		if rows, err = k.repo.SpansSince(ctx, since); err != nil {
			return nil, err
		}
	}
	live := append([]*domain.PathSpan(nil), k.closed...)
	for _, s := range k.open {
		live = append(live, s)
	}
	at := make(map[uint]int, len(rows))
	for i := range rows {
		at[rows[i].ID] = i
	}
	for _, s := range live {
		if i, ok := at[s.ID]; ok && s.ID != 0 {
			rows[i] = *s
		} else if s.ToUnix > since {
			rows = append(rows, *s)
		}
	}
	sort.SliceStable(rows, func(i, j int) bool { return rows[i].FromUnix < rows[j].FromUnix })
	return rows, nil
}

func (k *trafficKeeper) findDrop(ctx context.Context, now time.Time) {
	spans, err := k.spansSince(ctx, now.Add(-trafficKeep).Unix())
	if err != nil {
		return
	}
	k.drop = lastVPNDrop(spans)
}

// lastVPNDrop finds the last time a VPN went from in use to down, and what
// carried foreign sites after it. Spans come oldest first.
func lastVPNDrop(spans []domain.PathSpan) *VPNDrop {
	last := map[string]domain.PathSpan{}
	var dropped *domain.PathSpan
	for i, s := range spans {
		if !strings.HasPrefix(s.Subject, vpnSubject) {
			continue
		}
		p := last[s.Subject]
		if s.State == domain.SpanDown && p.State == domain.SpanInUse && p.ToUnix == s.FromUnix {
			dropped = &spans[i]
		}
		last[s.Subject] = s
	}
	if dropped == nil {
		return nil
	}
	out := &VPNDrop{From: time.Unix(dropped.FromUnix, 0)}
	for _, s := range spans {
		if s.Subject != domain.PathForeign || s.State != domain.SpanWorking ||
			(!s.Open && s.ToUnix <= dropped.FromUnix) {
			continue
		}
		back := max(s.FromUnix, dropped.FromUnix)
		var by *domain.PathSpan
		for i, v := range spans {
			if v.State != domain.SpanInUse || !strings.HasPrefix(v.Subject, vpnSubject) ||
				(!v.Open && v.ToUnix <= back) {
				continue
			}
			if by == nil || v.FromUnix < by.FromUnix {
				by = &spans[i]
			}
		}
		if by == nil {
			continue
		}
		back = max(back, by.FromUnix)
		to := time.Unix(back, 0)
		out.To = &to
		if by.Subject != dropped.Subject {
			out.TakenOverBy = by.Name
		}
		break
	}
	return out
}

// trafficNow is a copy of what the overview shows.
type trafficNow struct {
	at    time.Time
	rates map[trafficKey]byteCount
	today map[trafficKey]byteCount
	open  map[string]domain.PathSpan
	drop  *VPNDrop
}

func (k *trafficKeeper) now(at time.Time) trafficNow {
	k.mu.Lock()
	defer k.mu.Unlock()
	out := trafficNow{at: k.lastAt, rates: map[trafficKey]byteCount{},
		today: map[trafficKey]byteCount{}, open: map[string]domain.PathSpan{}, drop: k.drop}
	if at.Sub(k.lastAt) < rateFreshFor {
		for key, r := range k.rates {
			out.rates[key] = r
		}
	}
	if dayStart(at) == k.day {
		for key, n := range k.today {
			out.today[key] = n
		}
	}
	for subject, s := range k.open {
		out.open[subject] = *s
	}
	return out
}

// rateFreshFor: older than this the loop is held up, and the rates with it.
const rateFreshFor = 30 * time.Second

// HistoryHour is one local hour of traffic by path.
type HistoryHour struct {
	At         time.Time `json:"at"`
	DomesticRx int64     `json:"domestic_rx"`
	DomesticTx int64     `json:"domestic_tx"`
	ForeignRx  int64     `json:"foreign_rx"`
	ForeignTx  int64     `json:"foreign_tx"`
}

type HistorySpan struct {
	Path  string    `json:"path"`
	From  time.Time `json:"from"`
	To    time.Time `json:"to"`
	State string    `json:"state"`
}

type HistoryView struct {
	From  time.Time     `json:"from"`
	To    time.Time     `json:"to"`
	Hours []HistoryHour `json:"hours"`
	Spans []HistorySpan `json:"spans"`
}

// history is the last n hours, the one running now included. Hours nobody
// counted are there too, with nothing in them.
func (k *trafficKeeper) history(ctx context.Context, n int, now time.Time) (*HistoryView, error) {
	k.mu.Lock()
	defer k.mu.Unlock()
	starts := make([]int64, n)
	for i, at := n-1, now; i >= 0; i-- {
		starts[i] = hourStart(at)
		at = time.Unix(starts[i]-1, 0).In(now.Location())
	}
	from := starts[0]
	out := &HistoryView{From: time.Unix(from, 0), To: now.Truncate(time.Second),
		Hours: make([]HistoryHour, n), Spans: []HistorySpan{}}
	index := make(map[int64]*HistoryHour, n)
	for i, at := range starts {
		out.Hours[i].At = time.Unix(at, 0)
		index[at] = &out.Hours[i]
	}
	add := func(hour int64, path string, b byteCount) {
		h := index[hour]
		switch {
		case h == nil: // the timezone changed since; its hours start elsewhere
		case path == domain.PathDomestic:
			h.DomesticRx, h.DomesticTx = h.DomesticRx+b.rx, h.DomesticTx+b.tx
		case path == domain.PathForeign:
			h.ForeignRx, h.ForeignTx = h.ForeignRx+b.rx, h.ForeignTx+b.tx
		}
	}
	if k.repo != nil {
		rows, err := k.repo.HoursSince(ctx, from, domain.TrafficPath)
		if err != nil {
			return nil, err
		}
		for _, r := range rows {
			add(hourStart(time.Unix(r.HourUnix, 0).In(now.Location())), r.Subject, byteCount{r.RxBytes, r.TxBytes})
		}
	}
	for h, b := range k.pending {
		if h.kind == domain.TrafficPath {
			add(h.hour, h.subject, b)
		}
	}

	spans, err := k.spansSince(ctx, from)
	if err != nil {
		return nil, err
	}
	for _, s := range spans {
		if s.Subject != domain.PathDomestic && s.Subject != domain.PathForeign {
			continue
		}
		a, b := max(s.FromUnix, from), min(s.ToUnix, now.Unix())
		if b > a {
			out.Spans = append(out.Spans, HistorySpan{Path: s.Subject, State: s.State,
				From: time.Unix(a, 0), To: time.Unix(b, 0)})
		}
	}
	return out, nil
}
