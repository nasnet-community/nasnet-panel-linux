package usecase

import (
	"context"
	"math"
	"net/netip"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/nasnet-community/nasnet-panel-linux/internal/network/domain"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/geoip"
)

// OverviewView is everything the router's dashboard shows, in one answer.
type OverviewView struct {
	CheckedAt time.Time `json:"checked_at"`
	// State is working, vpn_down, line_down, partly or not_set_up.
	State       string         `json:"state"`
	Paths       []OverviewPath `json:"paths"`
	Lines       []OverviewLine `json:"lines"`
	VPNs        []OverviewVPN  `json:"vpns"`
	Today       OverviewToday  `json:"today"`
	VPNRetry    *VPNRetryView  `json:"vpn_retry"`
	LastVPNDrop *VPNDrop       `json:"last_vpn_drop"`
	Home        OverviewHome   `json:"home"`
}

type OverviewPath struct {
	ID        string     `json:"id"`
	State     string     `json:"state"`
	Line      string     `json:"line"`
	LineIf    string     `json:"line_if"`
	VPN       string     `json:"vpn"`
	LatencyMs *int       `json:"latency_ms"`
	Since     *time.Time `json:"since"`
}

type OverviewLine struct {
	IfName     string   `json:"if_name"`
	Slot       string   `json:"slot"`
	Label      string   `json:"label"`
	State      string   `json:"state"`
	Address    string   `json:"address"`
	GatewayMs  *float64 `json:"gateway_ms"`
	InternetMs *int     `json:"internet_ms"`
	LossPct    float64  `json:"loss_pct"`
	MsLow      *int     `json:"ms_low"`
	MsHigh     *int     `json:"ms_high"`
	RxBps      int64    `json:"rx_bps"`
	TxBps      int64    `json:"tx_bps"`
	TodayRx    int64    `json:"today_rx"`
	TodayTx    int64    `json:"today_tx"`
}

type OverviewVPN struct {
	ID            uint       `json:"id"`
	Name          string     `json:"name"`
	Source        string     `json:"source"`
	Server        string     `json:"server"`
	Place         string     `json:"place"`
	State         string     `json:"state"`
	Line          string     `json:"line"`
	Since         *time.Time `json:"since"`
	LastHandshake *time.Time `json:"last_handshake"`
	InternetMs    *int       `json:"internet_ms"`
	LossPct       float64    `json:"loss_pct"`
	MsLow         *int       `json:"ms_low"`
	MsHigh        *int       `json:"ms_high"`
	RxBps         int64      `json:"rx_bps"`
	TxBps         int64      `json:"tx_bps"`
	TodayRx       int64      `json:"today_rx"`
	TodayTx       int64      `json:"today_tx"`
	SharePct      int        `json:"share_pct"`
	// Role is empty while it is off, and when the VPNs share the traffic.
	Role domain.VPNRole `json:"role"`
	// Total counts until someone resets it, unlike the hours behind today.
	TotalRx    int64      `json:"total_rx"`
	TotalTx    int64      `json:"total_tx"`
	TotalSince *time.Time `json:"total_since"`
}

type OverviewBytes struct {
	Rx int64 `json:"rx"`
	Tx int64 `json:"tx"`
}

type OverviewToday struct {
	Rx       int64         `json:"rx"`
	Tx       int64         `json:"tx"`
	Domestic OverviewBytes `json:"domestic"`
	Foreign  OverviewBytes `json:"foreign"`
}

type OverviewHome struct {
	Wired    int              `json:"wired"`
	Wifi     int              `json:"wifi"`
	WiredBps int64            `json:"wired_bps"`
	WifiBps  int64            `json:"wifi_bps"`
	WifiName string           `json:"wifi_name"`
	WifiLive WifiLive         `json:"wifi_live"`
	Devices  []OverviewDevice `json:"devices"`
}

type OverviewDevice struct {
	MAC   string `json:"mac"`
	Name  string `json:"name"`
	IP    string `json:"ip"`
	By    string `json:"by"`
	Port  string `json:"port"`
	RxBps int64  `json:"rx_bps"`
	TxBps int64  `json:"tx_bps"`
}

