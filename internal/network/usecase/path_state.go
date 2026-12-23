package usecase

import (
	"context"
	"fmt"
	"slices"
	"sort"
	"strconv"
	"time"

	"github.com/nasnet-community/nasnet-panel-linux/internal/network/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/network/system"
)

// What the overview says about a path, a line and a VPN.
const (
	pathWaiting = "waiting"
	pathNotSet  = "not_set"

	lineSlow = "slow"

	vpnConnecting = "connecting"
	vpnOff        = "off"
)

// A new VPN gets this long to answer before it counts as down.
const vpnConnectWait = 2 * time.Minute

// lineNow is one line as the health loop last saw it. state is empty until the
// first checks are in.
type lineNow struct {
	Uplink
	state     string
	via       string // where its traffic goes when not out of itself
	latencyMs int
	answered  time.Time // the last good check
}

func (l lineNow) up() bool { return l.state == domain.SpanWorking || l.state == lineSlow }

type tunnelNow struct {
	tunnel
	state     string // in_use, spare, connecting or down
	line      string
	latencyMs int
	answered  time.Time
}

func (t tunnelNow) up() bool { return t.state == domain.SpanInUse || t.state == domain.SpanSpare }

type pathNow struct {
	state     string
	line      string // the interface name
	vpns      []string
	latencyMs int
	since     time.Time // when it stopped, if it did
}

// pathsNow is the state of everything the overview and the history show.
type pathsNow struct {
	lines             []lineNow
	tunnels           []tunnelNow
	domestic, foreign pathNow
}

// readPaths puts together what the loop has measured. It never probes.
func (u *networkUsecase) readPaths(ctx context.Context, now time.Time) (*pathsNow, error) {
	uplinks, gone, err := u.homeLines(ctx)
	if err != nil {
		return nil, err
	}
	pool, err := u.vpnPoolRead(ctx)
	if err != nil {
		return nil, err
	}
	sort.SliceStable(uplinks, func(i, j int) bool {
		a, b := uplinks[i], uplinks[j]
		if a.Slot.IsDomestic() != b.Slot.IsDomestic() {
			return a.Slot.IsDomestic()
		}
		return a.UplinkIndex < b.UplinkIndex
	})
	out := &pathsNow{}
	for _, up := range uplinks {
		l := u.lineNow(up)
		if gone[up.IfName] {
			l.state, l.via = domain.SpanDown, ""
		}
		out.lines = append(out.lines, l)
	}
	vpnLines := vpnLinesOf(uplinks)
	carrying := map[string]bool{}
	for _, n := range u.currentPoolNexthops() {
		carrying[n.OifName] = true
	}
	for _, t := range pool.Tunnels {
		tn := u.tunnelNow(t, carrying[t.IfName], now)
		if tn.line == "" && len(vpnLines) > 0 {
			tn.line = vpnLines[0].IfName // not dealt yet, and the first one is where it goes
		}
		out.tunnels = append(out.tunnels, tn)
	}
	// The operator's order, so the first VPN named is the one they put first.
	sort.SliceStable(out.tunnels, func(i, j int) bool {
		return out.tunnels[i].Profile.Priority < out.tunnels[j].Profile.Priority
	})
	out.foreign = foreignPath(out.lines, out.tunnels, u.gettingNasNet(ctx))
	out.domestic = domesticPath(out.lines, out.tunnels, out.foreign)
	return out, nil
}

// homeLines is every line this home has. gone are the ones that aren't plugged
// in: nothing else takes over what they carried, so they count as down.
func (u *networkUsecase) homeLines(ctx context.Context) (lines []Uplink, gone map[string]bool, err error) {
	if u.IfRepo == nil {
		return nil, nil, nil
	}
	rows, err := u.IfRepo.GetByRole(ctx, domain.RoleWAN)
	if err != nil {
		return nil, nil, fmt.Errorf("list uplinks: %w", err)
	}
	rows, gone = slices.Clone(rows), map[string]bool{}
	for i := range rows {
		gone[rows[i].IfName] = !rows[i].Present
		rows[i].Present = true
	}
	return uplinksOf(rows), gone, nil
}

func (u *networkUsecase) lineNow(up Uplink) lineNow {
	l := lineNow{Uplink: up, via: u.viaOf(up.IfName)}
	u.healthMu.Lock()
	verdict := u.ladders[up.IfName].Verdict
	u.healthMu.Unlock()
	switch verdict {
	case "":
	case "up", "forced-up":
		l.state = domain.SpanWorking
	case "degraded":
		l.state = lineSlow
	default:
		l.state = domain.SpanDown
	}
	l.latencyMs, l.answered = u.lastAnswers(up.IfName)
	return l
}

func (u *networkUsecase) tunnelNow(t tunnel, carrying bool, now time.Time) tunnelNow {
	out := tunnelNow{tunnel: t}
	u.healthMu.Lock()
	u.ensureHealthMaps()
	out.line = u.lastTransport[t.IfName]
	_, probed := u.ladders[t.IfName]
	inet := u.inetStates[t.IfName]
	shook := u.tunnelWasUp[t.IfName]
	u.healthMu.Unlock()

	up, ever := shook, shook
	if probed && inet != nil {
		var down bool
		down, ever = inet.snapshot()
		up = ever && !down
	}
	switch {
	case up && carrying:
		out.state = domain.SpanInUse
	case up:
		out.state = domain.SpanSpare
	case !ever && u.traffic.isNew(vpnSubject+vpnOwner(t), now):
		out.state = vpnConnecting
	default:
		out.state = domain.SpanDown
	}
	out.latencyMs, out.answered = u.lastAnswers(t.IfName)
	return out
}

