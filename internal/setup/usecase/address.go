package usecase

import (
	"context"
	"io"
	"net"
	"net/http"
	"net/netip"
	"slices"
	"strings"
	"sync"
	"time"

	settingDomain "github.com/nasnet-community/nasnet-panel-linux/internal/setting/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/setup/domain"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/geoip"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/logger"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/publicaddr"
	"golang.org/x/net/publicsuffix"
)

// lookupURLs are the services the installer asks too.
var lookupURLs = []string{"https://api.ipify.org", "https://ifconfig.me/ip"}

const (
	lookupEvery   = 12 * time.Hour
	lookupRetry   = 10 * time.Minute
	lookupTimeout = 6 * time.Second
	resolveWait   = 6 * time.Second
)

type AddressDeps struct {
	Settings settingDomain.SettingRepository
	Router   bool
	BaseURL  string
	// Client must go out the way people come in, and never through a proxy.
	Client  func() *http.Client
	Local   func(v6 bool) netip.Addr
	Addrs   func() []netip.Addr
	Resolve func(ctx context.Context, host string) ([]netip.Addr, error)
	// Fresh asks a resolver outside this server, past /etc/hosts and caches.
	Fresh   func(ctx context.Context, host string) (netip.Addr, error)
	Proxied func(netip.Addr) bool
}

// AddressService knows where people reach this server.
type AddressService struct {
	d      AddressDeps
	urls   []string
	lookMu sync.Mutex
}

func NewAddressService(d AddressDeps) *AddressService {
	if d.Client == nil {
		d.Client = func() *http.Client { return http.DefaultClient }
	}
	if d.Local == nil {
		d.Local = publicaddr.FindLocal
	}
	if d.Addrs == nil {
		d.Addrs = publicaddr.LocalAddrs
	}
	if d.Resolve == nil {
		d.Resolve = func(ctx context.Context, host string) ([]netip.Addr, error) {
			return net.DefaultResolver.LookupNetIP(ctx, "ip", host+".")
		}
	}
	if d.Proxied == nil {
		d.Proxied = proxyRanges()
	}
	return &AddressService{d: d, urls: lookupURLs}
}

// Source is what every link maker asks; see pkg/publicaddr.
func (a *AddressService) Source() *publicaddr.Source {
	return &publicaddr.Source{
		Router:  a.d.Router,
		Setting: func() string { return a.value(context.Background(), settingDomain.PublicAddressKey) },
		Lookup:  func() string { return a.value(context.Background(), settingDomain.AddressLookupKey) },
		Local:   publicaddr.LocalV4(),
		BaseURL: a.d.BaseURL,
	}
}

func (a *AddressService) value(ctx context.Context, key string) string {
	row, err := a.d.Settings.GetByKey(ctx, key)
	if err != nil {
		return ""
	}
	return strings.TrimSpace(row.Value)
}

// Run keeps the looked-up address current on a server that can't see its own.
func (a *AddressService) Run(ctx context.Context) {
	for {
		wait := lookupEvery
		if !a.d.Local(false).IsValid() {
			if _, err := a.lookup(ctx); err != nil {
				logger.GetLogger().WithError(err).Info("[Setup] This server's public address couldn't be looked up")
				wait = lookupRetry
			}
		}
		select {
		case <-ctx.Done():
			return
		case <-time.After(wait):
		}
	}
}

// lookup asks an outside service and saves the answer.
func (a *AddressService) lookup(ctx context.Context) (netip.Addr, error) {
	a.lookMu.Lock()
	defer a.lookMu.Unlock()
	var last error
	for _, u := range a.urls {
		ip, err := a.ask(ctx, u)
		if err != nil {
			last = err
			continue
		}
		if a.value(ctx, settingDomain.AddressLookupKey) != ip.String() {
			row := settingDomain.SetupSetting(settingDomain.AddressLookupKey, ip.String())
			if err := a.d.Settings.UpdateMany(ctx, []*settingDomain.Setting{row}); err != nil {
				return ip, err
			}
		}
		return ip, nil
	}
	return netip.Addr{}, last
}

// direct drops a proxy the client got from HTTPS_PROXY.
func direct(c *http.Client) *http.Client {
	rt := c.Transport
	if rt == nil {
		rt = http.DefaultTransport
	}
	t, ok := rt.(*http.Transport)
	if !ok || t.Proxy == nil {
		return c
	}
	t = t.Clone()
	t.Proxy, t.DisableKeepAlives = nil, true
	return &http.Client{Transport: t, Timeout: c.Timeout}
}

func (a *AddressService) ask(ctx context.Context, url string) (netip.Addr, error) {
	ctx, cancel := context.WithTimeout(ctx, lookupTimeout)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return netip.Addr{}, err
	}
	// ifconfig.me sends a web page to anything that looks like a browser.
	req.Header.Set("User-Agent", "curl/8")
	resp, err := direct(a.d.Client()).Do(req)
	if err != nil {
		return netip.Addr{}, err
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(io.LimitReader(resp.Body, 64))
	if err != nil {
		return netip.Addr{}, err
	}
	ip, err := netip.ParseAddr(strings.TrimSpace(string(body)))
	if err != nil {
		return netip.Addr{}, err
	}
	if !ip.Is4() || !publicaddr.IsPublic(ip) {
		return netip.Addr{}, &net.AddrError{Err: "not a public IPv4 address", Addr: ip.String()}
	}
	return ip, nil
}