// Overview assembles the dashboard from what the health loop knows. Only the
// gateways and the home devices are measured here, while someone looks.
func (u *networkUsecase) Overview(ctx context.Context) (*OverviewView, error) {
	now := time.Now()
	paths, err := u.readPaths(ctx, now)
	if err != nil {
		return nil, err
	}
	var rows []domain.NetworkInterface
	if u.IfRepo != nil {
		if rows, err = u.IfRepo.GetByRole(ctx, domain.RoleWAN); err != nil {
			return nil, err
		}
	}
	var profiles []domain.VPNProfile
	if u.VPNRepo != nil {
		if profiles, err = u.VPNRepo.List(ctx); err != nil {
			return nil, err
		}
	}
	traffic := trafficNow{}
	if u.traffic != nil {
		traffic = u.traffic.now(now)
	}

	var pings map[string]time.Duration
	var home OverviewHome
	var wg sync.WaitGroup
	wg.Go(func() { pings = u.gatewayPings(ctx, rows, paths.lines) })
	wg.Go(func() { home = u.homeNow(ctx) })
	wg.Wait()

	out := &OverviewView{CheckedAt: now.Truncate(time.Second), Home: home, LastVPNDrop: traffic.drop}
	if !traffic.at.IsZero() {
		out.CheckedAt = traffic.at.Truncate(time.Second)
	}
	labels := map[string]string{}
	out.Lines = u.overviewLines(ctx, rows, paths.lines, traffic, pings, labels)
	out.VPNs = u.overviewVPNs(ctx, profiles, paths.tunnels, traffic, labels)
	out.Paths = []OverviewPath{
		overviewPath(domain.PathDomestic, paths.domestic, traffic, labels),
		overviewPath(domain.PathForeign, paths.foreign, traffic, labels),
	}
	out.State = overviewState(out.Lines, paths)
	d := traffic.today[trafficKey{domain.TrafficPath, domain.PathDomestic}]
	f := traffic.today[trafficKey{domain.TrafficPath, domain.PathForeign}]
	out.Today = OverviewToday{Rx: d.rx + f.rx, Tx: d.tx + f.tx,
		Domestic: OverviewBytes{d.rx, d.tx}, Foreign: OverviewBytes{f.rx, f.tx}}
	if paths.foreign.state == domain.SpanBlocked || paths.foreign.state == pathWaiting {
		out.VPNRetry = u.vpnRetry(ctx, paths.tunnels)
	}
	return out, nil
}

func overviewState(lines []OverviewLine, p *pathsNow) string {
	if len(lines) == 0 {
		return "not_set_up"
	}
	if p.domestic.state == domain.SpanDown || p.foreign.state == domain.SpanDown {
		return "line_down"
	}
	if p.foreign.state == domain.SpanBlocked {
		return "vpn_down"
	}
	if p.domestic.state != domain.SpanWorking || p.foreign.state != domain.SpanWorking {
		return "partly"
	}
	for _, l := range lines {
		if l.State == domain.SpanDown {
			return "partly"
		}
	}
	return "working"
}

func overviewPath(id string, p pathNow, traffic trafficNow, labels map[string]string) OverviewPath {
	out := OverviewPath{ID: id, State: p.state, LineIf: p.line, Line: labels[p.line],
		VPN: strings.Join(p.vpns, ", "), LatencyMs: positive(p.latencyMs)}
	if s, ok := traffic.open[id]; ok && s.State == p.state {
		out.Since = unixTime(s.FromUnix)
	}
	return out
}

