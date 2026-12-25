package usecase

import (
	"context"
	"errors"
	"net/netip"
	"strings"
	"time"

	"github.com/nasnet-community/nasnet-panel-linux/internal/homevpn/domain"
	networkDomain "github.com/nasnet-community/nasnet-panel-linux/internal/network/domain"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/logger"
)

// newKey is what a VPS showed instead of the fingerprint it had before.
type newKey struct{ address, key string }

// checking is the one check there is, under way or over.
type checking struct {
	now    domain.Check // under the service's mu
	ends   time.Time
	cancel context.CancelFunc
	done   chan struct{}
}

func (s *Service) StartCheck(_ context.Context, req domain.CheckRequest, from networkDomain.Caller) (domain.CheckStarted, error) {
	limit := domain.PublicIPCheckLimit
	if req.Kind == domain.WayVPS {
		limit = domain.VPSCheckLimit
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	switch {
	case s.stopped:
		return domain.CheckStarted{}, domain.ErrStopping
	case s.base == nil || s.loginTaken():
		return domain.CheckStarted{}, domain.ErrBusy
	}
	last := s.check
	if last != nil {
		last.cancel()
	}
	ctx, cancel := context.WithCancel(s.base)
	c := &checking{
		now:  domain.Check{ID: newID(), Kind: req.Kind, State: domain.WorkRunning},
		ends: time.Now().Add(limit), cancel: cancel, done: make(chan struct{}),
	}
	s.check = c
	go func() {
		defer close(c.done)
		defer cancel()
		if last != nil {
			<-last.done // it still holds the line
		}
		ctx, stop := context.WithDeadline(ctx, c.ends)
		defer stop()
		s.runCheck(ctx, c, req, from)
	}()
	return domain.CheckStarted{ID: c.now.ID}, nil
}

func (s *Service) runCheck(ctx context.Context, c *checking, req domain.CheckRequest, from networkDomain.Caller) {
	out := domain.Check{ID: c.now.ID, Kind: req.Kind, State: domain.WorkDone}
	var access domain.VPSAccess
	err := guard(func() (err error) {
		if req.Kind == domain.WayVPS {
			out.VPS, access, err = s.checkVPS(ctx, req, from)
		} else {
			out.PublicIP, err = s.checkPublicIP(ctx, req, from)
		}
		return err
	})
	if err != nil {
		p := cleaned(err, func(text string) string { return s.logins.hide(hideLogin(text, req.Login)) })
		logger.GetLogger().WithError(p.Cause).WithField("kind", req.Kind).Warn("[HomeVPN] A check broke")
		out.PublicIP, out.VPS, out.Error = nil, nil, p.At("")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.check != c {
		return // stopped: nobody waits for this login any more
	}
	if s.loginTaken() {
		s.check = nil
		return
	}
	if out.VPS != nil {
		switch out.VPS.Result {
		case domain.VPSReady:
			out.VPS.LoginID = s.logins.put(access)
		case domain.VPSHostKeyChanged:
			s.told = newKey{out.VPS.Address, out.VPS.HostKey}
		}
	}
	c.now = out
}

// loginTaken is whether a job or a request that is held needs the login that is
// in memory. For whoever holds mu.
func (s *Service) loginTaken() bool {
	h := s.row.Held
	return s.job != nil || s.row.working() || h != nil && h.Request.On
}

// dropCheck is for whoever holds mu. A check that is over stays to be read.
func (s *Service) dropCheck() {
	if c := s.check; c != nil && c.now.State == domain.WorkRunning {
		c.cancel()
		s.check = nil
	}
}

func (s *Service) checkPublicIP(ctx context.Context, req domain.CheckRequest, from networkDomain.Caller) (*domain.PublicIPCheck, error) {
	now := s.now().Server
	ours := now != nil && now.Way == domain.WayPublicIP && !now.Off
	if req.Port == 0 {
		if req.Port = defaultWeb; ours {
			req.Port = now.Port
		}
	}
	ours = ours && req.Port == now.Port
	holder, free, err := s.portHolder(ctx, req.Port)
	warn(err, "Can't tell if the port is free on this router")
	got, err := s.p.PublicIP.CheckPublicIP(ctx, domain.PublicIPQuestion{
		Line: domain.LinePick{InterfaceID: req.InterfaceID, Peer: from.Peer}, Outside: req.OutsideInterfaceID, Port: req.Port,
		Call: req.Call && !ours && holder == "",
	})
	if err != nil {
		return nil, err
	}
	got.PortTakenBy, got.PortFree = holder, free
	if ours && req.Call && got.Result != domain.PublicIPDirect {
		s.callOurs(ctx, *now, &got)
	}
	return &got, nil
}

// callOurs calls the server that is on. It holds the port, so the check itself
// can't wait there for its own call.
func (s *Service) callOurs(ctx context.Context, sv server, c *domain.PublicIPCheck) {
	outside, err := s.callFromOutside(ctx, sv)
	warn(err, "Can't call the VPN server from outside")
	switch outside {
	case domain.OutsideReached:
		c.Called, c.Call, c.Result, c.Reason = true, domain.CallOK, domain.PublicIPReached, ""
	case domain.OutsideNotReached:
		c.Called, c.Call = true, domain.CallFailed
		if c.Result != domain.PublicIPNone { // that explains more than a missed call
			c.Result, c.Reason = domain.PublicIPNotReached, ""
		}
	default:
		c.Call = domain.CallNoOutsideLine
		return // what is known stays
	}
	s.noteOutside(ctx, sv.Tag, outside)
}

// checkVPS signs in once and changes nothing there.
func (s *Service) checkVPS(ctx context.Context, req domain.CheckRequest, from networkDomain.Caller) (*domain.VPSCheck, domain.VPSAccess, error) {
	no := func(why domain.VPSResult, address string) (*domain.VPSCheck, domain.VPSAccess, error) {
		return &domain.VPSCheck{Result: why, Address: address}, domain.VPSAccess{}, nil
	}
	address := strings.TrimSpace(req.Address)
	ip, err := netip.ParseAddr(address)
	if err != nil || !s.p.InIran(ctx, ip) {
		return no(domain.VPSForeign, address)
	}
	on := newVPS(domain.VPSRequest{Address: ip.String(), SSHPort: req.SSHPort, User: strings.TrimSpace(req.User)})
	a := domain.VPSAccess{Address: on.Address, SSHPort: on.SSHPort, User: on.User, HostKey: s.pinned(ip.String()), Login: req.Login}
	if a.Login.Empty() && s.logins.has(req.LoginID, ip.String()) {
		a, _ = s.logins.at(ip.String())
	}
	if a.Login.Empty() {
		return no(domain.VPSLoginFailed, ip.String())
	}
	var look domain.VPSCheck
	err = s.overLine(ctx, req.InterfaceID, from.Peer, func(ctx context.Context, dial domain.DialFunc) (err error) {
		in := a
		in.Dial = dial
		look, err = s.p.VPS.LookAtVPS(ctx, in, req.Port)
		return err
	})
	if errors.Is(ctx.Err(), context.DeadlineExceeded) && !errors.Is(err, domain.ErrNetworkBusy) {
		return no(domain.VPSUnreachable, ip.String())
	}
	if err != nil {
		return nil, a, err
	}
	a.HostKey = look.HostKey
	return &look, a, nil
}

// pinned is the key of a VPS that is known already. One without our part may
// have been installed again: whoever checks it once more after the warning means
// the one it was about, and no third one.
func (s *Service) pinned(address string) string {
	v := s.now()
	if v.Server.onVPS(address) {
		return v.Server.VPS.HostKey
	}
	if v.Job == nil || !v.Job.New.onVPS(address) {
		return ""
	}
	s.mu.Lock()
	told := s.told
	s.mu.Unlock()
	if told.address == address && told.key != "" && !v.Job.New.VPS.Ready {
		return told.key
	}
	return v.Job.New.VPS.HostKey
}

// seenKey is the fingerprint in the check that req goes on from.
func (s *Service) seenKey(req domain.Request) string {
	if req.VPS == nil {
		return ""
	}
	a, _ := s.logins.at(req.VPS.Address)
	return a.HostKey
}

func (s *Service) Check(context.Context) (domain.Check, error) {
	s.mu.Lock()
	c := s.check
	if c == nil {
		s.mu.Unlock()
		return domain.Check{State: domain.WorkIdle}, nil
	}
	out := c.now
	s.mu.Unlock()
	if out.State == domain.WorkRunning {
		out.SecondsLeft = max(0, int(time.Until(c.ends).Round(time.Second).Seconds()))
	}
	if out.VPS != nil && out.VPS.LoginID != "" {
		look := *out.VPS
		if look.LoginSeconds = s.logins.secondsLeft(look.LoginID); look.LoginSeconds == 0 {
			look.LoginID = ""
		}
		out.VPS = &look
	}
	return out, nil
}

// StopCheck forgets the login too, unless a request that is held needs it.
func (s *Service) StopCheck(context.Context) error {
	s.mu.Lock()
	c := s.check
	s.check = nil
	needed := s.loginTaken()
	s.mu.Unlock()
	if c != nil {
		c.cancel()
	}
	if !needed {
		s.logins.wipe()
	}
	return nil
}
