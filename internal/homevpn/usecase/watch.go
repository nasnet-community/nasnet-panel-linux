package usecase

import (
	"context"
	"net/netip"
	"regexp"
	"slices"
	"time"

	"github.com/nasnet-community/nasnet-panel-linux/internal/homevpn/domain"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/publicaddr"
)

const (
	// How often what works is looked at again, and what doesn't.
	lookWorking = 6 * time.Hour
	lookBroken  = 10 * time.Minute
)

var numbers = regexp.MustCompile(`\d+`)

// watch keeps what is on true to what is saved.
func (s *Service) watch(ctx context.Context) {
	s.settle(ctx)
	siteAt, leftAt, modemAt := s.d.Now(), s.d.Now(), s.d.Now()
	var updateAt time.Time // the panel may have just been updated
	tick := time.NewTicker(s.waits.look)
	defer tick.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
		}
		s.mu.Lock()
		unsure, half := s.unsure, s.half
		s.mu.Unlock()
		switch {
		case unsure:
			s.settleHeld(ctx)
		case half:
			s.settle(ctx)
		}
		s.sweep(ctx)
		if s.d.Now().Sub(leftAt) >= lookBroken {
			leftAt = s.d.Now()
			s.cleanLeft(ctx)
		}
		sv := s.running()
		if sv == nil {
			continue
		}
		s.lookAtNotice(ctx, *sv)
		line, err := s.p.Lines.HomeLine(ctx)
		if err != nil || !line.Up {
			continue // nothing learned now would be about the VPN server
		}
		if m := sv.Modem; m != nil && m.OpenedBy == domain.OpenedByHand && s.d.Now().Sub(modemAt) >= lookEvery(m.Outside == domain.OutsideReached) {
			modemAt = s.d.Now()
			s.lookAtModem(ctx)
		}
		s.lookOutside(ctx, *sv, line)
		if every := lookEvery(sv.Site != nil && !sv.Site.Silent); sv.Site != nil && s.d.Now().Sub(siteAt) >= every {
			siteAt = s.d.Now()
			s.lookAtSite(ctx, *sv)
		}
		if sv.installed() && !s.d.Now().Before(updateAt) {
			updateAt = s.d.Now().Add(s.updateVPS(ctx))
		}
	}
}

func lookEvery(works bool) time.Duration {
	if works {
		return lookWorking
	}
	return lookBroken
}

// running is the server when it is on and nobody changes it.
func (s *Service) running() *server {
	v := s.now()
	if v.working() || v.Server == nil || v.Server.Off {
		return nil
	}
	return v.Server
}

// settle finishes what a restart cut short: a switch half turned, a modem that
// forgot its port, a server that was to be taken away.
func (s *Service) settle(ctx context.Context) {
	end, err := s.claimLater(ctx)
	if err != nil {
		return
	}
	func() {
		defer end()
		s.settled(guard(func() error { return s.settleSwitch(ctx) }))
	}()
	s.sweep(ctx)
}

// settled notes how it went. A line that is down for a night fails the same way
// every minute, and the log needs that once.
func (s *Service) settled(err error) {
	why := ""
	if err != nil {
		why = numbers.ReplaceAllString(err.Error(), "") // the port a call came from is another one each time
	}
	s.mu.Lock()
	news := why != s.said
	s.half, s.said = err != nil, why
	s.mu.Unlock()
	if news {
		warn(err, "The VPN server isn't on or off as it should be; trying again every minute")
	}
}

func (s *Service) settleSwitch(ctx context.Context) error {
	v := s.now()
	if v.Server == nil {
		return nil
	}
	sv := *v.Server
	if j := v.Job; j != nil && j.Phase != domain.PhaseDone && !j.Again {
		// A change that failed may have left people on the new one.
		if err := s.moveBack(ctx, sv, j.New); err != nil {
			return err
		}
	}
	in, err := s.inboundOf(ctx, sv)
	if err != nil || in == nil {
		return err
	}
	switch {
	case sv.Off && (!in.IsDisabled || sv.TunnelID != 0):
		return s.turnOff(ctx, sv)
	case sv.Off && sv.VPS != nil:
		return s.tellBothOff(ctx, sv) // the power may have gone right before that
	case sv.Off:
		return nil
	case in.IsDisabled || (sv.VPS != nil && sv.TunnelID == 0):
		if err := s.turnBackOn(ctx, sv); err != nil {
			return err
		}
	case sv.VPS != nil:
		for _, id := range []uint{sv.NodeID, s.d.Nodes.LocalNodeID()} {
			warn(s.d.Xray.PushConfigViaAgent(ctx, id), "Can't send the VPN server's config again")
		}
	}
	return s.reopen(ctx, sv)
}

// lookAtModem asks again for a port that was left to be opened by hand: the
// modem may only have been starting up.
func (s *Service) lookAtModem(ctx context.Context) {
	ctx, end, err := s.aside(ctx)
	if err != nil {
		return
	}
	defer end()
	sv := s.now().Server
	if sv == nil || sv.Off {
		return
	}
	if err := guard(func() error { return s.reopen(ctx, *sv) }); ctx.Err() == nil {
		warn(err, "Can't ask the modem again")
	}
}