// overviewLines lists every assigned line, one that is unplugged too.
func (u *networkUsecase) overviewLines(ctx context.Context, rows []domain.NetworkInterface, lines []lineNow,
	traffic trafficNow, pings map[string]time.Duration, labels map[string]string) []OverviewLine {
	known := map[string]lineNow{}
	order := map[string]int{}
	for i, l := range lines {
		known[l.IfName], order[l.IfName] = l, i
	}
	address := map[string]string{}
	if u.Backend != nil {
		addrs, _ := u.Backend.Addrs(ctx)
		for _, a := range addrs {
			if p, err := netip.ParsePrefix(a.CIDR); err == nil && p.Addr().Is4() && address[a.IfName] == "" {
				address[a.IfName] = p.Addr().String()
			}
		}
	}
	out := []OverviewLine{}
	for _, r := range rows {
		if r.Slot == domain.SlotNone {
			continue
		}
		labels[r.IfName] = r.Label
		if r.Label == "" {
			labels[r.IfName] = r.IfName
		}
		l := OverviewLine{IfName: r.IfName, Slot: string(r.Slot), Label: labels[r.IfName],
			State: domain.SpanDown, Address: address[r.IfName]}
		if now, ok := known[r.IfName]; ok {
			l.State = now.state
			if now.state == "" {
				// The first checks after a start: what was true before it.
				l.State = domain.SpanDown
				if r.Healthy {
					l.State = domain.SpanWorking
				}
			}
			q := u.lastHour(r.IfName)
			l.LossPct, l.MsLow, l.MsHigh = q.lossPct, q.low, q.high
			if now.up() {
				l.InternetMs = positive(now.latencyMs)
			}
			if d, ok := pings[r.IfName]; ok {
				ms := math.Round(float64(d)/float64(time.Millisecond)*10) / 10
				l.GatewayMs = &ms
			}
		} else {
			order[r.IfName] = len(lines) + len(out)
		}
		key := trafficKey{domain.TrafficLine, r.IfName}
		l.RxBps, l.TxBps = traffic.rates[key].rx, traffic.rates[key].tx
		l.TodayRx, l.TodayTx = traffic.today[key].rx, traffic.today[key].tx
		out = append(out, l)
	}
	sort.SliceStable(out, func(i, j int) bool { return order[out[i].IfName] < order[out[j].IfName] })
	return out
}

func (u *networkUsecase) overviewVPNs(ctx context.Context, profiles []domain.VPNProfile, tunnels []tunnelNow,
	traffic trafficNow, labels map[string]string) []OverviewVPN {
	live := map[uint]tunnelNow{}
	for _, t := range tunnels {
		live[t.Profile.ID] = t
	}
	sort.SliceStable(profiles, func(i, j int) bool { return profiles[i].Priority < profiles[j].Priority })
	out := make([]OverviewVPN, 0, len(profiles))
	roles := u.vpnRolesOf(profiles)
	var total int64
	for i := range profiles {
		p := &profiles[i]
		v := OverviewVPN{ID: p.ID, Name: p.Name, Source: sourceOf(p), State: vpnOff}
		if p.Enabled {
			v.Role = roles[p.ID]
		}
		serverIP := ""
		if cfg, err := decodeWGConfig(p); err == nil {
			v.Server, serverIP = cfg.Peer.Endpoint, cfg.PinnedEndpointIP
		}
		if t, ok := live[p.ID]; ok {
			v.State, v.Line = t.state, labels[t.line]
			q := u.lastHour(t.IfName)
			v.LossPct, v.MsLow, v.MsHigh = q.lossPct, q.low, q.high
			if t.up() {
				v.InternetMs = positive(t.latencyMs)
			}
			if s, ok := traffic.open[vpnSubject+vpnOwner(t.tunnel)]; ok && s.State == t.state {
				v.Since = unixTime(s.FromUnix)
			}
			if st, err := u.wg().Status(ctx, t.IfName); err == nil {
				if !st.LastHandshake.IsZero() {
					v.LastHandshake = unixTime(st.LastHandshake.Unix())
				}
				// NasNet has several servers behind names nobody knows.
				if st.Endpoint != "" && v.Source == domain.VPNSourceNasNet {
					v.Server = st.Endpoint
				}
				if ap, err := netip.ParseAddrPort(st.Endpoint); err == nil {
					serverIP = ap.Addr().String()
				}
			}
		}
		if serverIP == "" {
			serverIP = hostOfEndpoint(v.Server)
		}
		v.Place = placeOf(serverIP)
		key := trafficKey{domain.TrafficVPN, vpnOwner(tunnel{Profile: p})}
		v.RxBps, v.TxBps = traffic.rates[key].rx, traffic.rates[key].tx
		v.TodayRx, v.TodayTx = traffic.today[key].rx, traffic.today[key].tx
		total += v.TodayRx + v.TodayTx
		if all, ok := traffic.total[key.subject]; ok {
			v.TotalRx, v.TotalTx, v.TotalSince = all.rx, all.tx, unixTime(all.since)
		}
		out = append(out, v)
	}
	for i := range out {
		if total > 0 {
			out[i].SharePct = int(math.Round(float64(out[i].TodayRx+out[i].TodayTx) * 100 / float64(total)))
		}
	}
	return out
}

