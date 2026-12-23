package usecase

import (
	"cmp"
	"context"
	"math"
	"slices"
	"strconv"
	"strings"
	"time"

	nodeDomain "github.com/nasnet-community/nasnet-panel-linux/internal/node/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/serveroverview/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/serveroverview/repository"
)

const (
	endsSoon    = 3 * 24 * time.Hour
	stillNews   = 7 * 24 * time.Hour // someone who ended before that isn't coming back
	monthDays   = 30
	topPeople   = 6
	peakHours   = 3
	loadWindow  = time.Minute
	peakHistory = 7 * 24 * time.Hour
	busyPct     = 85
	problemPct  = 95
)

type Overview struct {
	People  People   `json:"people"`
	Health  Health   `json:"health"`
	Month   Month    `json:"month"`
	Now     []Online `json:"now"`
	Servers []Server `json:"servers"`
	Peak    Peak     `json:"peak"`
	Top     []Top    `json:"top"`
	Today   Bytes    `json:"today"`
}

type People struct {
	Connected int         `json:"connected"`
	Total     int64       `json:"total"`
	Devices   int         `json:"devices"`
	Attention []Attention `json:"attention"`
}

type Attention struct {
	SubscriptionID uint       `json:"subscription_id"`
	UUID           string     `json:"uuid"`
	Name           string     `json:"name"`
	Kind           string     `json:"kind"`
	EndsAt         *time.Time `json:"ends_at"`
	LeftBytes      *int64     `json:"left_bytes"`
	LimitBytes     *int64     `json:"limit_bytes"`
}

type Health struct {
	State         string  `json:"state"`
	CPUPct        float64 `json:"cpu_pct"`
	MemoryPct     float64 `json:"memory_pct"`
	DiskPct       float64 `json:"disk_pct"`
	UptimeSeconds int64   `json:"uptime_seconds"`
}

type Month struct {
	Total  int64 `json:"total"`
	PerDay int64 `json:"per_day"`
	Days   []Day `json:"days"`
}

type Day struct {
	Date string `json:"date"`
	Rx   int64  `json:"rx"`
	Tx   int64  `json:"tx"`
}

type Online struct {
	SubscriptionID uint   `json:"subscription_id"`
	Name           string `json:"name"`
	Devices        int    `json:"devices"`
}

type Server struct {
	NodeID    uint    `json:"node_id"`
	Name      string  `json:"name"`
	Address   string  `json:"address"`
	State     string  `json:"state"`
	CPUPct    float64 `json:"cpu_pct"`
	MemoryPct float64 `json:"memory_pct"`
	DiskPct   float64 `json:"disk_pct"`
	People    int     `json:"people"`
	Devices   int     `json:"devices"`
	RxBps     int64   `json:"rx_bps"`
	TxBps     int64   `json:"tx_bps"`
	Month     int64   `json:"month"`
}

type Peak struct {
	FromHour int         `json:"from_hour"`
	ToHour   int         `json:"to_hour"`
	Average  float64     `json:"average"`
	Hours    [24]float64 `json:"hours"`
}

type Top struct {
	Name  string `json:"name"`
	Bytes int64  `json:"bytes"`
}

type Bytes struct {
	Rx int64 `json:"rx"`
	Tx int64 `json:"tx"`
}

type monthNumbers struct {
	month    Month
	byServer map[uint]int64
	top      []Top
}

func (u *overviewUsecase) Changed() { u.now.forget() }

func (u *overviewUsecase) Overview(ctx context.Context) (*Overview, error) {
	now := u.Now()
	return u.now.get(now, freshNow, func() (*Overview, error) { return u.build(ctx, now) })
}

func (u *overviewUsecase) build(ctx context.Context, now time.Time) (*Overview, error) {
	online := u.Online()
	people, connected, err := u.people(ctx, now, online)
	if err != nil {
		return nil, err
	}
	month, err := u.month.get(now, freshMonth, func() (*monthNumbers, error) { return u.loadMonth(ctx, now) })
	if err != nil {
		return nil, err
	}
	peak, err := u.peak.get(now, freshPeak, func() (Peak, error) {
		quarters, err := u.Repo.Connected(ctx, now.Add(-peakHistory))
		return busiest(quarters, now.Location()), err
	})
	if err != nil {
		return nil, err
	}
	today, err := u.today.get(now, freshMonth, func() (Bytes, error) { return u.sinceMidnight(ctx, now) })
	if err != nil {
		return nil, err
	}
	servers, health, err := u.servers(ctx, now, online, month.byServer)
	if err != nil {
		return nil, err
	}
	return &Overview{
		People: people, Health: health, Month: month.month, Now: connected,
		Servers: servers, Peak: peak, Top: month.top, Today: today,
	}, nil
}

