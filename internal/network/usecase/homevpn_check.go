package usecase

import (
	"context"
	"errors"
	"net/netip"
	"sync"
	"time"

	homevpn "github.com/nasnet-community/nasnet-panel-linux/internal/homevpn/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/network/system"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/logger"
)

// publicIPWork leaves time to give everything back within the limit.
const publicIPWork = homevpn.PublicIPCheckLimit - 3*time.Second

// CheckPublicIP finds out if phones can come in over a line. It works before the
// router is set up and leaves nothing behind, on the modem either.
func (u *networkUsecase) CheckPublicIP(ctx context.Context, q homevpn.PublicIPQuestion) (homevpn.PublicIPCheck, error) {
	var res homevpn.PublicIPCheck
	wctx, cancel := context.WithTimeout(ctx, publicIPWork)
	defer cancel()
	outside := q.Outside
	if !q.Call {
		outside = 0 // the second line is only for calling
	}
	err := u.useLines(wctx, q.Line, outside, func(ctx context.Context, home, out *openedLine) (err error) {
		res, err = u.checkHomeLine(ctx, home, out, q)
		return err
	})
	return res, err
}

func (u *networkUsecase) checkHomeLine(ctx context.Context, home, out *openedLine, q homevpn.PublicIPQuestion) (homevpn.PublicIPCheck, error) {
	port := uint16(q.Port)
	res := homevpn.PublicIPCheck{LineAddress: home.addr.Addr().String(), Shared: homevpn.SharedUnknown,
		Forward: forwardTo(home, q.Port)}
	if home.path.Gateway.IsValid() {
		res.Gateway = home.path.Gateway.String()
	}
	if home.key != "" {
		door := port
		if !q.Call {
			door = 0
		}
		defer u.openDoor(ctx, home.key, door)()
	}

	var modem system.PortMapCheck
	var seen netip.Addr
	var wg sync.WaitGroup
	wg.Go(func() { modem = u.askModem(ctx, home, port) })
	wg.Go(func() { seen = u.outsideOf(ctx, home) })
	wg.Wait()
	if err := ctx.Err(); err != nil {
		return res, err
	}
	said := modem.OutsideIP
	switch {
	case modem.Reason == system.PortMapReasonDirect:
		said = home.addr.Addr()
		res.OutsideFrom = homevpn.FromLine
	case said.IsValid():
		res.OutsideFrom = homevpn.FromModem
	case seen.IsValid():
		said, res.OutsideFrom = seen, homevpn.FromLookup
	}
	if said.IsValid() {
		res.OutsideAddress = said.String()
	}
	if home.key != "" && seen.IsValid() {
		u.keepOutside(home.key, seen)
	}
	res.Modem = modemCheck(modem)
	res.Result, res.Reason = publicIPResult(modem.Reason)

	target := seen
	if !target.IsValid() && publicV4(said) {
		target = said
	}
	wg.Go(func() { res.Shared = u.sharedBy(ctx, home, modem, seen) })
	// A port the modem can open isn't open yet, so nobody would get through
	closed := res.Result == homevpn.PublicIPModemOpens && modem.Port.State != system.PortMapPortOurs
	if q.Call && !closed && res.Result != homevpn.PublicIPDirect {
		wg.Go(func() { res.Call = u.callOver(ctx, home, out, target, port) })
	}
	wg.Wait()
	if err := ctx.Err(); errors.Is(err, context.Canceled) {
		return res, err // running out of time only costs the extras
	}
	switch res.Call {
	case homevpn.CallOK:
		res.Called, res.Result, res.Reason = true, homevpn.PublicIPReached, ""
	case homevpn.CallFailed:
		res.Called = true
		if res.Result != homevpn.PublicIPNone { // that explains more than a missed call
			res.Result, res.Reason = homevpn.PublicIPNotReached, ""
		}
	}
	return res, nil
}

