// SPDX-License-Identifier: AGPL-3.0-or-later

// Package realityscan looks for REALITY targets in a small range of addresses:
// the sites that sit next to a server, or in a range someone chose. It is what
// the agent runs for the hub's ScanRealityTargets.
//
// For each address it tries the port, shakes hands without a name to read the
// names on the certificate, keeps the names whose DNS points back into the
// range, and runs realitydest's check on each, with the address as the dest
// and the name as the SNI. Judging the checks is the caller's; Usable is the
// rule the hub applies.
package realityscan

import (
	"context"
	"crypto/tls"
	"errors"
	"fmt"
	"math/rand/v2"
	"net"
	"net/netip"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/nasnet-community/nasnet-panel-linux/pkg/xray/realitydest"
)

// Limits on one scan. They keep it to what a server can do to its
// neighbours without looking like an attack.
const (
	MinBits        = 24 // a /24 at most
	MaxWorkers     = 8
	DefaultWorkers = 8
	DefaultConnect = 1500 * time.Millisecond
	MaxConnect     = 5 * time.Second
	DefaultNames   = 48 // names checked at most
	MaxNames       = 64
	namesPerAddr   = 4
	helloTimeout   = 3 * time.Second
	checkTimeout   = 6 * time.Second
	checkWorkers   = 4
	// Budget bounds a whole scan, so a range that answers slowly can't hold
	// the call past its deadline. What was found by then is returned.
	Budget = 200 * time.Second
	// maxHandshake is what REALITY reads of the target's side of the handshake.
	maxHandshake = 8192
)

// Resolver looks names up. *net.Resolver is one.
type Resolver interface {
	LookupNetIP(ctx context.Context, network, host string) ([]netip.Addr, error)
}

// Request is one scan.
type Request struct {
	Prefix  netip.Prefix // IPv4, a /24 or narrower
	Port    int          // 443 when 0
	Skip    []netip.Addr // addresses not to try, such as the server's own
	Workers int          // connections at a time; DefaultWorkers when 0, at most MaxWorkers
	Connect time.Duration
	// MaxNames is how many names are checked at most; DefaultNames when 0.
	MaxNames int
	// Want stops the checks once this many names are Usable; 0 checks them all.
	Want int

	// What a test puts in the place of the real thing. Nil is the real one.
	Resolver Resolver
	Dial     func(ctx context.Context, network, address string) (net.Conn, error)
	// Hello is the TLS config of the handshake that reads the names; the
	// scan sets InsecureSkipVerify and the protocols on a copy.
	Hello *tls.Config
	Probe func(context.Context, realitydest.Request) (*realitydest.Report, error)
}

// Hit is a name that resolves back into the range, and what the check of it
// at the address it was found on said.
type Hit struct {
	Addr  netip.Addr
	Name  string
	Check realitydest.Check
}

// Result is what a scan found.
type Result struct {
	Tried    int  // addresses tried
	Answered int  // addresses that took a connection on the port
	Shook    int  // addresses that finished a handshake without a name
	CutShort bool // Budget ran out before every address was tried
	Hits     []Hit
}

// Validate refuses a request the scan won't run.
func (r Request) Validate() error {
	p := r.Prefix
	switch {
	case !p.IsValid() || !p.Addr().Is4():
		return errors.New("the range must be an IPv4 prefix")
	case p.Bits() < MinBits:
		return fmt.Errorf("the range must be a /%d or narrower", MinBits)
	case r.Port < 0 || r.Port > 65535:
		return errors.New("the port must be between 1 and 65535")
	case r.Workers < 0 || r.MaxNames < 0 || r.Want < 0 || r.Connect < 0:
		return errors.New("the limits can't be negative")
	}
	return nil
}

// Usable is whether a check makes a target the hub would pick: REALITY can
// take it over, it speaks h2, its certificate is valid for the name, and its
// side of the handshake fits in what REALITY reads.
func Usable(c realitydest.Check) bool {
	return c.OK && c.ALPN == "h2" && c.CertError == "" && c.FlightBytes > 0 && c.FlightBytes <= maxHandshake
}

