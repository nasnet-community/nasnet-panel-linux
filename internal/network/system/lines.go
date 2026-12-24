package system

import (
	"context"
	"fmt"
	"net"
	"net/netip"
	"slices"
	"sync"
	"syscall"
	"time"

	"github.com/nasnet-community/nasnet-panel-linux/pkg/netmark"
)

// Each port being looked at gets its own table, reached only by its own mark
// and its own address. The main table never hears about it.
const (
	MaxLineSlots   = 16
	lineTableBase  = 230
	lineRuleMark   = 12
	lineRuleSource = 13
)

// IsLineRule tells the rules of a running search from stale ones.
func IsLineRule(r Rule) bool {
	return (r.Pref == lineRuleMark || r.Pref == lineRuleSource) &&
		r.Table >= lineTableBase && r.Table < lineTableBase+MaxLineSlots
}

func LineTable(slot int) int { return lineTableBase + slot }

// LineMark is what a socket carries to leave by that slot's table.
func LineMark(slot int) uint32 { return netmark.PinMark(netmark.PinDetect) | uint32(slot+1) }

// lineMarkMask leaves the reserved nibble out, like every other rule.
const lineMarkMask = netmark.MaskAll

// lineAddrLife outlives a check and clears the address if the panel dies.
const lineAddrLife = 3 * time.Minute

// LinkState is a port's cable as the kernel sees it right now.
type LinkState struct {
	Index   int
	Up      bool
	Carrier bool
	// Changes counts every plug and unplug, so one between two looks isn't lost.
	Changes int
	// Speed is 0 with no cable.
	SpeedMbit int
	Enslaved  bool
	// Managed means networkd asks for this port's address itself.
	Managed bool
}

// LinePath is one port's private way out while it is being looked at.
type LinePath struct {
	IfName string
	Slot   int
	// Give is an address to put on the port, taken away again by CloseLine.
	// Zero leaves the port as it is.
	Give netip.Addr
	// Source is what our packets carry.
	Source  netip.Addr
	Subnet  netip.Prefix
	Gateway netip.Addr
	// Direct is a host asked for on the cable itself, past the gateway.
	Direct       netip.Addr
	DirectSource netip.Addr
}

// givenAddr tells an address we put on a port: a rule of ours names it, and it
// runs out by itself. named comes from the rules, so it also works after a crash.
func givenAddr(a netip.Prefix, secondsLeft int, named []netip.Addr) bool {
	return a.Bits() == 32 && secondsLeft > 0 && secondsLeft <= int(lineAddrLife.Seconds()) && slices.Contains(named, a.Addr())
}

// heldAddr is one address the way the kernel lists it.
type heldAddr struct {
	port int // the link's index
	addr netip.Prefix
	left int // seconds
}

const anyPort = 0

// toTakeBack picks the addresses a search gave to one port. Two modems can hand
// out the same one, so the other port's stays.
func toTakeBack(have []heldAddr, named []netip.Addr, port int) []heldAddr {
	return slices.DeleteFunc(slices.Clone(have), func(h heldAddr) bool {
		return (port != anyPort && h.port != port) || !givenAddr(h.addr, h.left, named)
	})
}

// farGateway means the port's subnet doesn't cover the gateway, so the kernel
// has to be told it is on the cable. Only then: it refuses that hint for an
// address the box has itself, and 192.168.1.1 is on both sides of many homes.
func (p LinePath) farGateway() bool { return !p.Subnet.IsValid() || !p.Subnet.Contains(p.Gateway) }

// LineKernel is everything finding the lines does to the kernel.
type LineKernel interface {
	Link(ctx context.Context, ifName string) (LinkState, error)
	SetUp(ctx context.Context, ifName string, up bool) error
	// Lease asks for an address but gives it to nobody.
	Lease(ctx context.Context, ifName string) (*DHCPLease, error)
	// Release hands it back. It leaves by the open line.
	Release(ctx context.Context, ifName string, mark uint32, l *DHCPLease) error
	// OpenLine can be called again to change Direct while the line is in use.
	OpenLine(ctx context.Context, p LinePath) error
	CloseLine(ctx context.Context, p LinePath) error
	// SweepLines clears every slot, for what a crash left behind.
	SweepLines(ctx context.Context) error
	// Dial leaves by this port only. A zero mark uses the port's own routes, no
	// port leaves the choice to the routes of the mark.
	Dial(ctx context.Context, ifName string, mark uint32, network, addr string) (net.Conn, error)
	// Listen takes what comes in by this port only, and answers by it.
	Listen(ctx context.Context, ifName string, mark uint32, at netip.AddrPort) (net.Listener, error)
	// Hop starts a connection that dies after a few routers and says who ended it.
	Hop(ctx context.Context, t HopTry) (HopAnswer, error)
}