// lookOutside calls from outside again: while nobody knows, after a failure,
// and now and then.
func (s *Service) lookOutside(ctx context.Context, sv server, line domain.LineStatus) {
	if sv.Modem == nil || !line.VPNUp {
		return
	}
	if at := sv.Modem.CheckedAt; at != nil && sv.Modem.Outside != domain.OutsideUnknown &&
		s.d.Now().Sub(*at) < lookEvery(sv.Modem.Outside == domain.OutsideReached) {
		return
	}
	got, err := s.callFromOutside(ctx, sv)
	if err != nil {
		warn(err, "Can't call the VPN server from outside")
		return
	}
	if got == domain.OutsideUnknown {
		return // what is known stays
	}
	s.noteOutside(ctx, sv.Tag, got)
}

func (m *modem) found(outside domain.Outside, at time.Time) {
	if m == nil {
		return
	}
	if m.Outside = outside; outside != domain.OutsideUnknown {
		m.CheckedAt = &at
	}
}

func (s *Service) noteOutside(ctx context.Context, tag string, outside domain.Outside) {
	warn(s.saveServer(ctx, func(v *server) {
		if v.Tag == tag {
			v.Modem.found(outside, s.d.Now().UTC())
		}
	}), "Can't note how the port is from outside")
}

// lookAtNotice ends the notice about a new address once somebody pointed the own
// name here again, or everybody with an old code is gone.
func (s *Service) lookAtNotice(ctx context.Context, sv server) {
	if sv.Changed == nil || (sv.Domain != "" && !s.leadsHere(ctx, sv)) {
		return
	}
	end, _, err := s.claimNow()
	if err != nil {
		return // it may be the address that changes: at the next look
	}
	defer end()
	if now := s.now().Server; now == nil || !now.same(sv) || now.Changed == nil || now.Home != sv.Home || now.Domain != sv.Domain {
		return // the notice is about something else by now
	}
	if sv.Domain != "" {
		warn(s.saveServer(ctx, func(v *server) { v.Changed = nil }), "Can't note that the name leads here again")
		return
	}
	everybody, err := s.peopleOn(ctx, sv)
	if err != nil {
		return
	}
	gone := func(id uint) bool { return !slices.Contains(everybody, id) }
	if slices.ContainsFunc(s.now().NewCodes, func(id uint) bool { return !gone(id) }) {
		return
	}
	warn(s.save(ctx, func(v *saved) {
		v.NewCodes = slices.DeleteFunc(v.NewCodes, gone)
		v.codesSettled()
	}), "Can't note that everybody has a new code")
}

// knownAddress is what this home's public address was. Zero while nobody cares.
func (s *Service) knownAddress() netip.Addr {
	v := s.now()
	if v.Server == nil || v.Server.Off {
		return netip.Addr{}
	}
	ip, _ := addrOf(v.Server.Home)
	return ip
}

// addressChanged moves the links to a new public address. An error means that
// the old one is still saved: then it is told again.
func (s *Service) addressChanged(ctx context.Context, now netip.Addr) error {
	end, err := s.claimLater(ctx)
	if err != nil {
		return err
	}
	defer end()
	err = guard(func() error { return s.moveTo(ctx, now.Unmap()) })
	warn(err, "The VPN server can't use the new address yet")
	return err
}

func (s *Service) moveTo(ctx context.Context, now netip.Addr) error {
	v := s.now()
	if v.Server == nil || v.Server.Off || v.Server.Home == now.String() || !publicaddr.IsPublic(now) {
		return nil
	}
	sv := *v.Server
	change := domain.AddressChange{From: sv.Home, To: now.String(), At: s.d.Now().UTC()}
	if sv.Way == domain.WayVPS || sv.Home == "" {
		// No code carries it, so this is no news for anybody.
		return s.newHome(ctx, sv, func(v *server) { v.Home = change.To })
	}
	everybody, err := s.peopleOn(ctx, sv)
	if err != nil {
		return err
	}
	news := len(everybody) > 0
	if sv.Domain != "" {
		// Asked here, because nobody can read the row while it is changed.
		next := sv
		next.Home = change.To
		news = !s.leadsHere(ctx, next)
	}
	move := func(v *server) {
		v.Home = change.To
		v.Modem.found(domain.OutsideUnknown, change.At)
		if news {
			v.Changed = &change
		}
	}
	if sv.Domain != "" {
		if err := s.newHome(ctx, sv, move); err != nil {
			return err
		}
	} else {
		if err := s.reshape(ctx, sv, move); err != nil {
			return err
		}
		s.mustSave(ctx, func(v *saved) { v.NewCodes = with(v.NewCodes, everybody...) })
	}
	s.auditBy(ctx, by{}, auditAddress, change)
	s.tell(eventAddressChanged, map[string]any{"from": change.From, "to": change.To, "own_domain": sv.Domain != ""})
	return nil
}

// newHome is for an address the connection itself doesn't carry: only this
// router's own rules know it. Both change or neither, or nobody would tell again.
func (s *Service) newHome(ctx context.Context, sv server, change func(*server)) error {
	if err := s.saveServer(ctx, change); err != nil {
		return err
	}
	err := s.d.Xray.PushConfigViaAgent(ctx, s.d.Nodes.LocalNodeID())
	if err != nil {
		warn(s.saveServer(ctx, func(v *server) { *v = sv }), "Can't put the VPN server back as it was")
	}
	return err
}
