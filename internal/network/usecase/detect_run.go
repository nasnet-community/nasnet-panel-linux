package usecase

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/netip"
	"os"
	"path/filepath"
	"sync"
	"time"

	"github.com/nasnet-community/nasnet-panel-linux/internal/network/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/network/system"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/logger"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/starlink"
)

// ErrDetectBusy means the network is being changed right now.
var ErrDetectBusy = errors.New("the network is being changed right now; try again when that is done")

const (
	// A result this young is given again instead of asking every line anew.
	detectFresh = 60 * time.Second
	// With nobody looking, the ports go back to how they were.
	detectIdleAfter = 10 * time.Minute
	// What a full look takes on a normal line, for the countdown.
	detectGuess = 12 * time.Second
	// One port may never hold up the rest for longer than this.
	detectPortMax  = 40 * time.Second
	detectParallel = 8
	mainTable      = 254
)

// Shortened in tests.
var (
	detectTick    = 500 * time.Millisecond
	cableWait     = 6 * time.Second
	addressWait   = 6 * time.Second
	detectGateMax = 6 * time.Second
	settleStep    = 200 * time.Millisecond
)

var dishAddr = netip.MustParseAddrPort(starlink.DefaultDishAddress).Addr()

// detector holds the search for the lines. Its zero value is ready.
type detector struct {
	// startMu lets one start, join or stop run at a time.
	startMu sync.Mutex

	mu       sync.Mutex
	session  *detectSession
	started  time.Time
	until    time.Time
	finished time.Time
	running  int
	lastPoll time.Time
	checks   map[uint]portCheck
	cables   map[string]*cableSeen

	ports   []detectPort
	portsAt time.Time
	peer    netip.Addr
	peerIf  string
	peerAt  time.Time
}

type portCheck struct {
	checking bool
	checked  bool
	facts    lineFacts
	// changes is the cable's count when it was asked. A different one now means
	// it may be another cable.
	changes int
}

// detectSession lives from the first look until an apply starts, the panel
// stops or nobody watches any more.
type detectSession struct {
	ctx    context.Context
	cancel context.CancelFunc
	work   sync.WaitGroup
	left   leftovers
	join   *wifiJoin
	// slots keeps each port on its own table for the whole session.
	slots map[uint]int
}

// leftovers is what has to be put back. It is on disk before it is done, so a
// crash can't leave a port changed for good.
type leftovers struct {
	Ports map[string]leftPort `json:"ports,omitempty"`
	Wifi  *leftWifi           `json:"wifi,omitempty"`
}

type leftPort struct {
	Raised  bool              `json:"raised"`
	Sysctls map[string]string `json:"sysctls,omitempty"`
}

func (l leftovers) empty() bool { return len(l.Ports) == 0 && l.Wifi == nil }

func (d *detector) stateLocked() string {
	switch {
	case d.running > 0:
		return detectRunning
	case !d.finished.IsZero():
		return detectDone
	}
	return detectIdle
}

// errSearchOver means the session ended while something was still under way.
var errSearchOver = errors.New("the search for lines was stopped")

func (d *detector) joined(id uint) bool {
	return d.session != nil && d.session.join != nil && d.session.join.id == id && d.session.join.on
}

// cableSeen remembers when a port's cable last moved.
type cableSeen struct {
	carrier bool
	changes int
	at      time.Time
	// quiet is set while we raise the port ourselves: that isn't a cable moving.
	quiet time.Time
}

func (c *cableSeen) changedAt() *time.Time {
	if c == nil || c.at.IsZero() {
		return nil
	}
	t := c.at.UTC()
	return &t
}

// seen compares a port with the last look. The kernel counts changes, so a
// quick out-and-in between two looks still shows.
func (d *detector) seen(ifName string, st system.LinkState, now time.Time) *cableSeen {
	if d.cables == nil {
		d.cables = map[string]*cableSeen{}
	}
	c, ok := d.cables[ifName]
	if !ok {
		c = &cableSeen{carrier: st.Carrier, changes: st.Changes}
		d.cables[ifName] = c
		return c
	}
	if (st.Carrier != c.carrier || st.Changes != c.changes) && now.After(c.quiet) {
		c.at = now
	}
	c.carrier, c.changes = st.Carrier, st.Changes
	return c
}