// HopTry is one connection with a short life.
type HopTry struct {
	IfName string
	Mark   uint32
	From   netip.Addr
	To     netip.AddrPort
	TTL    int
	Wait   time.Duration
}

// HopAnswer is how it ended. The zero value is silence.
type HopAnswer struct {
	// Ended: the address itself answered, with a yes or a no.
	Ended bool
	// Expired: it ran out of hops at From.
	Expired bool
	// From is who sent an ICMP error.
	From netip.Addr
}

// FakeLine is what is on the other end of one port's cable.
type FakeLine struct {
	State LinkState
	// PlugsIn makes the cable show up only once the port is raised.
	PlugsIn bool
	Offer   *DHCPLease
}

// FakeLineKernel is the in-memory LineKernel for tests.
type FakeLineKernel struct {
	mu       sync.Mutex
	Lines    map[string]*FakeLine
	Open     map[string]LinePath
	Released map[string]int
	Raised   map[string]int
	Lowered  map[string]int
	Sweeps   int
	// Given are the addresses on ports now; MaxOpen the most lines open at once.
	Given   map[string]netip.Addr
	MaxOpen int
	// DialFn plays the far side. It sees the path as it is at that moment.
	DialFn func(ctx context.Context, p *LinePath, ifName, network, addr string) (net.Conn, error)
	// LeaseDelay keeps a check busy, for stopping one halfway.
	LeaseDelay time.Duration
	// HopFn plays the routers on the way. Without it they are silent.
	HopFn func(ctx context.Context, p *LinePath, t HopTry) (HopAnswer, error)
	// Calls lists what was handed back and closed, in order.
	Calls     []string
	listeners map[string]*fakeListener
}

func NewFakeLineKernel() *FakeLineKernel {
	return &FakeLineKernel{Lines: map[string]*FakeLine{}, Open: map[string]LinePath{},
		Released: map[string]int{}, Raised: map[string]int{}, Lowered: map[string]int{},
		Given: map[string]netip.Addr{}}
}

func (f *FakeLineKernel) line(ifName string) (*FakeLine, error) {
	l, ok := f.Lines[ifName]
	if !ok {
		return nil, fmt.Errorf("no such port %s", ifName)
	}
	return l, nil
}

func (f *FakeLineKernel) Link(_ context.Context, ifName string) (LinkState, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	l, err := f.line(ifName)
	if err != nil {
		return LinkState{}, err
	}
	return l.State, nil
}

// Plug pulls or pushes a cable.
func (f *FakeLineKernel) Plug(ifName string, in bool) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if l := f.Lines[ifName]; l != nil && l.State.Carrier != in {
		l.State.Carrier = in
		l.State.Changes++
	}
}

func (f *FakeLineKernel) SetUp(_ context.Context, ifName string, up bool) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	l, err := f.line(ifName)
	if err != nil {
		return err
	}
	if up {
		f.Raised[ifName]++
	} else {
		f.Lowered[ifName]++
	}
	l.State.Up = up
	if carrier := up && l.PlugsIn; l.PlugsIn && carrier != l.State.Carrier {
		l.State.Carrier = carrier
		l.State.Changes++
	}
	return nil
}

func (f *FakeLineKernel) Lease(ctx context.Context, ifName string) (*DHCPLease, error) {
	f.mu.Lock()
	l, err := f.line(ifName)
	delay := f.LeaseDelay
	f.mu.Unlock()
	if err != nil {
		return nil, err
	}
	select {
	case <-ctx.Done():
		return nil, ctx.Err()
	case <-time.After(delay):
	}
	if l.Offer == nil {
		return nil, ErrNoDHCP
	}
	c := *l.Offer
	return &c, nil
}

func (f *FakeLineKernel) Release(_ context.Context, ifName string, _ uint32, _ *DHCPLease) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.Released[ifName]++
	f.Calls = append(f.Calls, "release "+ifName)
	return nil
}