// Scan runs one scan. An error is for a request it won't run or a context
// that ends; what the range has or hasn't is in the result.
func Scan(ctx context.Context, req Request) (Result, error) {
	if err := req.Validate(); err != nil {
		return Result{}, err
	}
	req = withDefaults(req)
	ctx, cancel := context.WithTimeout(ctx, Budget)
	defer cancel()

	addrs := addresses(req.Prefix, req.Skip)
	found, res := sweep(ctx, req, addrs)
	if err := callerDone(ctx); err != nil {
		return Result{}, err
	}
	pairs := resolveBack(ctx, req, found)
	res.Hits = check(ctx, req, pairs)
	if err := callerDone(ctx); err != nil {
		return Result{}, err
	}
	return res, nil
}

// callerDone is the caller's own context ending, not the scan's budget: the
// budget only cuts the scan short.
func callerDone(ctx context.Context) error {
	if errors.Is(context.Cause(ctx), context.Canceled) {
		return context.Canceled
	}
	return nil
}

func withDefaults(r Request) Request {
	if r.Port == 0 {
		r.Port = 443
	}
	if r.Workers == 0 {
		r.Workers = DefaultWorkers
	}
	r.Workers = min(r.Workers, MaxWorkers)
	if r.Connect == 0 {
		r.Connect = DefaultConnect
	}
	r.Connect = min(r.Connect, MaxConnect)
	if r.MaxNames == 0 {
		r.MaxNames = DefaultNames
	}
	r.MaxNames = min(r.MaxNames, MaxNames)
	if r.Resolver == nil {
		r.Resolver = net.DefaultResolver
	}
	if r.Dial == nil {
		r.Dial = (&net.Dialer{}).DialContext
	}
	if r.Probe == nil {
		r.Probe = realitydest.Probe
	}
	return r
}

// addresses is the range's hosts in random order, without the network and
// broadcast addresses of a /24 and without the ones to skip. A sweep in order
// is what intrusion detection looks for.
func addresses(p netip.Prefix, skip []netip.Addr) []netip.Addr {
	p = p.Masked()
	var out []netip.Addr
	for a := p.Addr(); p.Contains(a); a = a.Next() {
		last := a.As4()[3]
		if p.Bits() == 24 && (last == 0 || last == 255) {
			continue
		}
		skipped := false
		for _, s := range skip {
			if s == a {
				skipped = true
				break
			}
		}
		if !skipped {
			out = append(out, a)
		}
	}
	rand.Shuffle(len(out), func(i, j int) { out[i], out[j] = out[j], out[i] })
	return out
}

// sweep tries each address and reads the names of the ones that shake hands.
func sweep(ctx context.Context, req Request, addrs []netip.Addr) (map[netip.Addr][]string, Result) {
	var (
		mu    sync.Mutex
		res   Result
		found = map[netip.Addr][]string{}
		wg    sync.WaitGroup
	)
	ch := make(chan netip.Addr)
	for range req.Workers {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for a := range ch {
				answered, shook, names := hello(ctx, req, a)
				mu.Lock()
				res.Tried++
				if answered {
					res.Answered++
				}
				if shook {
					res.Shook++
				}
				if len(names) > 0 {
					found[a] = names
				}
				mu.Unlock()
			}
		}()
	}
feed:
	for _, a := range addrs {
		select {
		case ch <- a:
		case <-ctx.Done():
			res.CutShort = true
			break feed
		}
	}
	close(ch)
	wg.Wait()
	return found, res
}

// hello connects to one address and shakes hands without a name.
func hello(ctx context.Context, req Request, a netip.Addr) (answered, shook bool, names []string) {
	cctx, cancel := context.WithTimeout(ctx, req.Connect)
	conn, err := req.Dial(cctx, "tcp", net.JoinHostPort(a.String(), strconv.Itoa(req.Port)))
	cancel()
	if err != nil {
		return false, false, nil
	}
	defer conn.Close()
	_ = conn.SetDeadline(time.Now().Add(helloTimeout))
	cfg := &tls.Config{}
	if req.Hello != nil {
		cfg = req.Hello.Clone()
	}
	cfg.InsecureSkipVerify = true
	cfg.ServerName = ""
	cfg.NextProtos = []string{"h2", "http/1.1"}
	tc := tls.Client(conn, cfg)
	if err := tc.HandshakeContext(ctx); err != nil {
		return true, false, nil
	}
	certs := tc.ConnectionState().PeerCertificates
	if len(certs) == 0 {
		return true, true, nil
	}
	leaf := certs[0]
	return true, true, Names(append([]string{leaf.Subject.CommonName}, leaf.DNSNames...))
}

