package usecase

import (
	"context"
	"errors"
	"fmt"
	"net/netip"
	"slices"
	"sync"
	"time"

	homevpn "github.com/nasnet-community/nasnet-panel-linux/internal/homevpn/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/network/domain"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/geoip"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/logger"
)

// DomesticListView is what was added to the domestic list by hand.
type DomesticListView struct {
	Own []domain.DomesticAddr `json:"own"`
	// Failing says that the weekly download keeps failing. The old list stays in use.
	Failing bool `json:"failing"`
}

type domesticListKeeper struct {
	fetchMu     sync.Mutex // one download at a time
	nasnetAfter time.Time  // not before, under fetchMu
	applyMu     sync.Mutex

	mu    sync.Mutex
	fails int // weekly downloads in a row

	now func() time.Time // nil is the router's clock
}

var (
	errListDownload = errors.New("The domestic list couldn't be downloaded. Check the VPN and try again.")
	errListBad      = errors.New("The new domestic list looks wrong, so the old one stays.")
)

// listFailsShown is how many failures in a row the page is told about.
const listFailsShown = 3

// weekly notes how the download without a person went. One who presses the
// button is told right there.
func (k *domesticListKeeper) weekly(err error) {
	if err == nil || errors.Is(err, homevpn.ErrNetworkBusy) {
		k.good()
		return
	}
	k.mu.Lock()
	defer k.mu.Unlock()
	k.fails++
}

func (k *domesticListKeeper) good() {
	k.mu.Lock()
	defer k.mu.Unlock()
	k.fails = 0
}

func (k *domesticListKeeper) clock() time.Time {
	if k.now != nil {
		return k.now()
	}
	return time.Now().In(routerZone())
}

func listTrouble(err error) error {
	if errors.Is(err, homevpn.ErrNetworkBusy) {
		return homevpn.ErrNetworkBusy // it is here, and the next change of the network uses it
	}
	if errors.Is(err, geoip.ErrBadList) {
		return errListBad
	}
	return errListDownload
}

func (u *networkUsecase) DomesticList(ctx context.Context) (*DomesticListView, error) {
	v := &DomesticListView{Own: []domain.DomesticAddr{}}
	if u.DomesticRepo != nil {
		own, err := u.DomesticRepo.List(ctx)
		if err != nil {
			return nil, err
		}
		v.Own = own
	}
	u.domesticList.mu.Lock()
	defer u.domesticList.mu.Unlock()
	v.Failing = u.domesticList.fails >= listFailsShown
	return v, nil
}

// listUpdateTime leaves GitHub 40 seconds when NasNet took all of its own.
const listUpdateTime = nasnetListTime + 40*time.Second

// UpdateDomesticList is the weekly download, now. The weekly one comes at its
// own time all the same.
func (u *networkUsecase) UpdateDomesticList(ctx context.Context) error {
	ctx, cancel := context.WithTimeout(ctx, listUpdateTime)
	defer cancel()
	// Somebody asked, so a refusal from before doesn't count
	u.domesticList.fetchMu.Lock()
	u.domesticList.nasnetAfter = time.Time{}
	u.domesticList.fetchMu.Unlock()
	if err := u.RefreshDomesticRanges(ctx); err != nil {
		logger.GetLogger().WithError(err).Warn("[Router] the domestic list wasn't updated")
		return listTrouble(err)
	}
	return nil
}

func (u *networkUsecase) ownDomestic(ctx context.Context) ([]netip.Prefix, error) {
	if u.DomesticRepo == nil {
		return nil, nil
	}
	rows, err := u.DomesticRepo.List(ctx)
	if err != nil {
		return nil, err
	}
	var out []netip.Prefix
	for _, r := range rows {
		if p := r.Prefix(); p.IsValid() {
			out = append(out, p)
		}
	}
	return out, nil
}

// withOwn joins both without an overlap, which not every nft takes in one go.
func withOwn(list []string, own []netip.Prefix) []string {
	if len(own) == 0 {
		return list
	}
	// Widest first, so what lies inside another one is seen after it
	own = slices.Clone(own)
	slices.SortStableFunc(own, func(a, b netip.Prefix) int { return a.Bits() - b.Bits() })
	var add []netip.Prefix
	for _, p := range own {
		if !slices.ContainsFunc(add, p.Overlaps) {
			add = append(add, p)
		}
	}
	out := make([]string, 0, len(list)+len(add))
	for _, e := range list {
		p, err := netip.ParsePrefix(e)
		if err != nil {
			continue
		}
		if slices.ContainsFunc(add, func(o netip.Prefix) bool { return o.Bits() <= p.Bits() && o.Overlaps(p) }) {
			continue
		}
		add = slices.DeleteFunc(add, p.Overlaps)
		out = append(out, e)
	}
	for _, p := range add {
		out = append(out, p.String())
	}
	return out
}