func (u *networkUsecase) callOver(ctx context.Context, home, out *openedLine, target netip.Addr, port uint16) homevpn.CallResult {
	from := u.vpnCaller(ctx)
	if from == nil && out != nil {
		from = u.lineCaller(out)
	}
	switch {
	case from == nil || !u.elsewhere(ctx, from, target):
		return homevpn.CallNoOutsideLine
	case !target.IsValid():
		return homevpn.CallNoAddress
	case u.holdsAddr(ctx, target):
		return ""
	}
	return u.callHome(ctx, home, from, netip.AddrPortFrom(target, port))
}

// askModem asks if the modem would open the port. Trouble on our side counts as
// no answer: then somebody opens it by hand.
func (u *networkUsecase) askModem(ctx context.Context, home *openedLine, port uint16) system.PortMapCheck {
	c, err := system.CheckPortMap(ctx, u.portMapper(), home.modemWAN(), "tcp", port)
	if err != nil {
		if ctx.Err() == nil {
			logger.GetLogger().WithError(err).Warnf("[PortMap] could not ask the modem on %s", home.path.IfName)
		}
		c.Reason, c.Port.State = system.PortMapReasonNoAnswer, system.PortMapPortUnknown
	}
	if c.Reason == system.PortMapReasonPortTaken && home.key != "" {
		// NAT-PMP can't name who has it, and it may be us
		if h, _, ok := u.heldPort(u.portMapStateFor(home.key), homePortKey(port)); ok && h.lease.External.Port() == port {
			c.Reason, c.CanOpen, c.Port.State = system.PortMapReasonOK, true, system.PortMapPortOurs
		}
	}
	return c
}

func modemCheck(c system.PortMapCheck) homevpn.ModemCheck {
	m := homevpn.ModemCheck{Answered: c.UPnP || c.PMP || c.PCP || c.Reason == system.PortMapReasonRefused,
		Name: c.Model, Port: homevpn.PortOnModem(c.Port.State)}
	switch {
	case c.UPnP:
		m.Protocol = "upnp"
	case c.PMP:
		m.Protocol = "natpmp"
	case c.PCP:
		m.Protocol = "pcp"
	}
	if c.Port.State == system.PortMapPortTaken && c.Port.Client.IsValid() {
		m.TakenBy = c.Port.Client.String()
	}
	return m
}

func publicIPResult(reason string) (homevpn.PublicIPResult, homevpn.ForwardReason) {
	switch reason {
	case system.PortMapReasonDirect:
		return homevpn.PublicIPDirect, ""
	case system.PortMapReasonOK, system.PortMapReasonPermanentOnly:
		return homevpn.PublicIPModemOpens, ""
	case system.PortMapReasonNotPublic:
		return homevpn.PublicIPNone, ""
	}
	return homevpn.PublicIPForwardNeeded, forwardReason(reason)
}

// sharedBy collects the signs that a provider gives one address to many homes.
// The modem's word counts, a silent one leaves only guesses.
func (u *networkUsecase) sharedBy(ctx context.Context, home *openedLine, modem system.PortMapCheck, seen netip.Addr) homevpn.Shared {
	said := modem.OutsideIP
	if modem.Reason == system.PortMapReasonDirect {
		said = home.addr.Addr()
	}
	switch {
	case modem.Reason == system.PortMapReasonNotPublic:
		return homevpn.SharedYes
	case publicV4(said):
		if seen.IsValid() && seen != said {
			return homevpn.SharedLikely // somebody else speaks for this home
		}
		return homevpn.SharedNo
	case !seen.IsValid():
		return homevpn.SharedUnknown
	}
	var wg sync.WaitGroup
	var holds homevpn.Shared
	var again netip.Addr
	wg.Go(func() { holds = whoHolds(ctx, u.hopOver(home), home.addr, home.path.Gateway, seen) })
	wg.Go(func() { again = u.outsideOf(ctx, home) })
	wg.Wait()
	if again.IsValid() && again != seen {
		return homevpn.SharedLikely
	}
	return holds
}