// placeOf is the city a server is in, from the file the panel ships. Empty when
// it doesn't know.
func placeOf(ip string) string {
	if _, err := netip.ParseAddr(ip); err != nil {
		return ""
	}
	loc, err := geoip.LookupCity(ip)
	if err != nil {
		return ""
	}
	return loc.City
}

type hourQuality struct {
	lossPct   float64
	low, high *int
}

// lastHour sums up the ring: loss, and the latency nine checks in ten were
// within.
func (u *networkUsecase) lastHour(ifName string) hourQuality {
	u.healthMu.Lock()
	r := u.rings[ifName]
	u.healthMu.Unlock()
	if r == nil {
		return hourQuality{}
	}
	samples := r.snapshot()
	if len(samples) == 0 {
		return hourQuality{}
	}
	var lost float64
	var ms []int
	for _, s := range samples {
		lost += 1 - s.OKRatio
		if s.RTTms > 0 {
			ms = append(ms, s.RTTms)
		}
	}
	q := hourQuality{lossPct: math.Round(lost/float64(len(samples))*1000) / 10}
	if len(ms) > 0 {
		sort.Ints(ms)
		low, high := ms[len(ms)*5/100], ms[(len(ms)-1)*95/100]
		q.low, q.high = &low, &high
	}
	return q
}

func (u *networkUsecase) homeNow(ctx context.Context) OverviewHome {
	out := OverviewHome{Devices: []OverviewDevice{}}
	out.WifiName, out.WifiLive = u.homeWifi(ctx)
	list, err := u.ListDevices(ctx)
	if err != nil {
		return out
	}
	for _, d := range list.Devices {
		if !d.Online {
			continue
		}
		v := OverviewDevice{MAC: d.MAC, Name: displayName(d), By: d.By, Port: d.Port, RxBps: d.RxBps, TxBps: d.TxBps}
		if len(d.IPs) > 0 {
			v.IP = d.IPs[0]
		}
		if d.By == byWifi {
			out.Wifi++
			out.WifiBps += d.RxBps + d.TxBps
		} else {
			out.Wired++
			out.WiredBps += d.RxBps + d.TxBps
		}
		out.Devices = append(out.Devices, v)
	}
	// ListDevices sorts by name, which stays the order of the quiet ones.
	sort.SliceStable(out.Devices, func(i, j int) bool {
		a, b := out.Devices[i], out.Devices[j]
		return a.RxBps+a.TxBps > b.RxBps+b.TxBps
	})
	return out
}

const (
	historyDefaultHours = 24
	historyMaxHours     = 35 * 24
)

// History is traffic by the hour and when each path worked.
func (u *networkUsecase) History(ctx context.Context, hours int) (*HistoryView, error) {
	if hours <= 0 {
		hours = historyDefaultHours
	}
	if u.traffic == nil {
		return newTrafficKeeper(nil).history(ctx, min(hours, historyMaxHours), time.Now())
	}
	return u.traffic.history(ctx, min(hours, historyMaxHours), time.Now())
}

func positive(n int) *int {
	if n <= 0 {
		return nil
	}
	return &n
}

func unixTime(n int64) *time.Time {
	t := time.Unix(n, 0)
	return &t
}