func (u *networkUsecase) lines() system.LineKernel {
	if u.Lines != nil {
		return u.Lines
	}
	return system.NewLineKernel()
}

func (u *networkUsecase) lineAsker() lineAsker {
	if u.asker != nil {
		return u.asker
	}
	return liveAsker{}
}

// foundPublicAddrs is what the last look learned, for picking the country.
func (u *networkUsecase) foundPublicAddrs() []netip.Addr {
	u.detect.mu.Lock()
	defer u.detect.mu.Unlock()
	var out []netip.Addr
	for _, c := range u.detect.checks {
		if c.facts.Public.IsValid() {
			out = append(out, c.facts.Public)
		}
	}
	return out
}

// detectGate holds the network lock, so a look can't begin inside an apply.
func (u *networkUsecase) detectGate(ctx context.Context) (func(), error) {
	deadline := time.Now().Add(detectGateMax)
	for {
		unlock, err := system.TryNetworkLock(u.Paths)
		if err == nil {
			if m, merr := system.ReadMarker(u.Paths); merr != nil || m != nil {
				unlock()
				return nil, ErrDetectBusy
			}
			return unlock, nil
		}
		// The health check takes the same lock for a moment every few seconds
		if time.Now().After(deadline) {
			return nil, ErrDetectBusy
		}
		select {
		case <-ctx.Done():
			return nil, ctx.Err()
		case <-time.After(settleStep):
		}
	}
}

// StartDetect looks at every port, unless a look is running or just ended.
func (u *networkUsecase) StartDetect(ctx context.Context, force bool, peer string) (*DetectView, error) {
	d := &u.detect
	d.startMu.Lock()
	defer d.startMu.Unlock()

	d.mu.Lock()
	keep := d.running > 0 || (!force && !d.finished.IsZero() && time.Since(d.finished) < detectFresh)
	d.mu.Unlock()
	if !keep {
		unlock, err := u.detectGate(ctx)
		if err != nil {
			return nil, err
		}
		defer unlock()
		if err := u.refreshInterfaces(ctx); err != nil {
			return nil, fmt.Errorf("list the ports: %w", err)
		}
		ports, err := u.detectPorts(ctx, true)
		if err != nil {
			return nil, err
		}
		s, err := u.openSession(ctx)
		if err != nil {
			return nil, err
		}
		you := u.peerPort(ctx, peer)

		var look []detectPort
		d.mu.Lock()
		if d.session != s {
			d.mu.Unlock()
			return nil, ErrDetectBusy
		}
		now := time.Now()
		d.started, d.until, d.finished, d.lastPoll = now, now.Add(detectGuess), time.Time{}, now
		d.checks = map[uint]portCheck{}
		for _, p := range ports {
			if p.kind == kindWifi && !d.joined(p.row.ID) && p.row.Role != domain.RoleWAN {
				continue
			}
			look = append(look, p)
		}
		d.running++
		s.work.Add(1)
		d.mu.Unlock()
		go u.runDetect(s, look, you)
	}
	return u.DetectState(ctx, peer)
}

// openSession reuses the running one, or clears what a crash left and starts
// the cable watch.
func (u *networkUsecase) openSession(ctx context.Context) (*detectSession, error) {
	d := &u.detect
	d.mu.Lock()
	s := d.session
	d.mu.Unlock()
	if s != nil {
		return s, nil
	}
	old, err := u.cleanLeft(ctx)
	if err != nil {
		logger.GetLogger().WithError(err).Warn("[Lines] could not clear up after the last search")
	}
	sctx, cancel := context.WithCancel(context.Background())
	// A network that couldn't be left is left with this session instead
	s = &detectSession{ctx: sctx, cancel: cancel, slots: map[uint]int{},
		left: leftovers{Ports: map[string]leftPort{}, Wifi: old.Wifi}}
	d.mu.Lock()
	d.session, d.lastPoll = s, time.Now()
	d.mu.Unlock()
	go u.watchDetect(s)
	return s, nil
}