func vpnOwner(t tunnel) string { return strconv.FormatUint(uint64(t.Profile.ID), 10) }

// lastAnswers reads the ring without making one for a name nobody probes.
func (u *networkUsecase) lastAnswers(ifName string) (latencyMs int, at time.Time) {
	u.healthMu.Lock()
	r := u.rings[ifName]
	u.healthMu.Unlock()
	if r == nil {
		return 0, time.Time{}
	}
	samples := r.snapshot()
	for i := len(samples) - 1; i >= 0; i-- {
		if samples[i].OKRatio > 0 {
			return medianRTT(samples, 20), time.Unix(samples[i].Unix, 0)
		}
	}
	return 0, time.Time{}
}

// gettingNasNet is true while the free VPN was asked for and isn't there yet.
func (u *networkUsecase) gettingNasNet(ctx context.Context) bool {
	if u.NasNetRepo == nil {
		return false
	}
	st, err := u.NasNetRepo.Get(ctx)
	return err == nil && st.Wanted && st.Status != domain.NasNetReady
}

func foreignPath(lines []lineNow, tunnels []tunnelNow, getting bool) pathNow {
	if len(tunnels) == 0 {
		if getting {
			return pathNow{state: pathWaiting}
		}
		return pathNow{state: pathNotSet}
	}
	lineDown := map[string]bool{}
	for _, l := range lines {
		lineDown[l.IfName] = l.state == domain.SpanDown
	}
	first := tunnels[0]
	out := pathNow{state: domain.SpanWorking, line: first.line, vpns: []string{first.Profile.Name}}
	var carry []tunnelNow
	connecting, noLine := false, true
	for _, t := range tunnels {
		if t.state == domain.SpanInUse {
			carry = append(carry, t)
		}
		connecting = connecting || t.state == vpnConnecting
		noLine = noLine && lineDown[t.line]
		if t.answered.After(out.since) {
			out.since = t.answered
		}
	}
	for _, t := range tunnels {
		if len(carry) == 0 && t.up() {
			carry = append(carry, t) // up, and the routes follow on this tick
		}
	}
	switch {
	case len(carry) > 0:
		out.line, out.latencyMs, out.vpns, out.since = carry[0].line, carry[0].latencyMs, nil, time.Time{}
		for _, t := range carry {
			out.vpns = append(out.vpns, t.Profile.Name)
		}
	case noLine:
		out.state = domain.SpanDown
	case connecting:
		out.state = pathWaiting
	default:
		out.state = domain.SpanBlocked
	}
	return out
}

func domesticPath(lines []lineNow, tunnels []tunnelNow, foreign pathNow) pathNow {
	var own []lineNow
	for _, l := range lines {
		if l.Slot.IsDomestic() {
			own = append(own, l)
		}
	}
	if len(own) == 0 {
		// Only Starlink here: everything leaves through the VPN.
		return foreign
	}
	out := pathNow{state: domain.SpanWorking, line: own[0].IfName}
	waiting, throughVPN := false, false
	for _, l := range own {
		if l.up() {
			out.line, out.latencyMs = l.IfName, l.latencyMs
			return out
		}
		waiting = waiting || l.state == ""
		throughVPN = throughVPN || l.via == "pool"
		if l.answered.After(out.since) {
			out.since = l.answered
		}
	}
	switch {
	case throughVPN && foreign.state == domain.SpanWorking:
		return foreign
	case waiting:
		out.state = pathWaiting
	default:
		out.state = domain.SpanDown
	}
	return out
}

// recordTraffic is the health loop's last step: count what moved and note what
// changed.
func (u *networkUsecase) recordTraffic(ctx context.Context) {
	if u.traffic == nil {
		return
	}
	now := time.Now()
	paths, err := u.readPaths(ctx, now)
	if err != nil {
		return
	}
	links, _ := u.flowSource().LinkStats(ctx)
	u.traffic.tick(ctx, tickOf(paths, links, now))
}

func tickOf(p *pathsNow, links map[string]system.LinkStat, now time.Time) trafficTick {
	t := trafficTick{at: now, links: links, states: map[string]spanState{}}
	for _, l := range p.lines {
		t.lines = append(t.lines, lineTick{ifName: l.IfName, domestic: l.Slot.IsDomestic()})
		s := spanState{state: l.state, name: l.IfName}
		if l.up() {
			s.state = domain.SpanWorking // slow is still working, and it flaps
		} else {
			s.since = l.answered
		}
		t.states[lineSubject+l.IfName] = s
	}
	for _, v := range p.tunnels {
		t.tunnels = append(t.tunnels, tunnelTick{ifName: v.IfName, owner: vpnOwner(v.tunnel), rides: v.line})
		s := spanState{state: v.state, name: v.Profile.Name}
		switch v.state {
		case vpnConnecting:
			s.state = ""
		case domain.SpanDown:
			s.since = v.answered
		}
		t.states[vpnSubject+vpnOwner(v.tunnel)] = s
	}
	for subject, path := range map[string]pathNow{domain.PathDomestic: p.domestic, domain.PathForeign: p.foreign} {
		switch path.state {
		case pathNotSet:
		case pathWaiting:
			t.states[subject] = spanState{}
		default:
			t.states[subject] = spanState{state: path.state, since: path.since}
		}
	}
	return t
}

// FlushTraffic stores what the last minutes counted. Called on the way out.
func (u *networkUsecase) FlushTraffic(ctx context.Context) {
	if u.traffic != nil {
		u.traffic.Flush(ctx)
	}
}
