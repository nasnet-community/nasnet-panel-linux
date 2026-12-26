package dnsforward

import (
	"context"
	"errors"
	"sync"
	"time"

	"golang.org/x/net/dns/dnsmessage"
)

const (
	hedgeAfter = time.Second     // silence before the next server is asked too
	giveUp     = 5 * time.Second // the asking device has given up by then
	giveUpSoon = 2 * time.Second // when nobody answered lately

	missesToDown = 2
	goodToUp     = 2
)

// member is one server with what we know about its health.
type member struct {
	up *upstream

	mu     sync.Mutex
	down   bool
	misses int
	good   int
	// doubt is a silence another server covered. The watch finds out.
	doubt  bool
	lastOK time.Time
	took   time.Duration
	reason string
}

// group asks its servers in the order they were chosen.
type group struct {
	name    string
	probe   string
	hedge   time.Duration
	members []*member
	names   *finder
	poke    chan struct{}
}

var errOvertaken = errors.New("another server was faster")

// order is the chosen order, with the silent ones at the back. some is false
// when all of them are silent.
func (g *group) order() (members []*member, some bool) {
	var up, down []*member
	for _, m := range g.members {
		if m.isDown() {
			down = append(down, m)
		} else {
			up = append(up, m)
		}
	}
	return append(up, down...), len(up) > 0
}

type outcome struct {
	r   []byte
	err error
}

// ask returns the first useful answer. A server that is silent for a moment
// gets company from the next; one that says it can't is passed over at once.
func (g *group) ask(ctx context.Context, q []byte) ([]byte, error) {
	order, some := g.order()
	limit := giveUp
	if !some {
		limit = giveUpSoon
	}
	ctx, cancel := context.WithTimeout(ctx, limit)
	defer cancel()
	race, over := context.WithCancelCause(ctx)
	defer over(errOvertaken)

	if len(order) == 1 && some {
		order = append(order, order[0]) // nobody to turn to, so ask it again
	}
	results := make(chan outcome, len(order))
	next, running := 0, 0
	start := func() {
		if next < len(order) {
			m := order[next]
			if next > 0 && m == order[next-1] {
				m.up.drop()
			}
			next++
			running++
			go func() {
				r, err := g.try(race, m, q)
				results <- outcome{r, err}
			}()
		}
	}
	start()
	for !some && next < len(order) { // no turns: whoever is back first
		start()
	}
	wait := time.NewTimer(g.hedge)
	defer wait.Stop()

	var second []byte // an answer like "server failure", if nobody has better
	err := errors.New("no servers")
	for running > 0 {
		select {
		case o := <-results:
			running--
			if o.err == nil && useful(o.r) {
				return o.r, nil
			}
			if o.err == nil {
				second = o.r
			} else {
				err = o.err
			}
			start()
			wait.Reset(g.hedge)
		case <-wait.C:
			start()
			wait.Reset(g.hedge)
		}
	}
	if second != nil {
		return second, nil
	}
	return nil, err
}

// try asks one server and remembers how that went.
func (g *group) try(ctx context.Context, m *member, q []byte) ([]byte, error) {
	begin := time.Now()
	r, err := m.up.exchange(ctx, q)
	took := time.Since(begin)
	switch {
	case err == nil:
		m.answered(took, r)
	case errors.Is(context.Cause(ctx), errOvertaken):
		// Slow or silent? A rare name can take long, so that isn't held against it.
		if took >= g.hedge {
			m.wonder()
			select {
			case g.poke <- struct{}{}:
			default:
			}
		}
	default:
		m.up.drop()
		if m.missed(why(err)) && g.names != nil && len(m.up.srv.Addrs) == 0 {
			g.names.stale(m.up.srv.Host)
		}
	}
	return r, err
}

func (m *member) isDown() bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.down
}

func (m *member) answered(took time.Duration, r []byte) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if rcode(r) == dnsmessage.RCodeRefused {
		m.good, m.reason = 0, WhyRefused
		if m.misses++; m.misses >= missesToDown {
			m.down = true
		}
		return
	}
	m.misses, m.lastOK, m.took, m.doubt = 0, time.Now(), took, false
	if m.good++; !m.down || m.good >= goodToUp {
		m.down, m.reason = false, ""
	}
}

func (m *member) wonder() {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.doubt = true
}

// missed says whether the server has been silent for a while now.
func (m *member) missed(reason string) bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.good, m.reason, m.doubt = 0, reason, false
	if m.misses++; m.misses >= missesToDown {
		m.down = true
	}
	return m.down
}

// State is one server as the page shows it. No names in it, ever.
type State struct {
	ID string `json:"id"`
	// IfName is set for a server that is asked over one card only.
	IfName string `json:"if_name,omitempty"`
	Up     bool   `json:"up"`
	InUse  bool   `json:"in_use"`
	// Ms is how long the last answer took.
	Ms     int        `json:"ms"`
	LastOK *time.Time `json:"last_ok,omitempty"`
	// Why is empty while it works.
	Why string `json:"why,omitempty"`
}

func (g *group) states() []State {
	out := make([]State, 0, len(g.members))
	used := false
	for _, m := range g.members {
		m.mu.Lock()
		s := State{ID: m.up.srv.ID, IfName: m.up.srv.IfName, Up: !m.down && !m.lastOK.IsZero(), Ms: int(m.took.Milliseconds()), Why: m.reason}
		if !m.lastOK.IsZero() {
			at := m.lastOK
			s.LastOK = &at
		}
		m.mu.Unlock()
		if s.Up && !used {
			s.InUse, used = true, true
		}
		out = append(out, s)
	}
	return out
}

const (
	lookUp   = 30 * time.Second // at a server nobody asked lately
	lookDown = 5 * time.Second
	lookTime = 3 * time.Second
)

// watch keeps the health true for servers that get no questions.
func (g *group) watch(ctx context.Context) {
	tick := time.NewTicker(lookDown)
	defer tick.Stop()
	for {
		g.look(ctx)
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
		case <-g.poke:
		}
	}
}

func (g *group) look(ctx context.Context) {
	var wg sync.WaitGroup
	for _, m := range g.members {
		m.mu.Lock()
		due := m.down || m.doubt || m.misses > 0 || time.Since(m.lastOK) > lookUp
		wasDown := m.down
		m.mu.Unlock()
		if !due {
			continue
		}
		wg.Go(func() {
			if g.check(ctx, m) != nil && !wasDown {
				_ = g.check(ctx, m) // the home waits, so be sure quickly
			}
		})
	}
	wg.Wait()
}

func (g *group) check(ctx context.Context, m *member) error {
	q, err := question(g.probe, dnsmessage.TypeSOA)
	if err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(ctx, lookTime)
	defer cancel()
	_, err = g.try(ctx, m, q)
	return err
}