func (u *networkUsecase) runDetect(s *detectSession, ports []detectPort, you string) {
	defer s.work.Done()
	for _, p := range ports {
		if p.free() && p.row.IfName != you && p.kind != kindWifi {
			if err := u.wakePort(s, p.row.IfName); err != nil && s.ctx.Err() == nil {
				logger.GetLogger().WithError(err).Warnf("[Lines] could not bring up %s", p.row.IfName)
			}
		}
	}
	gate := make(chan struct{}, detectParallel)
	var wg sync.WaitGroup
	for _, p := range ports {
		wg.Go(func() {
			select {
			case gate <- struct{}{}:
				defer func() { <-gate }()
			case <-s.ctx.Done():
				return
			}
			u.checkPort(s, p, p.row.IfName == you)
		})
	}
	wg.Wait()
	u.detect.endRun(s)
}

func (d *detector) endRun(s *detectSession) {
	d.mu.Lock()
	defer d.mu.Unlock()
	if d.session != s {
		return
	}
	d.running--
	if d.running == 0 {
		d.finished = time.Now()
	}
}

// wakePort brings an idle port up.
func (u *networkUsecase) wakePort(s *detectSession, ifName string) error {
	k := u.lines()
	st, err := k.Link(s.ctx, ifName)
	if err != nil {
		return err
	}
	if st.Enslaved || u.liveAddr(s.ctx, ifName).IsValid() {
		return nil // in use by something we didn't set up
	}
	u.detect.mu.Lock()
	_, done := s.left.Ports[ifName]
	u.detect.mu.Unlock()
	if done && st.Up {
		return nil
	}
	if !done {
		if err := u.hushPort(s, ifName, !st.Up, !st.Up); err != nil {
			return err
		}
	}
	if st.Up {
		return nil
	}
	d := &u.detect
	d.mu.Lock()
	d.seen(ifName, st, time.Now()).quiet = time.Now().Add(cableWait)
	d.mu.Unlock()
	return k.SetUp(s.ctx, ifName, true)
}

// hushPort keeps a port quiet while it is up without a role: no answers for the
// other ports' addresses, and no IPv6 address or route of its own.
func (u *networkUsecase) hushPort(s *detectSession, ifName string, raised, noV6 bool) error {
	want := map[string]string{
		"net.ipv4.conf." + ifName + ".arp_ignore":   "1",
		"net.ipv4.conf." + ifName + ".arp_announce": "2",
		"net.ipv4.conf." + ifName + ".rp_filter":    "2",
	}
	if noV6 {
		want["net.ipv6.conf."+ifName+".disable_ipv6"] = "1"
	}
	left := leftPort{Raised: raised, Sysctls: map[string]string{}}
	for key := range want {
		if old, err := u.Backend.SysctlGet(s.ctx, key); err == nil {
			left.Sysctls[key] = old
		}
	}
	if err := u.keepLeft(s, func(l *leftovers) { l.Ports[ifName] = left }); err != nil {
		return err
	}
	for key, val := range want {
		if left.Sysctls[key] != val {
			// IPv6 may not be there at all, and that's fine too
			_ = u.Backend.SysctlSet(s.ctx, key, val)
		}
	}
	return nil
}

func (u *networkUsecase) restorePort(ctx context.Context, ifName string, p leftPort) error {
	k := u.lines()
	if _, err := k.Link(ctx, ifName); err != nil {
		return nil // pulled out
	}
	// Down first: an IPv6 address would appear the moment it is allowed again
	var err error
	if p.Raised {
		err = k.SetUp(ctx, ifName, false)
	}
	for key, val := range p.Sysctls {
		_ = u.Backend.SysctlSet(ctx, key, val)
	}
	return err
}

func (u *networkUsecase) leftPath() string { return filepath.Join(u.Paths.StateDir, "net-detect.json") }

// keepLeft writes the change down before it is made.
func (u *networkUsecase) keepLeft(s *detectSession, change func(*leftovers)) error {
	u.detect.mu.Lock()
	defer u.detect.mu.Unlock()
	// A late note would undo the ports again after an apply gave them a role
	if u.detect.session != s {
		return errSearchOver
	}
	change(&s.left)
	if s.left.empty() {
		return removeIfThere(u.leftPath())
	}
	b, err := json.Marshal(s.left)
	if err != nil {
		return err
	}
	if err := os.MkdirAll(u.Paths.StateDir, 0o750); err != nil {
		return err
	}
	tmp := u.leftPath() + ".tmp"
	if err := os.WriteFile(tmp, b, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, u.leftPath())
}

