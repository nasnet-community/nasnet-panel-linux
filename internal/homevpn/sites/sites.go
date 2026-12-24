// Package sites finds the site the VPN server pairs with.
package sites

import (
	"context"
	"errors"
	"fmt"
	"net"
	"net/netip"
	"slices"
	"strings"
	"sync"
	"time"

	homevpn "github.com/nasnet-community/nasnet-panel-linux/internal/homevpn/domain"
	nodeDomain "github.com/nasnet-community/nasnet-panel-linux/internal/node/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/sitefinder"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/agent/pb"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/xray/realitydest"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
)

// Nodes looks from the server whose Xray will use the site. The node service is one.
type Nodes interface {
	ScanRealityTargets(ctx context.Context, nodeID uint, req *pb.RealityScanRequest) (*pb.RealityScanResponse, error)
	CheckRealityDest(ctx context.Context, nodeID uint, settings *nodeDomain.RealitySettings) (*realitydest.Report, error)
}

// Well-known sites get what the first two leave, a minute at least.
var searchLimits = sitefinder.Limits{
	Search:  4 * time.Minute,
	Nearby:  90 * time.Second,
	Hosting: 90 * time.Second,
	Scan:    45 * time.Second,
}

const (
	// scanBits is a quarter of a /24, so a search with its time up has something.
	scanBits = 26
	// stranger is a name no site in Iran hosts.
	stranger    = "www.example.com"
	lookupLimit = 5 * time.Second
	retryAfter  = 2 * time.Second
)

// Finder is a homevpnUC.SiteFinder.
type Finder struct {
	nodes  Nodes
	inIran func(context.Context, netip.Addr) bool
	lookup func(ctx context.Context, host string) ([]netip.Addr, error)
	limits sitefinder.Limits
	pause  time.Duration
	ranges []sitefinder.Range // nil for the built-in ones
	known  []string

	mu    sync.Mutex
	found map[string]homevpn.Site // of the last search, by node and name
}

func New(nodes Nodes, inIran func(context.Context, netip.Addr) bool) *Finder {
	return &Finder{
		nodes: nodes, inIran: inIran, limits: searchLimits, pause: retryAfter,
		lookup: func(ctx context.Context, host string) ([]netip.Addr, error) {
			return net.DefaultResolver.LookupNetIP(ctx, "ip4", host)
		},
	}
}

func (f *Finder) FindSite(ctx context.Context, q homevpn.SiteQuery, tell func(homevpn.SiteSearch)) (homevpn.Site, error) {
	f.forget()
	shown := &list{tell: tell, noCodes: len(q.Keep) == 0, sites: map[sitefinder.Stage][]homevpn.Site{}}
	s := sitefinder.Search{
		Server: server{f, q}, Skip: ours(q), Keep: q.Keep, Stranger: stranger, More: q.More,
		AllSites: true, Slice: scanBits, Limits: f.limits, Ranges: f.ranges, Sites: f.known,
		Looking: func(stage sitefinder.Stage, _ netip.Prefix) { shown.at(stage) },
		Fitting: func(fit []sitefinder.Found) {
			for _, site := range shown.add(fit) {
				f.remember(q.NodeID, site)
			}
		},
	}
	// Neighbours abroad, or in the home, are no use
	if a := q.Public.Unmap(); a.Is4() && f.inIran(ctx, a) {
		s.Own = a
	}
	res, err := s.Run(ctx)
	switch {
	case ctx.Err() != nil:
		return homevpn.Site{}, ctx.Err()
	case res.Found.Dest != "":
		return siteOf(res.Found), nil
	case err != nil:
		return homevpn.Site{}, fmt.Errorf("look for a site: %w", err)
	}
	return homevpn.Site{}, homevpn.Fail(homevpn.CodeNoSite, nil, nil)
}

