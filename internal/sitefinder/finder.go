// SPDX-License-Identifier: AGPL-3.0-or-later

// Package sitefinder looks for a site that a REALITY server can pair with:
// among the server's neighbours, then in hosting ranges, then among well-known
// sites. It stays light, because the plugin's hub links it too.
package sitefinder

import (
	"context"
	"errors"
	"math/rand/v2"
	"net"
	"net/netip"
	"slices"
	"time"

	pb "github.com/nasnet-community/nasnet-panel-linux/pkg/agent/pb"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/sitename"
)

const (
	// MaxRanges is how many hosting ranges one search scans: a search, not a sweep.
	MaxRanges = 4
	// MaxSites is how many well-known sites are checked in one go.
	MaxSites = 16
	// ListSize is how many sites of one stage are worth choosing from.
	ListSize = 3
	// scanWant is enough to choose among, and to step past one that won't do.
	scanWant = 6
	// scanLimit is a little more than the agent's own limit for a scan.
	scanLimit = 230 * time.Second
)

type Stage string

const (
	Nearby  Stage = "nearby"
	Hosting Stage = "hosting"
	Known   Stage = "known"
)

// Limits are the search's own. With its time up it gives what it has.
type Limits struct {
	Search  time.Duration // all of it, 0 for no limits at all
	Nearby  time.Duration
	Hosting time.Duration
	Scan    time.Duration // one scan
}

type Search struct {
	Server Server
	Own    netip.Addr   // the server's public address. Zero skips its neighbours
	Skip   []netip.Addr // not to be tried, besides Own
	Avoid  []string     // names to take only when nothing else fits

	Keep     []string // names in links handed out: the search goes on until a site answers them too
	Stranger string   // a name nobody hosts: without Keep, a site that answers it goes first

	More     bool // go through every stage, for a list to choose from
	AllSites bool // go on after the first MaxSites well-known ones
	MustScan bool // ErrCantScan instead of the well-known sites
	Slice    int  // bits of one scan, 24 when 0. Smaller ones find something sooner
	Limits   Limits

	Ranges []Range // nil for the built-in ones
	Sites  []string
	Rand   *rand.Rand

	// Looking hears where the search is. The range is zero for well-known sites.
	Looking func(Stage, netip.Prefix)
	// Fitting hears what fits, best first, each time there is something new.
	Fitting func([]Found)
}

// Found is a site that fits.
type Found struct {
	Stage Stage
	Dest  string // host:port, an address when a scan found it
	Name  string
	Range netip.Prefix // where a scan found it
	Check *pb.RealityDestCheck
	Keeps bool // it answers Keep, or Stranger, too
}

type Checked struct {
	Dest  string
	Check *pb.RealityDestCheck
}

type Result struct {
	Found   Found     // the best one, no Dest when nothing fits
	Fit     int       // how many fit
	Checked []Checked // the well-known sites, for saying why none fits
}

type finder struct {
	Search
	caller  context.Context // ends when nobody waits any more, unlike a limit
	res     Result
	noScan  bool
	settled bool
}

// Run may come back with an error and a site: what it had when it failed.
func (s Search) Run(ctx context.Context) (Result, error) {
	f := &finder{Search: s, caller: ctx}
	ctx, cancel := limited(ctx, s.Limits.Search)
	defer cancel()
	for _, look := range []func(context.Context) error{f.nearby, f.hosting, f.known} {
		if err := look(ctx); err != nil {
			return f.res, err
		}
		if f.settled && !s.More {
			return f.res, nil
		}
	}
	return f.res, f.caller.Err()
}

func (f *finder) nearby(ctx context.Context) error {
	if !f.Own.IsValid() {
		return nil
	}
	ctx, cancel := limited(ctx, f.Limits.Nearby)
	defer cancel()
	if _, err := f.scanRange(ctx, Nearby, f.ownRange()); err != nil {
		return err
	}
	if f.noScan && f.MustScan {
		return ErrCantScan
	}
	return nil
}

func (f *finder) hosting(ctx context.Context) error {
	if f.noScan {
		return nil
	}
	ctx, cancel := limited(ctx, f.Limits.Hosting)
	defer cancel()
	list := f.Ranges
	if list == nil {
		list = Ranges()
	}
	tried := 0
	for _, r := range Order(list, f.Rand) {
		if tried == MaxRanges || f.noScan || ctx.Err() != nil {
			break
		}
		if r.Prefix == f.ownRange() {
			continue
		}
		tried++
		if enough, err := f.scanRange(ctx, Hosting, r.Prefix); enough || err != nil {
			return err
		}
	}
	return nil
}

func (f *finder) known(ctx context.Context) error {
	list := slices.Clone(f.Sites)
	if list == nil {
		list = Sites()
	}
	shuffle(f.Rand, list)
	if !f.AllSites {
		list = list[:min(len(list), MaxSites)]
	}
	f.looking(Known, netip.Prefix{})
	for some := range slices.Chunk(list, MaxSites) {
		if ctx.Err() != nil {
			break
		}
		checks, err := CheckAll(ctx, f.Server, some)
		if err != nil && !f.timeUp(err) {
			return err
		}
		var fit []Found
		for i, c := range checks {
			if c == nil {
				continue
			}
			f.res.Checked = append(f.res.Checked, Checked{some[i], c})
			if Fits(c) {
				fit = append(fit, Found{Stage: Known, Dest: some[i], Name: helloName(some[i]), Check: c})
			}
		}
		if enough, err := f.take(ctx, fit); enough || err != nil {
			return err
		}
	}
	return nil
}

