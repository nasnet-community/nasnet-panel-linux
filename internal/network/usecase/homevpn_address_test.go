package usecase

import (
	"context"
	"errors"
	"net/netip"
	"slices"
	"sync"
	"testing"
	"time"

	homevpn "github.com/nasnet-community/nasnet-panel-linux/internal/homevpn/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/network/domain"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/events"
)

func init() { homeLookTwice = 20 * time.Millisecond }

// mover is somebody who hands out links and hears about new addresses.
type mover struct {
	*setUpFixture
	mu    sync.Mutex
	known netip.Addr
	told  []string
	fails error // it couldn't store what it heard
	loses bool  // it didn't, and says nothing
}

func (m *mover) now() netip.Addr {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.known
}

func (m *mover) news() []string {
	m.mu.Lock()
	defer m.mu.Unlock()
	return slices.Clone(m.told)
}

func (m *mover) moveTo(addr string) {
	m.far.mu.Lock()
	defer m.far.mu.Unlock()
	m.far.public["enp2s0"] = addr
}

func (m *mover) bump() { m.EventBus.Publish(events.Event{Type: events.EventWANUp}) }

func watchHome(t *testing.T, known string, before ...func(*mover)) *mover {
	t.Helper()
	m := &mover{setUpFixture: newSetUpFixture(t)}
	m.known, _ = netip.ParseAddr(known)
	m.EventBus = events.NewEventBus()
	for _, change := range before {
		change(m)
	}
	ctx, cancel := context.WithCancel(bg)
	done := make(chan struct{})
	go func() {
		defer close(done)
		m.WatchHomeAddress(ctx, m.now, func(_ context.Context, now netip.Addr) error {
			m.mu.Lock()
			defer m.mu.Unlock()
			if m.fails == nil && !m.loses {
				m.known = now
			}
			m.told = append(m.told, now.String())
			return m.fails
		})
	}()
	t.Cleanup(func() { cancel(); <-done })
	time.Sleep(3 * homeLookTwice)
	return m
}

func TestWatchHomeAddress_OneChangeOneMessage(t *testing.T) {
	m := watchHome(t, homePublic)
	m.bump()
	time.Sleep(3 * homeLookTwice)
	if got := m.news(); len(got) != 0 {
		t.Fatalf("told %v about nothing", got)
	}
	m.moveTo("203.0.113.90")
	for range 3 {
		m.bump()
	}
	time.Sleep(8 * homeLookTwice)
	if got := m.news(); !slices.Equal(got, []string{"203.0.113.90"}) {
		t.Fatalf("told %v", got)
	}
	m.moveTo(homePublic) // and back is a change again
	m.bump()
	time.Sleep(4 * homeLookTwice)
	if got := m.news(); !slices.Equal(got, []string{"203.0.113.90", homePublic}) {
		t.Errorf("told %v", got)
	}
}

func TestWatchHomeAddress_Flaps(t *testing.T) {
	m := watchHome(t, homePublic)
	m.moveTo("203.0.113.90")
	m.bump()
	time.Sleep(homeLookTwice / 2)
	m.moveTo("203.0.113.91") // redialled twice in a row
	time.Sleep(homeLookTwice)
	if got := m.news(); len(got) != 0 {
		t.Errorf("told %v after one answer", got)
	}
	m.bump()
	time.Sleep(3 * homeLookTwice)
	if got := m.news(); !slices.Equal(got, []string{"203.0.113.91"}) {
		t.Errorf("told %v", got)
	}
}

func TestWatchHomeAddress_NoAnswerIsNoChange(t *testing.T) {
	m := watchHome(t, homePublic)
	m.moveTo("")
	m.bump()
	time.Sleep(3 * homeLookTwice)
	if got := m.news(); len(got) != 0 {
		t.Errorf("told %v", got)
	}
}

func TestWatchHomeAddress_NobodyCares(t *testing.T) {
	for name, state := range map[string]domain.HomeVPNState{
		"no VPN server in this panel": nil,
		"none is set up":              &fakeHomeVPN{},
		"it is off":                   &fakeHomeVPN{now: &domain.VPNServerRequest{Way: homevpn.WayPublicIP}},
	} {
		m := watchHome(t, "", func(m *mover) { m.HomeVPNState = state })
		m.bump()
		time.Sleep(2 * homeLookTwice)
		if n := m.far.count(m.far.dialled, "enp2s0"); n != 0 || len(m.news()) != 0 {
			t.Errorf("%s: asked %d times", name, n)
		}
	}
}

