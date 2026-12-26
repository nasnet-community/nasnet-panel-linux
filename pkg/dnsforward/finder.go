package dnsforward

import (
	"context"
	"encoding/json"
	"errors"
	"net/netip"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"golang.org/x/net/dns/dnsmessage"
)

const (
	findFresh = time.Hour
	findAgain = 30 * time.Second // between two tries for a name we still have
	findTime  = 4 * time.Second
)

// finder knows where the encrypted servers live. The last addresses are kept on
// disk, so a restart needs no lookup.
type finder struct {
	cfg  Finder
	dial DialFunc
	path string // empty keeps nothing

	mu    sync.Mutex
	known map[string][]string
	found map[string]time.Time
	tried map[string]time.Time
}

func newFinder(cfg Finder, dial DialFunc, path string) *finder {
	f := &finder{cfg: cfg, dial: dial, path: path,
		known: map[string][]string{}, found: map[string]time.Time{}, tried: map[string]time.Time{}}
	if b, err := os.ReadFile(path); err == nil {
		_ = json.Unmarshal(b, &f.known)
	}
	return f
}

// isDomestic decides the way of a name, as dnsmasq does for the home.
func (f *finder) isDomestic(host string) bool {
	host = strings.ToLower(strings.TrimSuffix(host, "."))
	for _, s := range f.cfg.DomesticSuffixes {
		if host == s || strings.HasSuffix(host, "."+s) {
			return true
		}
	}
	return false
}

func (f *finder) find(ctx context.Context, host string) ([]string, error) {
	if a, err := netip.ParseAddr(host); err == nil {
		return []string{a.String()}, nil
	}
	f.mu.Lock()
	have, old := f.known[host], time.Since(f.found[host]) > findFresh
	again := old && time.Since(f.tried[host]) > findAgain
	if again {
		f.tried[host] = time.Now()
	}
	f.mu.Unlock()
	if len(have) > 0 {
		if again {
			go func() {
				ctx, cancel := context.WithTimeout(context.Background(), findTime)
				defer cancel()
				_, _ = f.lookup(ctx, host)
			}()
		}
		return have, nil
	}
	return f.lookup(ctx, host)
}

// stale has the next question look the name up again: the server went silent.
func (f *finder) stale(host string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	delete(f.found, host)
}

func (f *finder) lookup(ctx context.Context, host string) ([]string, error) {
	path := f.cfg.Foreign
	if f.isDomestic(host) {
		path = f.cfg.Domestic
	}
	q, err := question(host, dnsmessage.TypeA)
	if err != nil {
		return nil, err
	}
	g := &group{hedge: hedgeAfter}
	for _, s := range path.Servers {
		g.members = append(g.members, &member{up: newUpstream(
			Server{ID: s, Kind: KindPlain, Addrs: []string{s}, Port: 53}, path.Mark, f.dial, nil)})
	}
	r, err := g.ask(ctx, q)
	if err != nil {
		return nil, err
	}
	addrs, err := addresses(r)
	if err != nil {
		return nil, err
	}
	var out []string
	for _, a := range addrs {
		if !a.IsLoopback() && !a.IsUnspecified() && !a.IsMulticast() {
			out = append(out, a.String())
		}
	}
	if len(out) == 0 {
		return nil, errors.New("the name has no address")
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	f.known[host], f.found[host] = out, time.Now()
	f.save()
	return out, nil
}

func (f *finder) save() {
	if f.path == "" {
		return
	}
	b, err := json.Marshal(f.known)
	if err != nil {
		return
	}
	tmp := filepath.Join(filepath.Dir(f.path), "."+filepath.Base(f.path))
	if os.WriteFile(tmp, b, 0o644) == nil {
		_ = os.Rename(tmp, f.path)
	}
}