// Address finds this server's own address and what links use now.
func (a *AddressService) Address(ctx context.Context) domain.Address {
	out := domain.Address{Source: domain.SourceInterface}
	if saved := publicaddr.Clean(a.value(ctx, settingDomain.PublicAddressKey)); saved != "" {
		out.Saved, out.SavedKind = saved, domain.KindDomain
		if _, err := netip.ParseAddr(saved); err == nil {
			out.SavedKind = domain.KindIP
		}
	}
	if v6 := a.d.Local(true); v6.IsValid() {
		out.IPv6 = v6.String()
	}
	if ip := a.d.Local(false); ip.IsValid() {
		out.IP = ip.String()
		return out
	}
	if ip, err := a.lookup(ctx); err == nil {
		out.IP, out.Source = ip.String(), domain.SourceLookup
		return out
	}
	if v := a.value(ctx, settingDomain.AddressLookupKey); v != "" {
		out.IP, out.Source = v, domain.SourceLookup
		return out
	}
	if out.SavedKind == domain.KindIP {
		out.IP, out.Source = out.Saved, domain.SourceSetting
		return out
	}
	// Nothing public to be found: the address on the local network is still
	// better than an empty box.
	for _, ip := range a.d.Addrs() {
		if ip.Is4() && ip.IsPrivate() {
			out.IP = ip.String()
			break
		}
	}
	return out
}

// CheckDomain says where name leads and which record would bring it here.
func (a *AddressService) CheckDomain(ctx context.Context, name string) domain.DomainCheck {
	return a.checkDomain(ctx, name, a.Address(ctx))
}

func (a *AddressService) checkDomain(ctx context.Context, name string, here domain.Address) domain.DomainCheck {
	name = strings.TrimSuffix(strings.ToLower(strings.TrimSpace(name)), ".")
	out := domain.DomainCheck{Domain: name, State: domain.DomainInvalid, Addresses: []string{}}
	if !publicaddr.IsPublicName(name) {
		return out
	}
	zone, err := publicsuffix.EffectiveTLDPlusOne(name)
	if err != nil {
		return out
	}
	out.Record = domain.DNSRecord{Type: "A", Name: "@", Value: here.IP}
	if here.IP == "" && here.IPv6 != "" {
		out.Record.Type, out.Record.Value = "AAAA", here.IPv6
	}
	if sub := strings.TrimSuffix(strings.TrimSuffix(name, zone), "."); sub != "" {
		out.Record.Name = sub
	}

	ips := a.resolve(ctx, name)
	if len(ips) == 0 {
		out.State = domain.DomainNotFound
		return out
	}
	mine := a.d.Addrs()
	for _, s := range []string{here.IP, here.IPv6} {
		if ip, err := netip.ParseAddr(s); err == nil {
			mine = append(mine, ip)
		}
	}
	out.State = domain.DomainHere
	for _, ip := range ips {
		out.Addresses = append(out.Addresses, ip.String())
		switch {
		// A private address of ours is no use to a phone outside.
		case slices.Contains(mine, ip) && (publicaddr.IsPublic(ip) || ip.String() == here.IP):
		case a.d.Proxied(ip):
			out.State = domain.DomainProxied
		case out.State == domain.DomainHere:
			// One address that leads away is enough to lose people.
			out.State = domain.DomainElsewhere
		}
	}
	return out
}

func (a *AddressService) resolve(ctx context.Context, name string) []netip.Addr {
	ctx, cancel := context.WithTimeout(ctx, resolveWait)
	defer cancel()
	var out []netip.Addr
	ips, err := a.d.Resolve(ctx, name)
	if err == nil {
		for _, ip := range ips {
			if ip = ip.Unmap(); !slices.Contains(out, ip) {
				out = append(out, ip)
			}
		}
	}
	// /etc/hosts often maps the server's own name to 127.0.1.1.
	if a.d.Fresh != nil && !slices.ContainsFunc(out, publicaddr.IsPublic) {
		if ip, err := a.d.Fresh(ctx, name); err == nil && ip.IsValid() {
			return []netip.Addr{ip.Unmap()}
		}
	}
	return out
}

// proxyRanges tells a proxy in front of a domain by the geo file the panel
// ships. Builds without it, or without that list, never say "proxied".
func proxyRanges() func(netip.Addr) bool {
	load := sync.OnceValue(func() []netip.Prefix {
		set, err := geoip.EmbeddedCIDRSet("cloudflare")
		if err != nil {
			return nil
		}
		var out []netip.Prefix
		for _, s := range append(set.V4, set.V6...) {
			if p, err := netip.ParsePrefix(s); err == nil {
				out = append(out, p)
			}
		}
		return out
	})
	return func(ip netip.Addr) bool {
		return slices.ContainsFunc(load(), func(p netip.Prefix) bool { return p.Contains(ip) })
	}
}
