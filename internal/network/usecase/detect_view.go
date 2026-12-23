package usecase

import (
	"context"
	"math"
	"net/netip"
	"sort"
	"strings"
	"time"

	"github.com/nasnet-community/nasnet-panel-linux/internal/network/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/network/system"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/agent"
)

// DetectView is the search for the lines as the setup page polls it.
type DetectView struct {
	State       string           `json:"state"` // idle, running or done
	StartedAt   *time.Time       `json:"started_at"`
	SecondsLeft int              `json:"seconds_left"`
	DishFound   bool             `json:"dish_found"`
	Ports       []DetectPort     `json:"ports"`
	Suggestion  DetectSuggestion `json:"suggestion"`
}

// DetectPort is one port, its cable read at this moment.
type DetectPort struct {
	InterfaceID    uint       `json:"interface_id"`
	Key            string     `json:"key"`
	IfName         string     `json:"if_name"`
	Kind           string     `json:"kind"` // ethernet, wifi or usb
	Driver         string     `json:"driver"`
	SpeedMbit      int        `json:"speed_mbit"`
	Cable          bool       `json:"cable"`
	CableChangedAt *time.Time `json:"cable_changed_at"`
	State          string     `json:"state"` // no_cable, waiting, checking or done
	Address        string     `json:"address"`
	Gateway        string     `json:"gateway"`
	PublicIP       string     `json:"public_ip"`
	Dish           bool       `json:"dish"`
	Reaches        string     `json:"reaches"` // domestic, foreign, both, none or ""
	Guess          string     `json:"guess"`   // domestic, starlink, home or ""
	Reason         string     `json:"reason"`
	You            bool       `json:"you"` // this browser comes in here
	Role           string     `json:"role"`
}

const (
	detectIdle    = "idle"
	detectRunning = "running"
	detectDone    = "done"

	portNoCable  = "no_cable"
	portWaiting  = "waiting"
	portChecking = "checking"
	portDone     = "done"

	kindEthernet = "ethernet"
	kindWifi     = "wifi"
	kindUSB      = "usb"
)

// detectPort is one port that could be a line or a home port.
type detectPort struct {
	row    domain.NetworkInterface
	kind   string
	driver string
}

func (p detectPort) free() bool { return p.row.Role == domain.RoleUnassigned || p.row.Role == "" }

// wired leaves phones and modems out: they can be a line, never a home port.
func (p detectPort) wired() bool { return strings.HasPrefix(p.row.Source, "eth_") }

func portKind(source string) string {
	switch {
	case source == "eth_usb", strings.HasPrefix(source, "tether_"):
		return kindUSB
	case strings.HasPrefix(source, "eth_"):
		return kindEthernet
	case strings.HasPrefix(source, "wifi_"):
		return kindWifi
	}
	return ""
}

// portsLife is how long the list of cards is trusted; their cables are read
// every time.
const portsLife = 5 * time.Second

// detectPorts lists the cards in the order they sit on the machine.
func (u *networkUsecase) detectPorts(ctx context.Context, fresh bool) ([]detectPort, error) {
	d := &u.detect
	d.mu.Lock()
	if !fresh && d.ports != nil && time.Since(d.portsAt) < portsLife {
		out := d.ports
		d.mu.Unlock()
		return out, nil
	}
	d.mu.Unlock()

	rows, err := u.IfRepo.List(ctx)
	if err != nil {
		return nil, err
	}
	live := map[string]agent.NetInterface{}
	if u.Agent != nil {
		found, err := u.Agent.ListInterfaces(ctx)
		if err != nil {
			return nil, err
		}
		for _, in := range found {
			live[in.Key] = in
		}
	}
	out := make([]detectPort, 0, len(rows))
	for _, r := range rows {
		kind := portKind(r.Source)
		if kind == "" || !r.Present || r.IfName == domain.ManagedBridgeName {
			continue
		}
		p := detectPort{row: r, kind: kind}
		if in, ok := live[r.Key]; ok {
			p.driver, p.row.IfName = in.Driver, in.IfName
		} else if u.Agent != nil {
			continue // pulled out since the rows were written
		}
		out = append(out, p)
	}
	sort.SliceStable(out, func(i, j int) bool { return naturalLess(out[i].row.IfName, out[j].row.IfName) })

	d.mu.Lock()
	d.ports, d.portsAt = out, time.Now()
	d.mu.Unlock()
	return out, nil
}

// naturalLess puts enp2s0 before enp10s0.
func naturalLess(a, b string) bool {
	digits := func(s string) int {
		n := 0
		for n < len(s) && s[n] >= '0' && s[n] <= '9' {
			n++
		}
		return n
	}
	for a != "" && b != "" {
		na, nb := digits(a), digits(b)
		if na > 0 && nb > 0 {
			da, db := strings.TrimLeft(a[:na], "0"), strings.TrimLeft(b[:nb], "0")
			if len(da) != len(db) {
				return len(da) < len(db)
			}
			if da != db {
				return da < db
			}
			a, b = a[na:], b[nb:]
			continue
		}
		if a[0] != b[0] {
			return a[0] < b[0]
		}
		a, b = a[1:], b[1:]
	}
	return len(a) < len(b)
}