// serviceName is a name a hosting panel puts on a site's certificate for its
// own services: a client asks for it only to set up mail.
var servicePrefixes = []string{"autoconfig.", "autodiscover.", "cpcalendars.", "cpcontacts.", "cpanel.", "webdisk.", "webmail.", "mail.", "whm."}

// Names is the names on a certificate that could be a target's: no
// wildcards, no addresses, no hosting panel's service names, each once, at
// most four.
func Names(raw []string) []string {
	var out []string
	seen := map[string]bool{}
	for _, n := range raw {
		n = strings.ToLower(strings.TrimSuffix(strings.TrimSpace(n), "."))
		if n == "" || seen[n] || strings.ContainsAny(n, "* /:") || !strings.Contains(n, ".") || net.ParseIP(n) != nil {
			continue
		}
		if hasServicePrefix(n) {
			continue
		}
		seen[n] = true
		out = append(out, n)
		if len(out) == namesPerAddr {
			break
		}
	}
	return out
}

func hasServicePrefix(n string) bool {
	for _, p := range servicePrefixes {
		if strings.HasPrefix(n, p) {
			return true
		}
	}
	return false
}

type pair struct {
	addr netip.Addr
	name string
}

// resolveBack keeps the names whose addresses include one in the range. A
// neighbour that is itself a REALITY server borrowing a big site shows that
// site's certificate, and its names point elsewhere.
func resolveBack(ctx context.Context, req Request, found map[netip.Addr][]string) []pair {
	cache := map[string][]netip.Addr{}
	var out []pair
	for a, names := range found {
		for _, n := range names {
			ips, ok := cache[n]
			if !ok {
				lctx, cancel := context.WithTimeout(ctx, 4*time.Second)
				ips, _ = req.Resolver.LookupNetIP(lctx, "ip4", n)
				cancel()
				cache[n] = ips
			}
			for _, ip := range ips {
				if req.Prefix.Contains(ip.Unmap()) {
					out = append(out, pair{a, n})
					break
				}
			}
		}
	}
	// the names a person would browse go first, in case MaxNames or Want cut the list
	rand.Shuffle(len(out), func(i, j int) { out[i], out[j] = out[j], out[i] })
	sortStable(out, func(p pair) int { return nameClass(p.name) })
	if len(out) > req.MaxNames {
		out = out[:req.MaxNames]
	}
	return out
}

// check runs realitydest's check on each pair, a few at a time.
func check(ctx context.Context, req Request, pairs []pair) []Hit {
	var (
		mu     sync.Mutex
		hits   []Hit
		usable int
		wg     sync.WaitGroup
	)
	sem := make(chan struct{}, checkWorkers)
	for _, p := range pairs {
		mu.Lock()
		enough := req.Want > 0 && usable >= req.Want
		mu.Unlock()
		if enough || ctx.Err() != nil {
			break
		}
		select {
		case sem <- struct{}{}:
		case <-ctx.Done():
		}
		if ctx.Err() != nil {
			break
		}
		wg.Add(1)
		go func() {
			defer func() { <-sem; wg.Done() }()
			rep, err := req.Probe(ctx, realitydest.Request{
				Dest: net.JoinHostPort(p.addr.String(), strconv.Itoa(req.Port)), ServerNames: []string{p.name}, Timeout: checkTimeout,
				Dial: req.Dial,
			})
			if err != nil || rep == nil || len(rep.Checks) != 1 {
				return
			}
			mu.Lock()
			hits = append(hits, Hit{Addr: p.addr, Name: p.name, Check: rep.Checks[0]})
			if Usable(rep.Checks[0]) {
				usable++
			}
			mu.Unlock()
		}()
	}
	wg.Wait()
	return hits
}
