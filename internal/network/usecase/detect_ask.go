package usecase

import (
	"context"
	"io"
	"net"
	"net/http"
	"net/netip"
	"strings"
	"time"

	"github.com/nasnet-community/nasnet-panel-linux/pkg/starlink"
)

// lineDial opens a connection that leaves by one port only.
type lineDial func(ctx context.Context, network, addr string) (net.Conn, error)

// lineAsker asks the outside world about a line.
type lineAsker interface {
	// Dish reports whether a real dish answers through dial.
	Dish(ctx context.Context, dial lineDial) bool
	// PublicAddr is the address the internet sees, or the zero Addr.
	PublicAddr(ctx context.Context, dial lineDial, dns []netip.Addr) netip.Addr
}

type liveAsker struct{}

const (
	dishDialWait  = 2 * time.Second
	dishReplyWait = 3 * time.Second
	publicWait    = 6 * time.Second
	lineDNSWait   = 2 * time.Second
)

func (liveAsker) Dish(ctx context.Context, dial lineDial) bool {
	dctx, cancel := context.WithTimeout(ctx, dishDialWait)
	conn, err := dial(dctx, "tcp4", starlink.DefaultDishAddress)
	cancel()
	if err != nil {
		return false
	}
	// One connection, already open: gRPC would otherwise keep redialling
	conns := make(chan net.Conn, 1)
	conns <- conn
	c, err := starlink.NewClient(starlink.DefaultDishAddress, starlink.WithDialer(
		func(ctx context.Context, _ string) (net.Conn, error) {
			select {
			case conn := <-conns:
				return conn, nil
			case <-ctx.Done():
				return nil, ctx.Err()
			}
		}))
	if err != nil {
		_ = conn.Close()
		return false
	}
	defer c.Close()
	defer conn.Close()
	rctx, cancel := context.WithTimeout(ctx, dishReplyWait)
	defer cancel()
	return c.IsDish(rctx) == nil
}

// publicAddrURLs are the services the panel already asks for its own address.
var publicAddrURLs = []string{
	"https://api.ipify.org",
	"https://ifconfig.me/ip",
	"https://cloudflare.com/cdn-cgi/trace",
}

func (liveAsker) PublicAddr(ctx context.Context, dial lineDial, dns []netip.Addr) netip.Addr {
	ctx, cancel := context.WithTimeout(ctx, publicWait)
	defer cancel()
	client := &http.Client{Transport: &http.Transport{
		DialContext: func(ctx context.Context, _, hostport string) (net.Conn, error) {
			host, port, err := net.SplitHostPort(hostport)
			if err != nil {
				return nil, err
			}
			addrs, err := lookupOver(ctx, dial, dns, host)
			if err != nil {
				return nil, err
			}
			var last error
			for _, a := range addrs {
				conn, err := dial(ctx, "tcp4", net.JoinHostPort(a.String(), port))
				if err == nil {
					return conn, nil
				}
				last = err
			}
			return nil, last
		},
		DisableKeepAlives: true,
	}}

	found := make(chan netip.Addr, len(publicAddrURLs))
	for _, url := range publicAddrURLs {
		go func() { found <- fetchAddr(ctx, client, url) }()
	}
	// Every one of them is waited for, so no socket outlives the line
	var addr netip.Addr
	for range publicAddrURLs {
		if a := <-found; a.IsValid() && !addr.IsValid() {
			addr = a
			cancel()
		}
	}
	return addr
}

func fetchAddr(ctx context.Context, client *http.Client, url string) netip.Addr {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return netip.Addr{}
	}
	resp, err := client.Do(req)
	if err != nil {
		return netip.Addr{}
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return netip.Addr{}
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, 4096))
	if err != nil {
		return netip.Addr{}
	}
	return parsePublicAddr(string(body))
}

// parsePublicAddr reads a bare address or Cloudflare's key=value page.
func parsePublicAddr(body string) netip.Addr {
	s := strings.TrimSpace(body)
	for _, line := range strings.Split(body, "\n") {
		if v, ok := strings.CutPrefix(strings.TrimSpace(line), "ip="); ok {
			s = v
		}
	}
	a, err := netip.ParseAddr(s)
	if err != nil || !a.Is4() || !a.IsGlobalUnicast() || a.IsPrivate() || sharedRange.Contains(a) {
		return netip.Addr{}
	}
	return a
}

// lookupOver asks the line's own resolvers first, then well-known ones.
func lookupOver(ctx context.Context, dial lineDial, dns []netip.Addr, host string) ([]netip.Addr, error) {
	var last error = &net.DNSError{Err: "no resolver", Name: host}
	for _, server := range dns {
		r := &net.Resolver{PreferGo: true, Dial: func(ctx context.Context, network, _ string) (net.Conn, error) {
			return dial(ctx, strings.TrimSuffix(network, "4")+"4", net.JoinHostPort(server.String(), "53"))
		}}
		lctx, cancel := context.WithTimeout(ctx, lineDNSWait)
		// The trailing dot keeps the box's search domains out of it.
		addrs, err := r.LookupNetIP(lctx, "ip4", host+".")
		cancel()
		if err == nil && len(addrs) > 0 {
			for i := range addrs {
				addrs[i] = addrs[i].Unmap()
			}
			return addrs, nil
		}
		last = err
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
	}
	return nil, last
}