func (u *overviewUsecase) people(ctx context.Context, now time.Time, online map[string]map[string]int64) (People, []Online, error) {
	out, connected := People{Attention: []Attention{}}, []Online{}
	total, err := u.Repo.CountWithAccess(ctx, now)
	if err != nil {
		return out, nil, err
	}
	out.Total = total

	rows, err := u.Repo.NeedAttention(ctx, now.Add(-stillNews), now.Add(endsSoon))
	if err != nil {
		return out, nil, err
	}
	for _, p := range rows {
		out.Attention = append(out.Attention, attention(p, now))
	}
	slices.SortStableFunc(out.Attention, byUrgency)

	emails := make([]string, 0, len(online))
	for email := range online {
		emails = append(emails, email)
	}
	names, err := u.Repo.ByEmail(ctx, emails)
	if err != nil {
		return out, nil, err
	}
	for _, p := range names {
		n := len(online[p.ConfigEmail])
		connected = append(connected, Online{SubscriptionID: p.ID, Name: nameOf(p), Devices: n})
		out.Devices += n
	}
	out.Connected = len(connected)
	slices.SortFunc(connected, func(a, b Online) int {
		return cmp.Or(cmp.Compare(b.Devices, a.Devices), strings.Compare(a.Name, b.Name), cmp.Compare(a.SubscriptionID, b.SubscriptionID))
	})
	return out, connected, nil
}

func attention(p repository.Person, now time.Time) Attention {
	a := Attention{SubscriptionID: p.ID, UUID: p.ConfigID, Name: nameOf(p), Kind: domain.KindData}
	ended := p.Status == "expired"
	if p.EndUnix != nil {
		at := time.Unix(*p.EndUnix, 0)
		a.EndsAt = &at
		ended = ended || !at.After(now)
	}
	usedUp := p.Status == "traffic_exhausted"
	if p.DataLimit > 0 {
		limit, left := p.DataLimit, max(0, p.DataLimit-p.DataUsed)
		a.LimitBytes, a.LeftBytes = &limit, &left
		usedUp = usedUp || left == 0
	}
	switch {
	case ended:
		a.Kind = domain.KindEnded
	case usedUp:
		a.Kind = domain.KindUsedUp
	case a.EndsAt != nil && a.EndsAt.Sub(now) <= endsSoon:
		a.Kind = domain.KindEnding
	}
	return a
}

// byUrgency puts those already cut off first, then who has the least left.
func byUrgency(a, b Attention) int {
	order := []string{domain.KindEnded, domain.KindUsedUp, domain.KindEnding, domain.KindData}
	if c := cmp.Compare(slices.Index(order, a.Kind), slices.Index(order, b.Kind)); c != 0 {
		return c
	}
	if a.Kind == domain.KindData {
		return cmp.Compare(share(a), share(b))
	}
	if a.EndsAt != nil && b.EndsAt != nil {
		if a.Kind == domain.KindEnded {
			return b.EndsAt.Compare(*a.EndsAt)
		}
		return a.EndsAt.Compare(*b.EndsAt)
	}
	return 0
}

func share(a Attention) float64 { return float64(*a.LeftBytes) / float64(*a.LimitBytes) }

// nameOf follows Subscription.DisplayLabel. The number is for those with no name at all.
func nameOf(p repository.Person) string {
	if p.Label != "" {
		return p.Label
	}
	if p.Username != "" {
		return "@" + p.Username
	}
	if name := strings.TrimSpace(p.FirstName + " " + p.LastName); name != "" {
		return name
	}
	return "#" + strconv.FormatUint(uint64(p.ID), 10)
}

func (u *overviewUsecase) servers(ctx context.Context, now time.Time, online map[string]map[string]int64, month map[uint]int64) ([]Server, Health, error) {
	out := []Server{}
	rows, err := u.Repo.Servers(ctx)
	if err != nil {
		return nil, Health{}, err
	}
	loads, err := u.Repo.Loads(ctx, now.Add(-loadWindow))
	if err != nil {
		return nil, Health{}, err
	}
	byID := map[uint]repository.Load{}
	for _, l := range loads {
		byID[l.NodeID] = l
	}
	var own *repository.Load
	for _, r := range rows {
		l, seen := byID[r.ID]
		if r.ConnectMode == nodeDomain.ConnectModeLocal && seen {
			own = &l
		}
		s := Server{
			NodeID: r.ID, Name: r.Name, Address: r.IP, State: serverState(r),
			CPUPct: tenth(l.CPU), MemoryPct: tenth(l.Memory), DiskPct: tenth(l.Disk),
			RxBps: int64(l.Down * 8), TxBps: int64(l.Up * 8), Month: month[r.ID],
		}
		if u.Address != nil && r.ConnectMode == nodeDomain.ConnectModeLocal {
			if at := u.Address(ctx, r.ID); at != "" {
				s.Address = at
			}
		}
		// Someone on two servers at once counts on both, with all their devices.
		for email, ips := range online {
			if u.OnServer(email, r.ID) {
				s.People++
				s.Devices += len(ips)
			}
		}
		out = append(out, s)
	}
	return out, u.health(ctx, own), nil
}