func (f *FakeLineKernel) OpenLine(_ context.Context, p LinePath) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.Open[p.IfName] = p
	delete(f.Given, p.IfName)
	if p.Give.IsValid() {
		f.Given[p.IfName] = p.Give
	}
	f.MaxOpen = max(f.MaxOpen, len(f.Open))
	return nil
}

func (f *FakeLineKernel) CloseLine(_ context.Context, p LinePath) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	delete(f.Open, p.IfName)
	delete(f.Given, p.IfName)
	f.Calls = append(f.Calls, "close "+p.IfName)
	return nil
}

func (f *FakeLineKernel) SweepLines(context.Context) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.Sweeps++
	f.Open, f.Given = map[string]LinePath{}, map[string]netip.Addr{}
	return nil
}

// pathLocked finds the open line a mark of ours belongs to.
func (f *FakeLineKernel) pathLocked(ifName string, mark uint32) (*LinePath, error) {
	if netmark.Pin(mark) != netmark.PinDetect {
		return nil, nil // the port's own routes, or those of a line with a role
	}
	for _, p := range f.Open {
		if p.IfName == ifName && LineMark(p.Slot) == mark {
			return &p, nil
		}
	}
	return nil, fmt.Errorf("no route on %s", ifName)
}

func (f *FakeLineKernel) Dial(ctx context.Context, ifName string, mark uint32, network, addr string) (net.Conn, error) {
	f.mu.Lock()
	fn := f.DialFn
	path, err := f.pathLocked(ifName, mark)
	f.mu.Unlock()
	if err != nil {
		return nil, err
	}
	if fn == nil {
		return nil, fmt.Errorf("unreachable")
	}
	return fn(ctx, path, ifName, network, addr)
}

func (f *FakeLineKernel) Hop(ctx context.Context, t HopTry) (HopAnswer, error) {
	f.mu.Lock()
	fn := f.HopFn
	path, err := f.pathLocked(t.IfName, t.Mark)
	f.mu.Unlock()
	if err != nil || fn == nil {
		return HopAnswer{}, err
	}
	return fn(ctx, path, t)
}

type fakeListener struct {
	at    netip.AddrPort
	conns chan net.Conn
	gone  chan struct{}
	close func()
}

func (l *fakeListener) Accept() (net.Conn, error) {
	select {
	case c := <-l.conns:
		return c, nil
	case <-l.gone:
		return nil, net.ErrClosed
	}
}

func (l *fakeListener) Close() error   { l.close(); return nil }
func (l *fakeListener) Addr() net.Addr { return net.TCPAddrFromAddrPort(l.at) }

func (f *FakeLineKernel) Listen(_ context.Context, ifName string, mark uint32, at netip.AddrPort) (net.Listener, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if _, err := f.pathLocked(ifName, mark); err != nil {
		return nil, err
	}
	key := fmt.Sprintf("%s/%d", ifName, at.Port())
	if f.listeners[key] != nil {
		return nil, syscall.EADDRINUSE
	}
	l := &fakeListener{at: at, conns: make(chan net.Conn), gone: make(chan struct{})}
	l.close = sync.OnceFunc(func() {
		f.mu.Lock()
		defer f.mu.Unlock()
		delete(f.listeners, key)
		close(l.gone)
	})
	if f.listeners == nil {
		f.listeners = map[string]*fakeListener{}
	}
	f.listeners[key] = l
	return l, nil
}

// Arrive is somebody from outside knocking on a port of ours.
func (f *FakeLineKernel) Arrive(ctx context.Context, ifName string, port uint16) (net.Conn, error) {
	f.mu.Lock()
	l := f.listeners[fmt.Sprintf("%s/%d", ifName, port)]
	f.mu.Unlock()
	if l == nil {
		return nil, syscall.ECONNREFUSED
	}
	theirs, ours := net.Pipe()
	select {
	case l.conns <- ours:
		return theirs, nil
	case <-l.gone:
		return nil, syscall.ECONNREFUSED
	case <-ctx.Done():
		return nil, ctx.Err()
	}
}

// Busy counts what is still in place, for checking that nothing stays behind.
func (f *FakeLineKernel) Busy() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return len(f.Open) + len(f.Given) + len(f.listeners)
}

// Count reads one of the call counters.
func (f *FakeLineKernel) Count(m map[string]int, ifName string) int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return m[ifName]
}
