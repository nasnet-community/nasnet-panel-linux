package usecase

import (
	"context"
	"net/netip"
	"time"

	"github.com/nasnet-community/nasnet-panel-linux/pkg/events"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/logger"
)

// Shortened in tests.
var (
	// How often the internet is asked for our address.
	homeLookEvery = 10 * time.Minute
	// Between two looks at what the line itself has, and after a doubt.
	homeLookAgain = time.Minute
	// A new address has to be there twice, this far apart.
	homeLookTwice = 10 * time.Second
)

// WatchHomeAddress tells about a new public address after two equal answers: once,
// or again until changed got through. No answer changes nothing. With no address
// known it looks only while the VPN server is on.
func (u *networkUsecase) WatchHomeAddress(ctx context.Context, known func() netip.Addr, changed func(ctx context.Context, now netip.Addr) error) {
	var sub events.Subscriber
	if u.EventBus != nil {
		sub = u.EventBus.SubscribeFiltered("home-address", func(e events.Event) bool {
			return e.Type == events.EventWANUp || e.Type == events.EventWANGatewayChanged || e.Type == events.EventPortMapOutsideChanged
		})
		defer u.EventBus.Unsubscribe("home-address")
	}
	t := time.NewTicker(homeLookAgain)
	defer t.Stop()
	var told, own netip.Addr
	var next time.Time
	for {
		was := known()
		if !was.IsValid() {
			told = netip.Addr{} // nobody has the one we told, so it is news again
		}
		if a := u.ownHomeAddr(ctx); a.IsValid() && a != own {
			own, next = a, time.Time{} // the modem gave us another one, or it is another modem
		}
		if (was.IsValid() || u.vpnServerOn(ctx)) && !time.Now().Before(next) {
			next = time.Now().Add(homeLookEvery)
			now, sure := u.lookForChange(ctx, was)
			switch {
			case ctx.Err() != nil:
				return
			case !sure:
				next = time.Now().Add(homeLookAgain)
			case now == was:
				told = netip.Addr{} // it came back, so the other one would be news again
			case now != told:
				if changed(ctx, now) != nil {
					next = time.Now().Add(homeLookAgain)
				} else {
					told = now
				}
			}
		}
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		case _, ok := <-sub:
			if !ok {
				sub = nil
				continue
			}
			next = time.Time{}
		}
	}
}

func (u *networkUsecase) vpnServerOn(ctx context.Context) bool {
	if u.HomeVPNState == nil {
		return false
	}
	now, err := u.HomeVPNState.Answers(ctx)
	return err == nil && now != nil && now.On
}

// lookForChange asks until two answers in a row agree. sure is false when there
// was no answer or they didn't.
func (u *networkUsecase) lookForChange(ctx context.Context, was netip.Addr) (now netip.Addr, sure bool) {
	first := u.homeAddrNow(ctx, was)
	if !first.IsValid() || first == was {
		return first, first.IsValid()
	}
	if pause(ctx, homeLookTwice) != nil {
		return netip.Addr{}, false
	}
	second := u.homeAddrNow(ctx, was)
	if second != first {
		return netip.Addr{}, false
	}
	logger.GetLogger().Info("[Lines] the home internet line has a new public address")
	return second, true
}

// homeAddrNow is one fresh answer: the line's own address, what the internet
// sees, or the modem's word when that is all there is. While anybody still says
// was, nothing has changed.
func (u *networkUsecase) homeAddrNow(ctx context.Context, was netip.Addr) netip.Addr {
	up, err := u.pickUplink(ctx, nil, 0)
	if err != nil {
		return netip.Addr{}
	}
	l := u.setUpLine(ctx, up)
	if publicV4(l.addr.Addr()) {
		return l.addr.Addr()
	}
	if !l.addr.IsValid() {
		return netip.Addr{}
	}
	seen := u.outsideOf(ctx, l)
	if seen.IsValid() {
		u.keepOutside(l.key, seen)
	}
	if seen.IsValid() && seen == was {
		return seen
	}
	if said := u.modemSays(ctx, l); !seen.IsValid() || (said.IsValid() && said == was) {
		return said
	}
	return seen
}

// modemSays asks a modem that answered before for its outside address.
func (u *networkUsecase) modemSays(ctx context.Context, l *openedLine) netip.Addr {
	u.pmMu.Lock()
	st := u.pmState[l.key]
	if st == nil || !st.probed || !st.probe.Any() || st.wan.Gateway != l.path.Gateway {
		u.pmMu.Unlock()
		return netip.Addr{}
	}
	probe := st.probe
	u.pmMu.Unlock()
	ctx, cancel := context.WithTimeout(ctx, portMapOpTimeout)
	defer cancel()
	a, _, err := u.portMapper().Outside(ctx, l.modemWAN(), probe)
	if err != nil || !publicV4(a) {
		return netip.Addr{}
	}
	return a
}

// ownHomeAddr is the line's own address on the modem's side.
func (u *networkUsecase) ownHomeAddr(ctx context.Context) netip.Addr {
	up, err := u.pickUplink(ctx, nil, 0)
	if err != nil {
		return netip.Addr{}
	}
	return u.setUpLine(ctx, up).addr.Addr()
}