func serverState(r repository.Server) string {
	switch {
	case !r.IsActive:
		return domain.ServerOff
	case r.MaintenanceMode:
		return domain.ServerMaintenance
	case !r.IsOnline:
		return domain.ServerDown
	}
	return domain.ServerWorking
}

// health is the machine the panel runs on. The built-in server already measures
// it every few seconds, and a minute of that hides a short spike.
func (u *overviewUsecase) health(ctx context.Context, own *repository.Load) Health {
	var cpu, memory, disk float64
	if own != nil {
		cpu, memory, disk = own.CPU, own.Memory, own.Disk
	} else if u.Machine != nil {
		cpu, memory, disk = u.Machine(ctx)
	}
	h := Health{State: domain.HealthGood, CPUPct: tenth(cpu), MemoryPct: tenth(memory), DiskPct: tenth(disk)}
	if u.Booted != nil {
		if at := u.Booted(); !at.IsZero() {
			h.UptimeSeconds = int64(u.Now().Sub(at).Seconds())
		}
	}
	switch {
	case disk >= problemPct || memory >= problemPct:
		h.State = domain.HealthProblem // a full disk stops the database, a full memory gets things killed
	case cpu >= busyPct || memory >= busyPct || disk >= busyPct:
		h.State = domain.HealthBusy
	}
	return h
}

func (u *overviewUsecase) loadMonth(ctx context.Context, now time.Time) (*monthNumbers, error) {
	today := now.UTC().Truncate(24 * time.Hour)
	first := today.AddDate(0, 0, 1-monthDays)
	rows, err := u.Repo.Daily(ctx, first)
	if err != nil {
		return nil, err
	}
	out := &monthNumbers{byServer: map[uint]int64{}, top: []Top{}}
	out.month.Days = make([]Day, monthDays)
	for i := range out.month.Days {
		out.month.Days[i].Date = first.AddDate(0, 0, i).Format(time.DateOnly)
	}
	began := -1
	for _, r := range rows {
		i := int(r.Date.UTC().Sub(first) / (24 * time.Hour))
		if i < 0 || i >= monthDays {
			continue
		}
		if began < 0 || i < began {
			began = i
		}
		out.month.Days[i].Rx += r.Rx
		out.month.Days[i].Tx += r.Tx
		out.month.Total += r.Rx + r.Tx
		out.byServer[r.NodeID] += r.Rx + r.Tx
	}
	// A panel that is a week old has no thirty days to divide by.
	if began >= 0 {
		out.month.PerDay = out.month.Total / int64(monthDays-began)
	}
	top, err := u.Repo.TopUsers(ctx, first, topPeople)
	if err != nil {
		return nil, err
	}
	for _, t := range top {
		out.top = append(out.top, Top{Name: nameOf(t.Person), Bytes: t.Bytes})
	}
	return out, nil
}

// busiest averages the week by the hour of the day and finds the three hours in a
// row with the most people. Hours the panel was off don't count as empty.
func busiest(quarters []repository.Quarter, zone *time.Location) Peak {
	var p Peak
	var sum, n [24]float64
	for _, q := range quarters {
		h := time.Unix(q.Bucket*900, 0).In(zone).Hour()
		sum[h] += q.Average * float64(q.Samples)
		n[h] += float64(q.Samples)
	}
	for h := range p.Hours {
		if n[h] > 0 {
			p.Hours[h] = tenth(sum[h] / n[h])
		}
	}
	best := 0.0
	for h := range p.Hours {
		total := 0.0
		for i := range peakHours {
			total += p.Hours[(h+i)%24]
		}
		if total > best {
			best = total
			p.FromHour, p.ToHour, p.Average = h, (h+peakHours)%24, tenth(total/peakHours)
		}
	}
	return p
}

func tenth(v float64) float64 { return math.Round(v*10) / 10 }