func removeIfThere(path string) error {
	if err := os.Remove(path); err != nil && !os.IsNotExist(err) {
		return err
	}
	return nil
}

func (u *networkUsecase) put(s *detectSession, id uint, c portCheck) {
	u.detect.mu.Lock()
	defer u.detect.mu.Unlock()
	if u.detect.session == s {
		u.detect.checks[id] = c
	}
}

// checkPort finds out what is on one port's cable.
func (u *networkUsecase) checkPort(s *detectSession, p detectPort, you bool) {
	ctx, cancel := context.WithTimeout(s.ctx, detectPortMax)
	defer cancel()

	d := &u.detect
	d.mu.Lock()
	old := d.checks[p.row.ID]
	slot, ok := s.slots[p.row.ID]
	if !ok {
		slot = len(s.slots)
		s.slots[p.row.ID] = slot
	}
	joined := d.joined(p.row.ID)
	d.mu.Unlock()

	// The last answer stays readable while the new one is on its way
	old.checking = true
	u.put(s, p.row.ID, old)
	var facts lineFacts
	var st system.LinkState
	defer func() {
		if s.ctx.Err() == nil {
			u.put(s, p.row.ID, portCheck{checked: true, facts: facts, changes: st.Changes})
		}
	}()

	if !p.free() {
		facts = u.readRolePort(ctx, p)
		return
	}
	if slot >= system.MaxLineSlots {
		return
	}
	if st, ok = u.waitCable(ctx, p.row.IfName); !ok {
		return
	}
	if st.Enslaved && !joined {
		facts = lineFacts{Reason: reasonInUse}
		return
	}
	facts = u.checkFreePort(ctx, p.row.IfName, slot, st, you)
}

// waitCable gives a port that just came up time to find its cable.
func (u *networkUsecase) waitCable(ctx context.Context, ifName string) (system.LinkState, bool) {
	deadline := time.Now().Add(cableWait)
	for {
		st, err := u.lines().Link(ctx, ifName)
		if err != nil || st.Carrier {
			return st, err == nil
		}
		u.detect.mu.Lock()
		c := u.detect.cables[ifName]
		waking := c != nil && time.Now().Before(c.quiet)
		u.detect.mu.Unlock()
		if !waking || time.Now().After(deadline) {
			return st, false
		}
		select {
		case <-ctx.Done():
			return st, false
		case <-time.After(settleStep):
		}
	}
}