// CheckSite takes any site that works, also without h2: a person chose it.
func (f *Finder) CheckSite(ctx context.Context, q homevpn.SiteQuery, name string) (homevpn.Site, error) {
	name = strings.ToLower(strings.TrimSpace(name))
	if !homevpn.IsDomain(name) {
		return homevpn.Site{}, homevpn.Fail(homevpn.CodeNoSite, nil, errors.New("not a domain name"))
	}
	s := server{f, q}
	site, c, err := s.site(ctx, name)
	switch {
	case ctx.Err() != nil:
		return homevpn.Site{}, ctx.Err()
	case errors.Is(err, context.DeadlineExceeded):
		return homevpn.Site{}, homevpn.Fail(homevpn.CodeNoSite, nil, fmt.Errorf("%s takes too long to answer", site.Dest))
	case err != nil:
		return homevpn.Site{}, fmt.Errorf("check the site: %w", err)
	case !sitefinder.Works(c):
		return homevpn.Site{}, homevpn.Fail(homevpn.CodeNoSite, nil, fmt.Errorf("%s doesn't fit: %s %s, %d bytes", site.Dest, c.GetReason(), c.GetMessage(), c.GetFlightBytes()))
	}
	site.Ms = int(c.GetHandshakeMs())
	others := q.Keep
	if len(others) == 0 {
		others = []string{stranger}
	}
	site.Keeps, err = sitefinder.Answers(ctx, s, site.Dest, name, others)
	switch {
	case ctx.Err() != nil:
		return homevpn.Site{}, ctx.Err()
	case err != nil && !errors.Is(err, context.DeadlineExceeded):
		return homevpn.Site{}, fmt.Errorf("check the site: %w", err)
	}
	return site, nil
}

// site is where the last search found the name, if it is still there, or else
// where the name itself leads.
func (s server) site(ctx context.Context, name string) (homevpn.Site, *pb.RealityDestCheck, error) {
	if was, ok := s.recall(s.q.NodeID, name); ok {
		if c, err := sitefinder.Check(ctx, s, was.Dest, name); err != nil || sitefinder.Fits(c) {
			return was, c, err
		}
	}
	site := homevpn.Site{Name: name, Dest: net.JoinHostPort(name, "443"), FoundIn: homevpn.FoundByHand}
	c, err := sitefinder.Check(ctx, s, site.Dest, name)
	return site, c, err
}

func siteOf(f sitefinder.Found) homevpn.Site {
	return homevpn.Site{Name: f.Name, Dest: f.Dest, FoundIn: homevpn.SiteFoundIn(f.Stage), Ms: int(f.Check.GetHandshakeMs()), Keeps: f.Keeps}
}

// ours are the addresses that lead back to this home.
func ours(q homevpn.SiteQuery) []netip.Addr {
	var out []netip.Addr
	for _, a := range append([]netip.Addr{q.Public}, q.Skip...) {
		if a.IsValid() {
			out = append(out, a.Unmap())
		}
	}
	return out
}

func (f *Finder) forget() {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.found = map[string]homevpn.Site{}
}

// remember keeps the address a site was found at: its name may lead elsewhere.
func (f *Finder) remember(node uint, s homevpn.Site) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.found[key(node, s.Name)] = s
}

func (f *Finder) recall(node uint, name string) (homevpn.Site, bool) {
	f.mu.Lock()
	defer f.mu.Unlock()
	s, ok := f.found[key(node, name)]
	return s, ok
}

func key(node uint, name string) string { return fmt.Sprintf("%d %s", node, name) }

// list is what the page shows: a few sites of each stage.
type list struct {
	tell    func(homevpn.SiteSearch)
	noCodes bool // none handed out, so any site will do
	stage   sitefinder.Stage
	stages  []sitefinder.Stage
	sites   map[sitefinder.Stage][]homevpn.Site
}

func (l *list) at(stage sitefinder.Stage) {
	if l.stage == stage {
		return
	}
	l.stage = stage
	l.stages = append(l.stages, stage)
	l.say()
}

// add gives back what is on the list of this stage now.
func (l *list) add(fit []sitefinder.Found) []homevpn.Site {
	for _, f := range fit {
		if !l.has(f.Name) {
			l.sites[l.stage] = append(l.sites[l.stage], siteOf(f))
		}
	}
	now := l.sites[l.stage]
	slices.SortStableFunc(now, func(a, b homevpn.Site) int {
		switch {
		case a.Keeps == b.Keeps:
			return 0
		case a.Keeps:
			return -1
		}
		return 1
	})
	l.sites[l.stage] = now[:min(len(now), sitefinder.ListSize)]
	l.say()
	return l.sites[l.stage]
}

func (l *list) has(name string) bool {
	for _, sites := range l.sites {
		if slices.ContainsFunc(sites, func(s homevpn.Site) bool { return s.Name == name }) {
			return true
		}
	}
	return false
}