// The modem was still starting when the VPN server was made.
func TestWatchHomeAddress_KnownLater(t *testing.T) {
	unknown := func(m *mover) {
		m.HomeVPNState = &fakeHomeVPN{now: &domain.VPNServerRequest{On: true, Way: homevpn.WayPublicIP}}
		m.far.public["enp2s0"] = ""
	}
	m := watchHome(t, "", unknown)
	if got := m.news(); len(got) != 0 {
		t.Fatalf("told %v with no answer", got)
	}
	m.moveTo(homePublic)
	for range 3 {
		m.bump()
		time.Sleep(4 * homeLookTwice)
	}
	if got := m.news(); !slices.Equal(got, []string{homePublic}) {
		t.Errorf("told %v, want it once", got)
	}
}

// The disk was full, or the lookup servers were silent for a while.
func TestWatchHomeAddress_AFailureIsToldAgain(t *testing.T) {
	was := homeLookAgain
	t.Cleanup(func() { homeLookAgain = was })
	homeLookAgain = homeLookTwice / 2
	const moved = "203.0.113.90"
	for _, known := range []string{homePublic, ""} {
		m := watchHome(t, known, func(m *mover) {
			m.HomeVPNState = &fakeHomeVPN{now: &domain.VPNServerRequest{On: true, Way: homevpn.WayPublicIP}}
			m.far.public["enp2s0"], m.fails = known, errors.New("disk full")
		})
		m.moveTo(moved)
		m.bump() // only once, the rest comes by itself
		for range 100 {
			if len(m.news()) > 2 {
				break
			}
			time.Sleep(homeLookTwice)
		}
		m.mu.Lock()
		tries := len(m.told)
		m.fails = nil
		m.mu.Unlock()
		time.Sleep(10 * homeLookTwice)
		if got := m.news(); tries < 3 || len(got) != tries+1 || slices.ContainsFunc(got, func(a string) bool { return a != moved }) {
			t.Errorf("from %q: told %v, want it once more after %d failures", known, got, tries)
		}
	}
}

// Turned off just as the address changed: nothing to do, so no error either.
func TestWatchHomeAddress_NewsAgainAfterAPause(t *testing.T) {
	const moved = "203.0.113.90"
	m := watchHome(t, homePublic, func(m *mover) { m.loses = true })
	look := func() {
		m.bump()
		time.Sleep(4 * homeLookTwice)
	}
	know := func(a netip.Addr, loses bool) {
		m.mu.Lock()
		defer m.mu.Unlock()
		m.known, m.loses = a, loses
	}
	m.moveTo(moved)
	look()
	look()
	if got := m.news(); !slices.Equal(got, []string{moved}) {
		t.Fatalf("told %v, want it once", got)
	}
	know(netip.Addr{}, false)
	look()
	know(netip.MustParseAddr(homePublic), false)
	look()
	if got := m.news(); !slices.Equal(got, []string{moved, moved}) {
		t.Errorf("told %v after it was turned on again", got)
	}
}

func TestHomeAddrNow_NothingKnownYet(t *testing.T) {
	var none netip.Addr
	f := newSetUpFixture(t)
	if now := f.homeAddrNow(bg, none); now.String() != homePublic {
		t.Errorf("only the internet can tell: %v", now)
	}
	f.far.public["enp2s0"] = ""
	if now := f.homeAddrNow(bg, none); now.IsValid() {
		t.Errorf("nobody can tell: %v", now)
	}
	f = newSetUpFixture(t).withModem(openModem())
	f.open(t, 443)
	f.portMapPass(bg)
	f.modem.OutsideIP = netip.MustParseAddr(homePublic)
	f.far.public["enp2s0"] = ""
	if now := f.homeAddrNow(bg, none); now.String() != homePublic {
		t.Errorf("only the modem can tell: %v", now)
	}
}

// The modem's word and the internet's can differ for good. As long as one of
// them says what the links say, nothing has changed.
func TestWatchHomeAddress_TheModemStillSaysTheSame(t *testing.T) {
	f := newSetUpFixture(t).withModem(openModem())
	f.open(t, 443)
	f.portMapPass(bg)
	was := netip.MustParseAddr(homePublic)
	f.far.public["enp2s0"] = "203.0.113.90"
	if now := f.homeAddrNow(bg, was); now != was {
		t.Errorf("changed to %v", now)
	}
	moved := netip.MustParseAddr("203.0.113.90")
	f.modem.OutsideIP = moved
	if now := f.homeAddrNow(bg, was); now != moved {
		t.Errorf("both say %v, got %v", moved, now)
	}
	f.far.public["enp2s0"] = "" // only the modem can tell
	if now := f.homeAddrNow(bg, was); now != moved {
		t.Errorf("the modem's word was lost: %v", now)
	}
	f.back.AddrList[0].CIDR = "203.0.113.91/24" // plugged in without a modem
	if now := f.homeAddrNow(bg, was); now.String() != "203.0.113.91" {
		t.Errorf("the line's own address was lost: %v", now)
	}
}