// peerPort finds the port a browser comes in on. Behind the home bridge that
// is the member its card was last heard on.
func (u *networkUsecase) peerPort(ctx context.Context, peer string) string {
	ip, err := netip.ParseAddr(peer)
	if err != nil || ip.IsLoopback() || u.Backend == nil {
		return ""
	}
	if ip.Zone() != "" {
		return ip.Zone() // a link-local peer names its port itself
	}
	ip = ip.Unmap()
	d := &u.detect
	d.mu.Lock()
	if d.peer == ip && time.Since(d.peerAt) < portsLife {
		defer d.mu.Unlock()
		return d.peerIf
	}
	d.mu.Unlock()

	r, err := u.Backend.RouteGet(ctx, ip.String(), 0)
	if err != nil {
		return ""
	}
	name := r.OifName
	if lan := u.lanConfig(ctx); lan != nil && lan.Enabled {
		bridge := lan.BridgeName
		if bridge == "" {
			bridge = system.LANBridgeName
		}
		if name == bridge {
			name = u.memberOf(ctx, bridge, ip.String())
		}
	}
	d.mu.Lock()
	d.peer, d.peerIf, d.peerAt = ip, name, time.Now()
	d.mu.Unlock()
	return name
}

func (u *networkUsecase) memberOf(ctx context.Context, bridge, ip string) string {
	neigh, err := u.deviceSource().Neighbours(ctx, bridge)
	if err != nil {
		return ""
	}
	mac := ""
	for _, n := range neigh {
		if n.IP == ip {
			mac = n.MAC
		}
	}
	fdb, err := u.deviceSource().FDB(ctx, bridge)
	if err != nil || mac == "" {
		return ""
	}
	for _, e := range fdb {
		if strings.EqualFold(e.MAC, mac) {
			return e.Port
		}
	}
	return ""
}

// DetectState is what the page polls. It only reads.
func (u *networkUsecase) DetectState(ctx context.Context, peer string) (*DetectView, error) {
	ports, err := u.detectPorts(ctx, false)
	if err != nil {
		return nil, err
	}
	you := u.peerPort(ctx, peer)

	d := &u.detect
	now := time.Now()
	d.mu.Lock()
	defer d.mu.Unlock()
	d.lastPoll = now

	v := &DetectView{State: d.stateLocked(), Ports: []DetectPort{}, Suggestion: DetectSuggestion{HomeIDs: []uint{}}}
	if !d.started.IsZero() {
		t := d.started.UTC()
		v.StartedAt = &t
	}
	if v.State == detectRunning {
		v.SecondsLeft = max(1, int(math.Ceil(d.until.Sub(now).Seconds())))
	}

	var weigh []linePort
	for _, p := range ports {
		joined := d.joined(p.row.ID)
		if p.kind == kindWifi && !joined && p.row.Role != domain.RoleWAN {
			continue // a radio is a port only while it is on a network
		}
		st, _ := u.lines().Link(ctx, p.row.IfName)
		cable := d.seen(p.row.IfName, st, now)
		dp := DetectPort{
			InterfaceID: p.row.ID, Key: p.row.Key, IfName: p.row.IfName, Kind: p.kind, Driver: p.driver,
			SpeedMbit: st.SpeedMbit, Cable: st.Carrier || joined, CableChangedAt: cable.changedAt(),
			You: you != "" && you == p.row.IfName, Role: string(p.row.Role),
		}
		var c portCheck
		if v.State != detectIdle {
			c = d.checks[p.row.ID]
		}
		f := c.facts
		if v.State == detectDone && f.Guess == "" && f.Reason == "" && p.wired() && p.free() {
			f.Guess = guessHome // nothing plugged in, so nothing to say against it
		}
		// Whoever is on that cable is home, unless the internet is there too
		if v.State == detectDone && dp.You && f.Guess == "" && p.free() {
			f.Guess = guessHome
		}
		switch {
		case !dp.Cable:
			dp.State = portNoCable
		case c.checking:
			dp.State = portChecking
		case c.checked:
			dp.State = portDone
		default:
			dp.State = portWaiting
		}
		if f.Addr.IsValid() {
			dp.Address = f.Addr.Addr().String()
		}
		if f.Gateway.IsValid() {
			dp.Gateway = f.Gateway.String()
		}
		if f.Public.IsValid() {
			dp.PublicIP = f.Public.String()
		}
		dp.Dish, dp.Reaches, dp.Guess, dp.Reason = f.Dish, f.Reaches, f.Guess, f.Reason
		v.DishFound = v.DishFound || f.Dish
		v.Ports = append(v.Ports, dp)
		weigh = append(weigh, linePort{ID: p.row.ID, Role: p.row.Role, Slot: p.row.Slot,
			Wired: p.wired(), Cable: dp.Cable, Facts: f})
	}
	if v.State == detectDone {
		v.Suggestion = suggestLines(weigh)
	}
	return v, nil
}