func (l *list) say() {
	if l.tell == nil {
		return
	}
	now := homevpn.SiteSearch{State: homevpn.WorkRunning, Stage: homevpn.SiteFoundIn(l.stage), Found: []homevpn.FoundSite{}}
	for _, stage := range l.stages {
		for _, s := range l.sites[stage] {
			now.Found = append(now.Found, homevpn.FoundSite{Name: s.Name, FoundIn: s.FoundIn, Ms: s.Ms, Keeps: l.noCodes || s.Keeps})
		}
	}
	l.tell(now)
}

// server is the one that looks. It never gets to a site abroad or in this home.
type server struct {
	*Finder
	q homevpn.SiteQuery
}

var _ sitefinder.Server = server{}

func (s server) ScanRealityTargets(ctx context.Context, req *pb.RealityScanRequest) (*pb.RealityScanResponse, error) {
	resp, err := again(ctx, s.pause, func() (*pb.RealityScanResponse, error) {
		return s.nodes.ScanRealityTargets(ctx, s.q.NodeID, req)
	})
	if status.Code(err) == codes.Unimplemented {
		return nil, sitefinder.ErrCantScan
	}
	if err != nil {
		return nil, err
	}
	out := &pb.RealityScanResponse{Tried: resp.GetTried(), Answered: resp.GetAnswered()}
	for _, h := range resp.GetHits() {
		if a, err := netip.ParseAddr(h.GetAddress()); err == nil && s.refuse(ctx, a) == "" {
			out.Hits = append(out.Hits, h)
		}
	}
	return out, nil
}

func (s server) ProbeRealityDest(ctx context.Context, req *pb.RealityDestProbeRequest) (*pb.RealityDestProbeResponse, error) {
	if why := s.refuseDest(ctx, req.GetDest()); why != "" {
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		return refused(req, why), nil
	}
	report, err := again(ctx, s.pause, func() (*realitydest.Report, error) {
		return s.nodes.CheckRealityDest(ctx, s.q.NodeID, &nodeDomain.RealitySettings{Dest: req.GetDest(), ServerNames: req.GetServerNames()})
	})
	if err != nil {
		return nil, err
	}
	if ctx.Err() != nil { // the report then only says that nobody answered
		return nil, ctx.Err()
	}
	return realitydest.ReportToProto(report), nil
}

// refuse says why an address can't be the site's, empty when it can.
func (s server) refuse(ctx context.Context, a netip.Addr) string {
	a = a.Unmap()
	switch {
	case slices.Contains(ours(s.q), a):
		return "leads back here"
	case !s.inIran(ctx, a):
		return "is not in Iran"
	}
	return ""
}

func (s server) refuseDest(ctx context.Context, dest string) string {
	host, _, err := net.SplitHostPort(dest)
	if err != nil {
		return "is no host and port"
	}
	if a, err := netip.ParseAddr(host); err == nil {
		return s.refuse(ctx, a)
	}
	lctx, cancel := context.WithTimeout(ctx, lookupLimit)
	defer cancel()
	addrs, err := s.lookup(lctx, host)
	if err != nil || len(addrs) == 0 {
		return "has no address"
	}
	for _, a := range addrs {
		if why := s.refuse(ctx, a); why != "" {
			return why
		}
	}
	return ""
}

func refused(req *pb.RealityDestProbeRequest, why string) *pb.RealityDestProbeResponse {
	out := &pb.RealityDestProbeResponse{Dest: req.GetDest()}
	for _, n := range req.GetServerNames() {
		out.Checks = append(out.Checks, &pb.RealityDestCheck{ServerName: n, Reason: "refused", Message: why})
	}
	return out
}

// again tries a failed call once more, and waits as long as another scan runs:
// one that was just stopped needs a moment to end.
func again[T any](ctx context.Context, pause time.Duration, call func() (T, error)) (T, error) {
	failed := false
	for {
		v, err := call()
		if err != nil && ctx.Err() != nil {
			return v, ctx.Err()
		}
		busy := status.Code(err) == codes.ResourceExhausted
		if err == nil || status.Code(err) == codes.Unimplemented || (failed && !busy) {
			return v, err
		}
		failed = failed || !busy
		select {
		case <-time.After(pause):
		case <-ctx.Done():
			return v, ctx.Err()
		}
	}
}