func (u *networkUsecase) checkFreePort(ctx context.Context, ifName string, slot int, st system.LinkState, you bool) lineFacts {
	k := u.lines()
	var f lineFacts
	path := system.LinePath{IfName: ifName, Slot: slot}
	mark := system.LineMark(slot)
	var lease *system.DHCPLease

	f.Addr = u.liveAddr(ctx, ifName)
	if !f.Addr.IsValid() && st.Managed {
		// networkd is asking already; two askers on one port upset each other
		f.Addr = u.waitAddr(ctx, ifName)
	}
	switch {
	case f.Addr.IsValid():
		f.Gateway = u.liveGateway(ctx, ifName, mainTable)
	case !st.Managed && !you:
		l, err := k.Lease(ctx, ifName)
		if err == nil {
			lease, f.Addr, f.Gateway = l, l.Addr, l.Gateway
			path.Give = l.Addr.Addr()
		} else if !errors.Is(err, system.ErrNoDHCP) && ctx.Err() == nil {
			logger.GetLogger().WithError(err).Warnf("[Lines] no address on %s", ifName)
		}
	}
	if f.Addr.IsValid() {
		path.Source, path.Subnet = f.Addr.Addr(), f.Addr.Masked()
		path.Gateway = f.Gateway
	}

	if you {
		// Nothing is changed on the way the browser came in: a socket tied to
		// the port is enough, it uses the routes that are there.
		mark = 0
	} else {
		// A stop may not leave a table or a lease behind
		defer func() {
			cctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 3*time.Second)
			defer cancel()
			if lease != nil {
				_ = k.Release(cctx, ifName, mark, lease)
			}
			if err := k.CloseLine(cctx, path); err != nil {
				logger.GetLogger().WithError(err).Warnf("[Lines] could not clear up on %s", ifName)
			}
		}()
		if err := k.OpenLine(ctx, path); err != nil {
			logger.GetLogger().WithError(err).Warnf("[Lines] could not open %s", ifName)
			f.Guess, f.Reason = guessLine(f)
			return f
		}
	}

	dial := func(ctx context.Context, network, addr string) (net.Conn, error) {
		return k.Dial(ctx, ifName, mark, network, addr)
	}
	var wg sync.WaitGroup
	wg.Go(func() { path, f.Dish = u.askDish(ctx, path, dial, you, lease != nil || !f.Addr.IsValid()) })
	var public netip.Addr
	var reaches string
	if f.Gateway.IsValid() {
		var dns []netip.Addr
		if lease != nil {
			dns = lease.DNS
		}
		wg.Go(func() { public = u.lineAsker().PublicAddr(ctx, dial, u.lineDNS(dns, f.Gateway)) })
		wg.Go(func() { reaches = u.lineReaches(ctx, ifName, mark) })
	}
	wg.Wait()
	f.Public, f.Reaches = public, reaches
	if f.Addr.IsValid() && f.Reaches == "" {
		f.Reaches = reachNone
	}
	f.Domestic = public.IsValid() && u.IsDomesticAddr(ctx, public)
	f.Guess, f.Reason = guessLine(f)
	return f
}

// askDish tries the ways a dish can sit behind a port. It returns the path as
// it stands, so whatever was added can be taken away.
func (u *networkUsecase) askDish(ctx context.Context, path system.LinePath, dial lineDial, you, mayGive bool) (system.LinePath, bool) {
	near := path.Subnet.IsValid() && path.Subnet.Contains(dishAddr)
	// Behind Starlink's own router, or in the dish's network already
	if (path.Gateway.IsValid() || near) && u.lineAsker().Dish(ctx, dial) {
		return path, true
	}
	if you || near {
		return path, false
	}
	// Straight on the cable, past the gateway: a dish without its router
	var sources []netip.Addr
	if path.Source.IsValid() {
		sources = append(sources, path.Source)
	}
	if mayGive {
		// The dish may only answer its own network, so borrow an address there.
		// One per slot: two ports can have a dish at the same address.
		sources = append(sources, netip.AddrFrom4([4]byte{192, 168, 100, byte(230 + path.Slot)}))
	}
	for _, src := range sources {
		if ctx.Err() != nil {
			return path, false
		}
		try := path
		try.Direct, try.DirectSource = dishAddr, src
		path = try // even a half-made path has to be cleared
		if err := u.lines().OpenLine(ctx, try); err != nil {
			continue
		}
		if u.lineAsker().Dish(ctx, dial) {
			return path, true
		}
	}
	return path, false
}

// lineDNS puts the line's own resolvers first: a domestic line often can't
// reach the rest, and a foreign one can't reach the domestic ones.
func (u *networkUsecase) lineDNS(own []netip.Addr, gateway netip.Addr) []netip.Addr {
	out := append([]netip.Addr(nil), own...)
	if len(out) == 0 && gateway.IsValid() {
		out = append(out, gateway)
	}
	for _, s := range []string{system.DefaultForeignDNS, system.DefaultDomesticDNS} {
		out = append(out, netip.MustParseAddr(s))
	}
	return out
}

func (u *networkUsecase) lineReaches(ctx context.Context, ifName string, mark uint32) string {
	cfg := u.healthConfigSnapshot()
	var domestic, foreign bool
	var wg sync.WaitGroup
	wg.Go(func() { domestic = anyUp(probeAll(ctx, u.targetProber(), ifName, mark, cfg.TargetsDomestic)) })
	wg.Go(func() { foreign = anyUp(probeAll(ctx, u.targetProber(), ifName, mark, cfg.TargetsForeign)) })
	wg.Wait()
	switch {
	case domestic && foreign:
		return reachBoth
	case domestic:
		return guessDomestic
	case foreign:
		return reachForeign
	}
	return reachNone
}