// scanRange says true when the stage needs no other range.
func (f *finder) scanRange(ctx context.Context, stage Stage, r netip.Prefix) (bool, error) {
	f.looking(stage, r)
	for _, part := range f.parts(r) {
		if ctx.Err() != nil {
			break
		}
		fit, err := f.scan(ctx, stage, r, part)
		if errors.Is(err, ErrCantScan) {
			f.noScan = true
			return false, nil
		}
		if err != nil {
			return false, err
		}
		if enough, err := f.take(ctx, fit); enough || err != nil {
			return enough, err
		}
	}
	return false, nil
}

func (f *finder) scan(ctx context.Context, stage Stage, r, part netip.Prefix) ([]Found, error) {
	req := &pb.RealityScanRequest{Cidr: part.String(), Want: scanWant}
	for _, a := range append([]netip.Addr{f.Own}, f.Skip...) {
		if part.Contains(a) {
			req.Skip = append(req.Skip, a.String())
		}
	}
	limit := f.Limits.Scan
	if limit == 0 {
		limit = scanLimit
	}
	ctx, cancel := context.WithTimeout(ctx, limit)
	defer cancel()
	resp, err := f.Server.ScanRealityTargets(ctx, req)
	if err != nil {
		if f.timeUp(err) {
			return nil, nil
		}
		return nil, err
	}
	var fit []Found
	for _, h := range resp.GetHits() {
		if Fits(h.GetCheck()) {
			fit = append(fit, Found{Stage: stage, Dest: net.JoinHostPort(h.GetAddress(), "443"), Name: h.GetServerName(), Range: r, Check: h.GetCheck()})
		}
	}
	return fit, nil
}

// take keeps the best of what fits, and says true when the stage can end.
func (f *finder) take(ctx context.Context, fit []Found) (bool, error) {
	if len(fit) == 0 {
		return false, nil
	}
	f.res.Fit += len(fit)
	f.sort(fit)
	fit, err := f.ask(ctx, fit)
	if best := fit[0]; f.res.Found.Dest == "" || (best.Keeps && !f.res.Found.Keeps) {
		f.res.Found = best
	}
	if err != nil {
		return false, err
	}
	if f.Fitting != nil {
		f.Fitting(fit)
	}
	enough := fit[0].Keeps || len(f.Keep) == 0
	f.settled = f.settled || enough
	return enough, nil
}

// sort puts sites before machines. Well-known ones stay shuffled among equals.
func (f *finder) sort(fit []Found) {
	avoid := func(name string) int {
		if slices.Contains(f.Avoid, name) {
			return 1
		}
		return 0
	}
	slices.SortStableFunc(fit, func(a, b Found) int {
		if d := sitename.Class(a.Name) - sitename.Class(b.Name); d != 0 {
			return d
		}
		if d := avoid(a.Name) - avoid(b.Name); d != 0 {
			return d
		}
		if a.Stage == Known {
			return 0
		}
		if d := a.Check.GetFlightBytes() - b.Check.GetFlightBytes(); d != 0 {
			return int(d)
		}
		return int(a.Check.GetHandshakeMs() - b.Check.GetHandshakeMs())
	})
}

// ask puts the sites first that answer the other names too, and drops none.
func (f *finder) ask(ctx context.Context, fit []Found) ([]Found, error) {
	names := f.Keep
	if len(names) == 0 && f.Stranger != "" {
		names = []string{f.Stranger}
	}
	if len(names) == 0 {
		return fit, nil
	}
	want := 1
	if f.More || (f.Fitting != nil && len(f.Keep) > 0) { // a list says it of each site
		want = ListSize
	}
	var yes, no []Found
	for i, site := range fit {
		if len(yes) == want || i == MaxSites || ctx.Err() != nil {
			no = append(no, fit[i:]...)
			break
		}
		ok, err := Answers(ctx, f.Server, site.Dest, site.Name, names)
		if err != nil && !f.timeUp(err) {
			return slices.Concat(yes, no, fit[i:]), err
		}
		if ok {
			site.Keeps = true
			yes = append(yes, site)
		} else {
			no = append(no, site)
		}
	}
	return append(yes, no...), nil
}

// timeUp is an error of the search's own limits. The caller's end is a real one.
func (f *finder) timeUp(err error) bool {
	return f.Limits.Search > 0 && errors.Is(err, context.DeadlineExceeded) && f.caller.Err() == nil
}

func (f *finder) ownRange() netip.Prefix {
	if !f.Own.IsValid() {
		return netip.Prefix{}
	}
	return netip.PrefixFrom(f.Own, 24).Masked()
}

// parts cuts a range into scans, the server's own part first.
func (f *finder) parts(r netip.Prefix) []netip.Prefix {
	if f.Slice <= r.Bits() {
		return []netip.Prefix{r}
	}
	var out []netip.Prefix
	for a := r.Addr(); r.Contains(a); {
		part := netip.PrefixFrom(a, f.Slice)
		out = append(out, part)
		for part.Contains(a) {
			a = a.Next()
		}
	}
	shuffle(f.Rand, out)
	slices.SortStableFunc(out, func(a, b netip.Prefix) int {
		switch {
		case a.Contains(f.Own):
			return -1
		case b.Contains(f.Own):
			return 1
		}
		return 0
	})
	return out
}

func (f *finder) looking(stage Stage, r netip.Prefix) {
	if f.Looking != nil {
		f.Looking(stage, r)
	}
}

func limited(ctx context.Context, limit time.Duration) (context.Context, context.CancelFunc) {
	if limit == 0 {
		return context.WithCancel(ctx)
	}
	return context.WithTimeout(ctx, limit)
}
