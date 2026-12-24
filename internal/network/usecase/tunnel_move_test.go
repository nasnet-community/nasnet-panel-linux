package usecase

import (
	"context"
	"errors"
	"net/netip"
	"slices"
	"sync"
	"testing"
	"time"

	"github.com/nasnet-community/nasnet-panel-linux/internal/network/system"
)

// tunnelKernel notes where domestic traffic still went when the tunnels were ended.
type tunnelKernel struct {
	mu    sync.Mutex
	u     *networkUsecase
	moves []string
	to    []netip.AddrPort
	err   error
	stuck chan struct{}
}

func (k *tunnelKernel) end(ctx context.Context, to []netip.AddrPort) (int, error) {
	routes, _ := k.u.Backend.RouteList(ctx, 201)
	way := ""
	for _, r := range routes {
		switch {
		case r.Dest != "default" || r.Metric != 0:
		case len(r.Nexthops) > 0:
			way = "pool"
		default:
			way = r.OifName
		}
	}
	k.mu.Lock()
	k.moves, k.to = append(k.moves, way), to
	k.mu.Unlock()
	if k.stuck != nil {
		<-k.stuck
	}
	return len(to), k.err
}

func (k *tunnelKernel) seen() []string {
	k.mu.Lock()
	defer k.mu.Unlock()
	return slices.Clone(k.moves)
}

var tunnelEnd = netip.MustParseAddrPort("192.0.2.45:443")

func tunnelMoveFixture(t *testing.T) (*networkUsecase, *fakeProber, *tunnelKernel) {
	t.Helper()
	u, prober := twoDomesticFixture(t)
	k := &tunnelKernel{u: u}
	u.TunnelEnds = func(context.Context) ([]netip.AddrPort, error) { return []netip.AddrPort{tunnelEnd}, nil }
	u.EndTCP = k.end
	tick(u, 7)
	if got := k.seen(); len(got) != 0 {
		t.Fatalf("the start ended tunnels: %v", got)
	}
	return u, prober, k
}

// tickUntilVia brings a line back without the wait a real one has.
func tickUntilVia(t *testing.T, u *networkUsecase, ifName, via string) {
	t.Helper()
	for i := 0; i < 60 && u.viaOf(ifName) != via; i++ {
		u.healthMu.Lock()
		for _, st := range u.inetStates {
			st.lastDownAt = time.Time{}
		}
		u.healthMu.Unlock()
		tick(u, 1)
	}
	if got := u.viaOf(ifName); got != via {
		t.Fatalf("%s goes over %q, want %q", ifName, got, via)
	}
}

func TestTick_TunnelsEndOnceBeforeEachMove(t *testing.T) {
	u, prober, k := tunnelMoveFixture(t)
	want := []string{}
	check := func(when string) {
		t.Helper()
		tick(u, 5) // the way stays: nothing more may end
		if got := k.seen(); !slices.Equal(got, want) {
			t.Fatalf("%s: ended while traffic went over %v, want %v", when, got, want)
		}
	}
	check("all lines up")

	prober.setDown("eth0", true)
	tickUntilVia(t, u, "eth0", "eth2")
	want = append(want, "eth0")
	check("the first line is dead")

	prober.setDown("eth2", true)
	tickUntilVia(t, u, "eth0", "pool")
	want = append(want, "eth2")
	check("both are dead")

	prober.setDown("eth0", false)
	tickUntilVia(t, u, "eth0", "")
	want = append(want, "pool")
	check("the first line is back")

	prober.setDown("eth2", false)
	tickUntilVia(t, u, "eth2", "")
	check("the second line, which carried nothing, is back")

	if !slices.Equal(k.to, []netip.AddrPort{tunnelEnd}) {
		t.Errorf("ended connections to %v", k.to)
	}
}

func TestTick_AMoveNeedsNothingFromTheTunnels(t *testing.T) {
	for name, set := range map[string]func(*networkUsecase, *tunnelKernel){
		"the kernel can't end connections": func(_ *networkUsecase, k *tunnelKernel) { k.err = errors.New("operation not supported") },
		"the tunnels can't be read": func(u *networkUsecase, _ *tunnelKernel) {
			u.TunnelEnds = func(context.Context) ([]netip.AddrPort, error) { return nil, errors.New("database is locked") }
		},
		"no tunnel": func(u *networkUsecase, _ *tunnelKernel) {
			u.TunnelEnds = func(context.Context) ([]netip.AddrPort, error) { return nil, nil }
		},
		"no source": func(u *networkUsecase, _ *tunnelKernel) { u.TunnelEnds = nil },
	} {
		t.Run(name, func(t *testing.T) {
			u, prober, k := tunnelMoveFixture(t)
			set(u, k)
			prober.setDown("eth0", true)
			prober.setDown("eth2", true)
			tickUntilVia(t, u, "eth0", "pool")
			tick(u, 5)
			want := 0
			if k.err != nil {
				want = 1 // tried once, not at every look
			}
			if got := k.seen(); len(got) != want {
				t.Errorf("asked the kernel %d times, want %d", len(got), want)
			}
		})
	}
}

func TestEndTunnels_NeverHoldsTheMoveUpForLong(t *testing.T) {
	u, prober, k := tunnelMoveFixture(t)
	k.stuck = make(chan struct{})
	defer close(k.stuck)
	prober.setDown("eth0", true)
	began := time.Now()
	tickUntilVia(t, u, "eth0", "eth2")
	if took := time.Since(began); len(k.seen()) != 1 || took < endTunnelsWait/2 || took > 2*endTunnelsWait {
		t.Errorf("asked %d times, the move took %s", len(k.seen()), took)
	}
	if ds := defaultsIn(t, u.Backend.(*system.FakeBackend), 201); len(ds) == 0 {
		t.Error("no route left")
	}
}

func TestWayOf(t *testing.T) {
	u, _, _ := tunnelMoveFixture(t) // both lines have been up
	ctx := context.Background()
	one, two := domesticObs{Up: Uplink{IfName: "eth0"}, Gateway: "192.0.2.1"}, domesticObs{Up: Uplink{IfName: "eth2"}, Gateway: "198.51.100.1"}
	own := func(o domesticObs) domesticRoute { return domesticRoute{Up: o.Up, Gateway: o.Gateway, Via: viaOwn} }
	for name, tc := range map[string]struct {
		plan []domesticRoute
		want string
	}{
		"first line":                    {[]domesticRoute{own(one), own(two)}, "eth0"},
		"riding the second":             {[]domesticRoute{{Up: one.Up, Via: viaSibling, Sibling: two}, own(two)}, "eth2"},
		"withdrawn, so the second":      {[]domesticRoute{{Up: one.Up, Via: viaNone}, own(two)}, "eth2"},
		"the pool":                      {[]domesticRoute{{Up: one.Up, Via: viaPool}}, "pool"},
		"nothing works":                 {[]domesticRoute{{Up: one.Up, Via: viaNone}, {Up: two.Up, Via: viaNone}}, ""},
		"a new line that never came up": {[]domesticRoute{{Up: Uplink{IfName: "eth7"}, Via: viaPool}, own(two)}, ""},
		"its gateway isn't known yet":   {[]domesticRoute{{Up: one.Up, Via: viaOwn}}, ""},
		"no lines":                      {nil, ""},
	} {
		if got := u.wayOf(ctx, tc.plan); got != tc.want {
			t.Errorf("%s: %q, want %q", name, got, tc.want)
		}
	}
}