// readRolePort only reads: this port has a job already.
func (u *networkUsecase) readRolePort(ctx context.Context, p detectPort) lineFacts {
	f := lineFacts{Reason: reasonInUse, Addr: u.liveAddr(ctx, p.row.IfName)}
	if p.row.Role != domain.RoleWAN {
		if p.row.Role != domain.RoleMgmt {
			f.Guess = guessHome
		}
		return f
	}
	f.Guess = guessDomestic
	if p.row.Slot.IsSecondary() {
		f.Guess = guessStarlink
	}
	f.Gateway = u.liveGateway(ctx, p.row.IfName, tableFor(p.row.Slot))
	u.healthMu.Lock()
	up := u.ladders[p.row.IfName].Internet == "up"
	u.healthMu.Unlock()
	if up {
		f.Reaches = guessDomestic
		if p.row.Slot.IsSecondary() {
			f.Reaches = reachForeign
		}
	}
	if st, err := u.lines().Link(ctx, p.row.IfName); err == nil && st.Carrier && p.row.Slot.IsSecondary() {
		f.Dish = u.lineAsker().Dish(ctx, func(ctx context.Context, network, addr string) (net.Conn, error) {
			return u.lines().Dial(ctx, p.row.IfName, 0, network, addr)
		})
	}
	return f
}

// liveAddr is the address a port holds now. 169.254 is what a card makes up
// when nobody gave it one.
func (u *networkUsecase) liveAddr(ctx context.Context, ifName string) netip.Prefix {
	if u.Backend == nil {
		return netip.Prefix{}
	}
	addrs, err := u.Backend.Addrs(ctx)
	if err != nil {
		return netip.Prefix{}
	}
	for _, a := range addrs {
		p, err := netip.ParsePrefix(a.CIDR)
		if a.IfName == ifName && err == nil && !p.Addr().IsLinkLocalUnicast() {
			return p
		}
	}
	return netip.Prefix{}
}

func (u *networkUsecase) waitAddr(ctx context.Context, ifName string) netip.Prefix {
	deadline := time.Now().Add(addressWait)
	for {
		if p := u.liveAddr(ctx, ifName); p.IsValid() || time.Now().After(deadline) {
			return p
		}
		select {
		case <-ctx.Done():
			return netip.Prefix{}
		case <-time.After(settleStep):
		}
	}
}

func (u *networkUsecase) liveGateway(ctx context.Context, ifName string, table int) netip.Addr {
	routes, err := u.Backend.RouteList(ctx, table)
	if err != nil {
		return netip.Addr{}
	}
	for _, r := range routes {
		if r.Dest == "default" && r.OifName == ifName && r.Gateway != "" {
			if a, err := netip.ParseAddr(r.Gateway); err == nil {
				return a
			}
		}
	}
	return netip.Addr{}
}

// watchDetect follows the cables, looks again at a port that gets one, and
// clears up when nobody watches.
func (u *networkUsecase) watchDetect(s *detectSession) {
	t := time.NewTicker(detectTick)
	defer t.Stop()
	for {
		select {
		case <-s.ctx.Done():
			return
		case <-t.C:
		}
		ports, err := u.detectPorts(s.ctx, false)
		if err != nil {
			continue
		}
		now := time.Now()
		var plugged []detectPort
		d := &u.detect
		d.mu.Lock()
		if d.session != s {
			d.mu.Unlock()
			return
		}
		for _, p := range ports {
			if p.kind == kindWifi {
				continue
			}
			st, err := u.lines().Link(s.ctx, p.row.IfName)
			if err != nil {
				continue
			}
			d.seen(p.row.IfName, st, now)
			c := d.checks[p.row.ID]
			if d.running == 0 && c.checked && c.changes != st.Changes && st.Carrier && p.free() {
				plugged = append(plugged, p)
			}
		}
		expired := s.join != nil && s.join.on && now.After(s.join.until)
		you := d.peerIf
		alone := d.running == 0 && s.join == nil && now.Sub(d.lastPoll) > detectIdleAfter
		if len(plugged) > 0 {
			d.running++
			d.until = now.Add(detectGuess)
			s.work.Add(1)
		}
		d.mu.Unlock()

		if len(plugged) > 0 {
			go func() {
				defer s.work.Done()
				var wg sync.WaitGroup
				for _, p := range plugged {
					wg.Go(func() { u.checkPort(s, p, p.row.IfName == you) })
				}
				wg.Wait()
				u.detect.endRun(s)
			}()
		}
		if expired {
			go func() { _ = u.LeaveSetupWifi(context.Background()) }()
		}
		if alone {
			go func() {
				if err := u.endDetect(context.Background(), s); err != nil {
					logger.GetLogger().WithError(err).Warn("[Lines] the ports could not all be put back")
				}
			}()
			return
		}
	}
}

