package usecase

import (
	"context"
	"errors"
	"time"

	"github.com/nasnet-community/nasnet-panel-linux/internal/network/domain"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/logger"
)

// How often a VPN that stopped answering is set up again from scratch.
const vpnReconnectEvery = 2 * time.Minute

// A retry can wait for lookups over a line that is barely there.
const vpnRetryWait = time.Minute

// ErrNoVPNOn maps to a 409: there is nothing to try again.
var ErrNoVPNOn = errors.New("no VPN is turned on")

// VPNRetryView is when the panel tries a dead VPN again by itself.
type VPNRetryView struct {
	NextTryUnix  int64 `json:"next_try_unix"`
	EverySeconds int   `json:"every_seconds"`
}

// reconnectIfDue starts a silent single-server VPN over every two minutes. One
// with several servers moves to the next instead. The caller holds the network
// lock.
func (u *networkUsecase) reconnectIfDue(ctx context.Context, t tunnel) {
	now := time.Now()
	u.healthMu.Lock()
	u.ensureHealthMaps()
	since, seen := u.reconnectSince[t.IfName]
	up, measured := u.lastEffective[u.lastTransport[t.IfName]]
	if !seen || (measured && !up) {
		// Over a dead line every try is lost.
		u.reconnectSince[t.IfName] = now
		u.healthMu.Unlock()
		return
	}
	due := now.Sub(since) >= vpnReconnectEvery
	if due {
		u.reconnectSince[t.IfName] = now
	}
	u.healthMu.Unlock()
	if due {
		if err := u.reconnect(ctx, t); err != nil {
			logger.GetLogger().WithError(err).WithField("vpn", t.Profile.Name).Warn("[Network] could not reconnect")
		}
	}
}

func (u *networkUsecase) forgetReconnect(ifName string) {
	u.healthMu.Lock()
	defer u.healthMu.Unlock()
	delete(u.reconnectSince, ifName)
}

// reconnect writes the tunnel's config again, which makes WireGuard shake hands
// at once. It stays on the line it was given.
func (u *networkUsecase) reconnect(ctx context.Context, t tunnel) error {
	uplinks, err := u.uplinks(ctx)
	if err != nil {
		return err
	}
	u.healthMu.Lock()
	u.ensureHealthMaps()
	line := u.lastTransport[t.IfName]
	delete(u.tunnelLastResolve, t.IfName)
	u.healthMu.Unlock()
	var via Uplink
	for _, up := range uplinks {
		if up.IfName == line {
			via = up
		}
	}
	if via.UplinkIndex == 0 {
		return nil // its line is out, and any other mark would stick
	}
	u.reresolveEndpoint(ctx, t)
	if err := u.ensurePinnedEndpoint(ctx, t); err != nil {
		return err
	}
	apply, err := wgApplyConfig(t.Config, transportMark(via))
	if err != nil {
		return err
	}
	return u.wg().Ensure(ctx, t.IfName, apply)
}

// RetryVPN tries what is down again now and starts the count over. It returns
// before the VPN answers.
func (u *networkUsecase) RetryVPN(ctx context.Context) (*VPNRetryView, error) {
	getting := u.gettingNasNet(ctx)
	if getting {
		if _, err := u.ClaimNasNetVPN(ctx); err != nil {
			return nil, err
		}
	}
	paths, err := u.readPaths(ctx, time.Now())
	if err != nil {
		return nil, err
	}
	if !getting && len(paths.tunnels) == 0 {
		return nil, ErrNoVPNOn
	}
	// One at a time: every click would queue another round of lookups.
	if u.retrying.CompareAndSwap(false, true) {
		go func() {
			defer u.retrying.Store(false)
			ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), vpnRetryWait)
			defer cancel()
			u.retryTunnels(ctx)
		}()
	}
	if retry := u.vpnRetry(ctx, paths.tunnels); retry != nil {
		// The count starts over, whatever is left of the old one.
		retry.NextTryUnix = time.Now().Add(time.Duration(retry.EverySeconds) * time.Second).Unix()
		return retry, nil
	}
	return nil, nil
}

func (u *networkUsecase) retryTunnels(ctx context.Context) {
	unlock, err := u.lockHealthNetwork()
	if err != nil {
		return // a change is being applied, and that sets the tunnels up anyway
	}
	defer unlock()
	paths, err := u.readPaths(ctx, time.Now())
	if err != nil {
		return
	}
	for _, t := range paths.tunnels {
		if t.up() {
			continue
		}
		if len(t.Config.Endpoints) > 0 && !u.shookHands(t.IfName) {
			u.healthMu.Lock()
			u.ensureHealthMaps()
			s := u.serverTries[t.Profile.ID]
			s.since = time.Time{}
			u.serverTries[t.Profile.ID] = s
			u.healthMu.Unlock()
			u.tryNextServer(ctx, t.tunnel)
			continue
		}
		u.healthMu.Lock()
		u.ensureHealthMaps()
		u.reconnectSince[t.IfName] = time.Now()
		u.healthMu.Unlock()
		if err := u.reconnect(ctx, t.tunnel); err != nil {
			logger.GetLogger().WithError(err).WithField("vpn", t.Profile.Name).Warn("[Network] could not reconnect")
		}
	}
}

func (u *networkUsecase) shookHands(ifName string) bool {
	u.healthMu.Lock()
	defer u.healthMu.Unlock()
	return u.tunnelWasUp[ifName]
}

// vpnRetry is the next try the panel makes by itself, nil when none is planned.
func (u *networkUsecase) vpnRetry(ctx context.Context, tunnels []tunnelNow) *VPNRetryView {
	var best *VPNRetryView
	offer := func(next time.Time, every time.Duration) {
		if now := time.Now(); next.Before(now) {
			next = now
		}
		if best == nil || next.Unix() < best.NextTryUnix {
			best = &VPNRetryView{NextTryUnix: next.Unix(), EverySeconds: int(every / time.Second)}
		}
	}
	if u.NasNetRepo != nil {
		st, err := u.NasNetRepo.Get(ctx)
		if err == nil && st.Wanted && st.Status != domain.NasNetReady && st.NextTryAt != nil {
			offer(*st.NextTryAt, nasnetRetryEvery)
		}
	}
	u.healthMu.Lock()
	defer u.healthMu.Unlock()
	u.ensureHealthMaps()
	for _, t := range tunnels {
		if t.up() || u.tunnelWasUp[t.IfName] {
			continue
		}
		if len(t.Config.Endpoints) > 0 {
			if s, ok := u.serverTries[t.Profile.ID]; ok {
				wait := serverPatience
				if s.silent {
					wait = serverPatienceAfterLap
				}
				offer(s.since.Add(wait), wait)
			}
			continue
		}
		if since, ok := u.reconnectSince[t.IfName]; ok {
			offer(since.Add(vpnReconnectEvery), vpnReconnectEvery)
		}
	}
	return best
}
