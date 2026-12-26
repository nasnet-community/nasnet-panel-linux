package dnsforward

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/http"
	"os"
	"sync"
	"time"

	"golang.org/x/net/dns/dnsmessage"
)

const (
	// Questions at one time. A home has far fewer; more is something gone wrong.
	maxOpen = 512
	tcpIdle = 10 * time.Second
)

// Options are what differs between the service and a test.
type Options struct {
	Dial DialFunc
	// NamesPath keeps the addresses of encrypted servers. Empty keeps nothing.
	NamesPath string
	// StatusSocket answers the panel. Empty opens none.
	StatusSocket string
	hedge        time.Duration
}

// Forwarder serves the groups of one Config.
type Forwarder struct {
	groups []*group
	listen []string
	opts   Options
	slots  chan struct{}
	bound  []string // what the listeners really got
	ready  chan struct{}
}

func New(cfg Config, opts Options) (*Forwarder, error) {
	if err := cfg.check(); err != nil {
		return nil, err
	}
	if opts.Dial == nil {
		opts.Dial = Dial
	}
	if opts.hedge == 0 {
		opts.hedge = hedgeAfter
	}
	names := newFinder(cfg.Finder, opts.Dial, opts.NamesPath)
	f := &Forwarder{opts: opts, slots: make(chan struct{}, maxOpen), ready: make(chan struct{})}
	for _, gc := range cfg.Groups {
		g := &group{name: gc.Name, probe: gc.Probe, hedge: opts.hedge, names: names, poke: make(chan struct{}, 1)}
		for _, s := range gc.Servers {
			g.members = append(g.members, &member{up: newUpstream(s, gc.Mark, opts.Dial, names.find)})
		}
		f.groups = append(f.groups, g)
		f.listen = append(f.listen, gc.Listen)
	}
	return f, nil
}

// Status is every group's servers in the chosen order.
func (f *Forwarder) Status() map[string][]State {
	out := map[string][]State{}
	for _, g := range f.groups {
		out[g.name] = g.states()
	}
	return out
}

// Run serves until ctx ends or a listener breaks.
func (f *Forwarder) Run(ctx context.Context) error {
	ctx, cancel := context.WithCancelCause(ctx)
	defer cancel(nil)
	var wg sync.WaitGroup
	defer wg.Wait()
	var closers []func() error
	defer func() {
		for _, c := range closers {
			_ = c()
		}
	}()

	for i, g := range f.groups {
		ln, err := net.Listen("tcp4", f.listen[i])
		if err != nil {
			return fmt.Errorf("listen for %s names: %w", g.name, err)
		}
		closers = append(closers, ln.Close)
		pc, err := net.ListenPacket("udp4", ln.Addr().String())
		if err != nil {
			return fmt.Errorf("listen for %s names: %w", g.name, err)
		}
		closers = append(closers, pc.Close)
		f.bound = append(f.bound, ln.Addr().String())
		wg.Go(func() { cancel(f.serveUDP(ctx, g, pc)) })
		wg.Go(func() { cancel(f.serveTCP(ctx, g, ln)) })
		wg.Go(func() { g.watch(ctx) })
	}
	if p := f.opts.StatusSocket; p != "" {
		_ = os.Remove(p)
		ln, err := net.Listen("unix", p)
		if err != nil {
			return fmt.Errorf("status socket: %w", err)
		}
		srv := &http.Server{ReadHeaderTimeout: 5 * time.Second, Handler: http.HandlerFunc(
			func(w http.ResponseWriter, _ *http.Request) {
				w.Header().Set("Content-Type", "application/json")
				_ = json.NewEncoder(w).Encode(f.Status())
			})}
		closers = append(closers, srv.Close)
		wg.Go(func() { _ = srv.Serve(ln) })
	}
	close(f.ready)
	<-ctx.Done()
	if err := context.Cause(ctx); !errors.Is(err, context.Canceled) {
		return err
	}
	return nil
}

func (f *Forwarder) serveUDP(ctx context.Context, g *group, pc net.PacketConn) error {
	buf := make([]byte, maxLen)
	for {
		n, from, err := pc.ReadFrom(buf)
		if err != nil {
			return err
		}
		q := append([]byte(nil), buf[:n]...)
		select {
		case f.slots <- struct{}{}:
		default:
			continue // too many already; the device asks again
		}
		go func() {
			defer func() { <-f.slots }()
			r := f.answer(ctx, g, q)
			if r == nil {
				return
			}
			if len(r) > udpLimit(q) {
				r = bare(q, rcode(r), true)
			}
			_, _ = pc.WriteTo(r, from)
		}()
	}
}

func (f *Forwarder) serveTCP(ctx context.Context, g *group, ln net.Listener) error {
	for {
		conn, err := ln.Accept()
		if err != nil {
			return err
		}
		select {
		case f.slots <- struct{}{}:
		default:
			conn.Close()
			continue
		}
		go func() {
			defer func() { <-f.slots }()
			defer conn.Close()
			stop := context.AfterFunc(ctx, func() { conn.Close() })
			defer stop()
			for {
				_ = conn.SetDeadline(time.Now().Add(tcpIdle))
				q, err := readFramed(conn)
				if err != nil {
					return
				}
				r := f.answer(ctx, g, q)
				if r == nil || writeFramed(conn, r) != nil {
					return
				}
			}
		}()
	}
}

// answer never says why it failed anywhere but in the health: a log line would
// be a record of what the home asks for.
func (f *Forwarder) answer(ctx context.Context, g *group, q []byte) []byte {
	if len(q) < headerLen || q[2]&0x80 != 0 || questionEnd(q) == 0 {
		return nil
	}
	r, err := g.ask(ctx, q)
	if err != nil {
		return bare(q, dnsmessage.RCodeServerFailure, false)
	}
	return r
}