// StopDetect ends the search and puts every port back. It runs before an apply
// and when the panel stops.
func (u *networkUsecase) StopDetect(ctx context.Context) error { return u.endDetect(ctx, nil) }

// endDetect does the work. only limits it to one session, for a watcher that
// may be late.
func (u *networkUsecase) endDetect(ctx context.Context, only *detectSession) error {
	d := &u.detect
	d.mu.Lock()
	s := d.session
	if s == nil || (only != nil && s != only) {
		d.mu.Unlock()
		return nil
	}
	d.session = nil
	// The ports go down, so what was found no longer shows. The answers stay for
	// picking the country, unless they are half.
	if d.running > 0 {
		d.checks = nil
	}
	d.running, d.started, d.finished = 0, time.Time{}, time.Time{}
	d.mu.Unlock()

	s.cancel()
	done := make(chan struct{})
	go func() { s.work.Wait(); close(done) }()
	var errs []error
	select {
	case <-done:
	case <-time.After(detectEndMax):
		errs = append(errs, errors.New("a port check is still ending"))
	}
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 10*time.Second)
	defer cancel()
	d.mu.Lock()
	left := s.left
	d.mu.Unlock()
	errs = append(errs, u.putBack(ctx, left))
	d.mu.Lock()
	d.cables = nil // we took the ports down, nobody pulled a cable
	d.mu.Unlock()
	return errors.Join(errs...)
}

// detectEndMax is longer than any single step of a check takes to give up.
const detectEndMax = 8 * time.Second

// putBack undoes what is written down, then forgets it.
func (u *networkUsecase) putBack(ctx context.Context, left leftovers) error {
	rows, err := u.IfRepo.List(ctx)
	if err != nil {
		return err
	}
	// A port that got a role since belongs to that role now
	taken := map[string]bool{}
	for _, r := range rows {
		if r.Role != domain.RoleUnassigned && r.Role != "" {
			taken[r.IfName] = true
			if left.Wifi != nil && left.Wifi.InterfaceID == r.ID {
				left.Wifi = nil
			}
		}
	}
	var errs []error
	if left.Wifi != nil {
		errs = append(errs, u.leaveWifi(ctx, *left.Wifi))
	}
	errs = append(errs, u.lines().SweepLines(ctx))
	for ifName, p := range left.Ports {
		if !taken[ifName] {
			errs = append(errs, u.restorePort(ctx, ifName, p))
		}
	}
	if err := errors.Join(errs...); err != nil {
		return err
	}
	return removeIfThere(u.leftPath())
}

// CleanDetect clears what a crashed panel left behind. Runs at every start.
func (u *networkUsecase) CleanDetect(ctx context.Context) error {
	_, err := u.cleanLeft(ctx)
	return err
}

func (u *networkUsecase) cleanLeft(ctx context.Context) (leftovers, error) {
	var left leftovers
	b, err := os.ReadFile(u.leftPath())
	if err != nil && !os.IsNotExist(err) {
		return left, err
	}
	if err == nil {
		if err := json.Unmarshal(b, &left); err != nil {
			// Unreadable, so only the tables can be cleared
			logger.GetLogger().WithError(err).Warn("[Lines] the note about the last search is unreadable")
		}
	}
	// Even with no note: looking at a port that had an address writes none
	return left, u.putBack(ctx, left)
}