// SaveDomesticAddr applies at once. It only moves traffic to the home line, so
// it can't cut anybody off.
func (u *networkUsecase) SaveDomesticAddr(ctx context.Context, a domain.DomesticAddr) error {
	if u.DomesticRepo == nil {
		return errors.New("no storage for domestic addresses")
	}
	if err := a.Clean(); err != nil {
		return fmt.Errorf("%w: %w", ErrValidationFailed, err)
	}
	rows, err := u.DomesticRepo.List(ctx)
	if err != nil {
		return err
	}
	if a.ID == 0 && len(rows) >= domain.MaxDomesticAddrs {
		return fmt.Errorf("%w: %w", ErrValidationFailed, fmt.Errorf("The list is full: %d addresses.", domain.MaxDomesticAddrs))
	}
	if u.domesticAlready(ctx, a, rows) {
		return fmt.Errorf("%w: %w", ErrValidationFailed, fmt.Errorf("%s is domestic already.", a.Address))
	}
	for _, ip := range u.neverOverHomeLine(ctx) {
		if a.Prefix().Contains(ip) {
			return fmt.Errorf("%w: %w", ErrValidationFailed,
				fmt.Errorf("%s has %s in it, which has to be reached through the VPN.", a.Address, ip))
		}
	}
	return u.changeOwnDomestic(ctx, func() error { return u.DomesticRepo.Save(ctx, &a) })
}

func (u *networkUsecase) DeleteDomesticAddr(ctx context.Context, id uint) error {
	if u.DomesticRepo == nil {
		return errors.New("no storage for domestic addresses")
	}
	return u.changeOwnDomestic(ctx, func() error { return u.DomesticRepo.Delete(ctx, id) })
}

func (u *networkUsecase) changeOwnDomestic(ctx context.Context, store func() error) error {
	return u.withDomesticSets(ctx, func() error {
		if err := u.noChangeWaiting(); err != nil {
			return err
		}
		return store()
	})
}

// domesticAlready: the list or another entry has all of it. An entry's own old
// range doesn't count, or it couldn't be made smaller.
func (u *networkUsecase) domesticAlready(ctx context.Context, a domain.DomesticAddr, rows []domain.DomesticAddr) bool {
	covers := func(p netip.Prefix) bool {
		return p.IsValid() && p.Bits() <= a.Prefix().Bits() && p.Overlaps(a.Prefix())
	}
	var old netip.Prefix
	for _, r := range rows {
		if r.ID == a.ID {
			old = r.Prefix()
		} else if covers(r.Prefix()) {
			return true
		}
	}
	return slices.ContainsFunc(u.DomesticPrefixes(ctx), func(p netip.Prefix) bool { return p != old && covers(p) })
}

// neverOverHomeLine are the servers for foreign names and the checks of the
// foreign lines. A device that calls one would tell the provider what it asks.
func (u *networkUsecase) neverOverHomeLine(ctx context.Context) []netip.Addr {
	names := slices.Clone(autoForeign[:])
	for _, spec := range u.dnsSettings(ctx).ForeignInUse() {
		if s, err := domain.ParseDNSServer(spec, domain.DNSForeign); err == nil {
			names = append(names, s.Known()...)
		}
	}
	for _, ips := range u.healthConfigSnapshot().probeExemptIPsBySlot() {
		names = append(names, ips...)
	}
	var out []netip.Addr
	for _, n := range names {
		if ip, err := netip.ParseAddr(n); err == nil && !slices.Contains(out, ip) {
			out = append(out, ip)
		}
	}
	slices.SortFunc(out, netip.Addr.Compare)
	return out
}

// overHomeLine is the rule for private addresses in the ruleset, for the trace.
func overHomeLine(ip string, vpn VPNRouteState) bool {
	a, err := netip.ParseAddr(ip)
	if err != nil || !a.Is4() || !a.IsPrivate() {
		return false
	}
	return !slices.ContainsFunc(append([]string{StarlinkDishSubnet}, vpn.Nets...), func(n string) bool { return netip.MustParsePrefix(n).Contains(a) })
}
