package usecase

import (
	"context"
	"errors"
	"fmt"
	"net/netip"
	"path/filepath"
	"time"

	homevpn "github.com/nasnet-community/nasnet-panel-linux/internal/homevpn/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/network/system"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/geoip"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/logger"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/nasnetapi"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/nft"
)

// rangesCacheFile holds the last accepted fetch, so a restart need not refetch.
const rangesCacheFile = "ir-ranges.json"

func (u *networkUsecase) rangesCachePath() string {
	return filepath.Join(u.Paths.StateDir, rangesCacheFile)
}

// nasnetListTime is enough for a page that gets no answer four times.
const nasnetListTime = 100 * time.Second

// nasnetListPause is how long a refusal keeps the hourly tries away from the API.
const nasnetListPause = 24 * time.Hour

// RefreshDomesticRanges installs the upstream list if it passes the retention
// floor. The build's own list underneath means upstream only adds freshness.
func (u *networkUsecase) RefreshDomesticRanges(ctx context.Context) error {
	u.domesticList.fetchMu.Lock()
	defer u.domesticList.fetchMu.Unlock()
	err := u.fetchDomesticRanges(ctx)
	if err == nil {
		u.domesticList.good()
	}
	return err
}

func (u *networkUsecase) fetchDomesticRanges(ctx context.Context) error {
	// Compare against what is live, the build's own included: that is what we replace.
	if _, err := u.domesticSets(ctx); err != nil {
		return err
	}
	u.setsMu.Lock()
	current := u.listRanges
	u.setsMu.Unlock()

	fresh, source, err := u.downloadRanges(ctx, current)
	if err != nil {
		return err
	}
	now := u.domesticList.clock()
	if err := geoip.SaveCachedRanges(u.rangesCachePath(), &geoip.CachedRanges{
		FirstAt: u.firstListAt(now), FetchedAt: now, Source: source, V4: fresh,
	}); err != nil {
		return fmt.Errorf("save domestic ranges: %w", err)
	}

	return u.renewDomesticSets(ctx)
}

// downloadRanges asks NasNet, and GitHub when that gives no good list. Both only
// through RangesClient, so without the VPN neither is reached.
func (u *networkUsecase) downloadRanges(ctx context.Context, current int) ([]string, string, error) {
	fresh, nasnetErr := u.rangesFromNasNet(ctx, current)
	if nasnetErr == nil {
		return fresh, nasnetapi.AddressesURL, nil
	}
	if !errors.Is(nasnetErr, nasnetapi.ErrNoSecret) && !errors.Is(nasnetErr, errNasNetListPause) {
		logger.GetLogger().WithError(nasnetErr).Warn("[Router] no domestic list from NasNet, trying GitHub")
	}

	url := u.RangesURL
	if url == "" {
		url = geoip.DefaultRangesURL
	}
	fresh, err := geoip.FetchCIDRs(ctx, u.RangesClient, url)
	if err == nil {
		err = geoip.AcceptRefresh(len(fresh), current)
	}
	return fresh, url, err
}

var errNasNetListPause = errors.New("NasNet refused the list a short while ago")

func (u *networkUsecase) rangesFromNasNet(ctx context.Context, current int) ([]string, error) {
	id, err := u.nasnetDeviceID()
	if err != nil {
		return nil, err
	}
	if u.RangesClient == nil || u.RangesClient.Transport == nil {
		return nil, errors.New("no way through the VPN") // never by the default route
	}
	if time.Now().Before(u.domesticList.nasnetAfter) {
		return nil, errNasNetListPause
	}
	ctx, cancel := context.WithTimeout(ctx, nasnetListTime)
	defer cancel()
	lines, err := nasnetapi.New(u.RangesClient.Transport).Addresses(ctx, id)
	var fresh []string
	if err == nil {
		fresh, err = geoip.CheckRanges(lines)
	}
	if err == nil {
		err = geoip.AcceptRefresh(len(fresh), current)
	}
	// An API that wasn't reached may be back in an hour. One that answered won't
	// say anything else that soon.
	var refused *nasnetapi.APIError
	if errors.As(err, &refused) || errors.Is(err, nasnetapi.ErrBadReply) || errors.Is(err, geoip.ErrBadList) {
		u.domesticList.nasnetAfter = time.Now().Add(nasnetListPause)
	}
	return fresh, err
}

// renewDomesticSets has the next build pick up what changed, and applies it.
func (u *networkUsecase) renewDomesticSets(ctx context.Context) error {
	u.forgetDomesticSets()
	return u.withDomesticSets(ctx, func() error { return nil })
}

func (u *networkUsecase) forgetDomesticSets() {
	u.setsMu.Lock()
	defer u.setsMu.Unlock()
	u.setsBuilt = false
}

// withDomesticSets waits for a health check or a change in progress, or its rules
// and these could undo each other.
func (u *networkUsecase) withDomesticSets(ctx context.Context, store func() error) error {
	// One at a time, or the older sets could land last
	u.domesticList.applyMu.Lock()
	defer u.domesticList.applyMu.Unlock()
	err := whenFree(ctx, func() error {
		unlock, err := u.lockHealthNetwork()
		if err != nil {
			return err
		}
		defer unlock()
		if err := store(); err != nil {
			return err
		}
		u.forgetDomesticSets()
		return u.reapplyDomesticSets(context.WithoutCancel(ctx))
	})
	if errors.Is(err, system.ErrNetworkBusy) {
		return homevpn.ErrNetworkBusy
	}
	return err
}

// IsDomesticAddr checks addr against the ranges the LAN split uses, so the
// box's own dials can follow the same split.
func (u *networkUsecase) IsDomesticAddr(ctx context.Context, addr netip.Addr) bool {
	addr = addr.Unmap()
	for _, p := range u.DomesticPrefixes(ctx) {
		if p.Contains(addr) {
			return true
		}
	}
	return false
}

// DomesticPrefixes is that list itself, for Xray's rules. Don't change it.
func (u *networkUsecase) DomesticPrefixes(ctx context.Context) []netip.Prefix {
	if _, err := u.domesticSets(ctx); err != nil {
		return nil
	}
	u.setsMu.Lock()
	defer u.setsMu.Unlock()
	return u.domesticPrefixes
}

// parseDomesticPrefixes keeps the geoip sets in a form Go can look up.
func parseDomesticPrefixes(sets []nft.Set) []netip.Prefix {
	var out []netip.Prefix
	for _, s := range sets {
		if s.Name != DomesticSetV4 && s.Name != DomesticSetV6 {
			continue
		}
		for _, e := range s.Elements {
			if p, err := netip.ParsePrefix(e); err == nil {
				out = append(out, p.Masked())
			} else if a, err := netip.ParseAddr(e); err == nil {
				out = append(out, netip.PrefixFrom(a, a.BitLen()))
			}
		}
	}
	return out
}

// Pushes fresh sets into the table. Nothing references them with no LAN.
func (u *networkUsecase) reapplyDomesticSets(ctx context.Context) error {
	lan := u.lanConfig(ctx)
	if lan == nil || !lan.Enabled {
		return nil
	}
	uplinks, err := u.uplinks(ctx)
	if err != nil {
		return err
	}
	sets, err := u.domesticSets(ctx)
	if err != nil {
		return err
	}
	return ApplyLANNftState(ctx, u.Nft, lan, uplinks, sets, u.vpnRouteState(ctx))
}

func (u *networkUsecase) emitRangesWarning(err error) {
	u.emit("wan.lease_warning", map[string]any{
		"rule": "geoip", "level": "warn",
		"message": "could not refresh the domestic address list: " + err.Error(),
	})
}
