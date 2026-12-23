package system

import (
	"context"
	"fmt"
	"net"
	"net/netip"
	"slices"
	"sync"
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
	// Dial leaves by this port only. A zero mark uses the port's own routes.
	Dial(ctx context.Context, ifName string, mark uint32, network, addr string) (net.Conn, error)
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
	return nil
}

func (f *FakeLineKernel) SweepLines(context.Context) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.Sweeps++
	f.Open, f.Given = map[string]LinePath{}, map[string]netip.Addr{}
	return nil
}

func (f *FakeLineKernel) Dial(ctx context.Context, ifName string, mark uint32, network, addr string) (net.Conn, error) {
	f.mu.Lock()
	fn := f.DialFn
	var path *LinePath
	if mark != 0 {
		for _, p := range f.Open {
			if p.IfName == ifName && LineMark(p.Slot) == mark {
				path = &p
			}
		}
		if path == nil {
			f.mu.Unlock()
			return nil, fmt.Errorf("no route on %s", ifName)
		}
	}
	f.mu.Unlock()
	if fn == nil {
		return nil, fmt.Errorf("unreachable")
	}
	return fn(ctx, path, ifName, network, addr)
}

// Busy counts what is still in place, for checking that nothing stays behind.
func (f *FakeLineKernel) Busy() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return len(f.Open) + len(f.Given)
}

// Count reads one of the call counters.
func (f *FakeLineKernel) Count(m map[string]int, ifName string) int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return m[ifName]
}
