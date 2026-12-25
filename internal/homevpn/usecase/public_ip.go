package usecase

import (
	"context"
	"errors"
	"fmt"
	"net/netip"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/nasnet-community/nasnet-panel-linux/internal/homevpn/domain"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/publicaddr"
)

// homePorts is in order of preference. The port outside is always the same as
// inside, so the next one is tried when the modem gave this one away.
var homePorts = []int{443, 8443, 2053, 2083, 2087, 2096}

const (
	otherUser  = "the modem"
	defaultWeb = 443
)

// openPort picks the port and asks the modem for it.
func (s *Service) openPort(ctx context.Context) (domain.StepState, string, error) {
	j := s.now().Job
	ports := homePorts
	fixed := j.Request.Port != 0
	switch {
	case fixed:
		ports = []int{j.Request.Port}
	case j.New.Port != 0: // what the last try found
		ports = append([]int{j.New.Port}, homePorts...)
	}
	port, on, err := s.askModem(ctx, ports, fixed, j.New.InboundID)
	if err != nil {
		return "", "", err
	}
	home, err := s.publicAddress(ctx, port, on, j.New.Domain != "")
	if err != nil {
		return "", "", err
	}
	err = s.saveJob(ctx, func(j *job) {
		j.New.Port, j.New.Home = port, home
		j.New.Modem = &modem{OpenedBy: on.OpenedBy, Name: on.Name, Outside: domain.OutsideUnknown}
	})
	state := domain.StepOK
	if on.OpenedBy == domain.OpenedByHand {
		state = domain.StepWarn
	}
	return state, strconv.Itoa(port), err
}

// askModem goes through the ports until one is free here and on the modem. A
// port somebody asked for is not swapped behind their back.
func (s *Service) askModem(ctx context.Context, ports []int, fixed bool, mine uint) (int, domain.OnModem, error) {
	var taken *domain.Problem
	for _, port := range ports {
		holder, free, err := s.p.Server.PortHolder(ctx, port, mine)
		if err != nil {
			return 0, domain.OnModem{}, err
		}
		if holder != "" {
			if taken == nil {
				taken = portTaken(port, holder, free)
			}
			continue
		}
		var on domain.OnModem
		err = s.patiently(ctx, func() (err error) {
			on, err = s.openOnModem(ctx, port)
			return err
		})
		if err != nil {
			return 0, on, err
		}
		if on.OpenedBy != domain.OpenedByHand || on.Reason != domain.ForwardPortTaken {
			return port, on, nil
		}
		if taken == nil {
			who := on.Name
			if who == "" {
				who = otherUser
			}
			taken = portTaken(port, who, s.nextFree(ctx, port, mine))
		}
	}
	return 0, domain.OnModem{}, taken
}

// portHolder is what has a port on this router, other than the VPN server itself.
func (s *Service) portHolder(ctx context.Context, port int) (holder string, free int, err error) {
	var mine uint
	if sv := s.now().Server; sv != nil && sv.Way == domain.WayPublicIP {
		mine = sv.InboundID
	}
	return s.p.Server.PortHolder(ctx, port, mine)
}

// nextFree is another port to offer, as far as this router can tell.
func (s *Service) nextFree(ctx context.Context, not int, mine uint) int {
	for _, port := range homePorts {
		if port == not {
			continue
		}
		if holder, _, err := s.p.Server.PortHolder(ctx, port, mine); err == nil && holder == "" {
			return port
		}
	}
	return 0
}

// patiently waits for a network change to end. One that somebody has to confirm
// takes minutes.
func (s *Service) patiently(ctx context.Context, do func() error) error {
	late := time.After(s.waits.busy)
	for {
		err := do()
		if !errors.Is(err, domain.ErrNetworkBusy) {
			return err
		}
		select {
		case <-ctx.Done():
			return err // that is why, not the time
		case <-late:
			return err
		case <-time.After(s.waits.every):
		}
	}
}

// openOnModem: a modem that says no is no failure, the port can be added there
// by hand.
func (s *Service) openOnModem(ctx context.Context, port int) (domain.OnModem, error) {
	on, err := s.p.Modem.OpenModemPort(ctx, port)
	if err != nil && domain.ProblemOf(err).Code == domain.CodeModemRefused {
		on.OpenedBy, on.Reason, err = domain.OpenedByHand, domain.ForwardRefused, nil
	}
	return on, err
}

// publicAddress is what the links will carry. The line may just have come up,
// so it gets a moment.
func (s *Service) publicAddress(ctx context.Context, port int, on domain.OnModem, hasName bool) (string, error) {
	until := time.Now().Add(s.waits.address)
	for {
		line, err := s.p.Lines.LookAtHomeLine(ctx)
		if err != nil {
			return "", err
		}
		for _, ip := range []netip.Addr{line.Outside, on.Outside, line.Address} {
			if publicaddr.IsPublic(ip) {
				return ip.Unmap().String(), nil
			}
		}
		if time.Now().After(until) {
			break
		}
		pause := s.waits.every
		if line.Up {
			pause = s.waits.ask // it asked outside services just now
		}
		select {
		case <-ctx.Done():
			return "", ctx.Err()
		case <-time.After(pause):
		}
	}
	found, err := s.p.PublicIP.CheckPublicIP(ctx, domain.PublicIPQuestion{Port: port})
	if ip, ok := addrOf(found.OutsideAddress); err == nil && ok && publicaddr.IsPublic(ip) {
		return ip.Unmap().String(), nil
	}
	if hasName {
		return "", nil // the links carry the name
	}
	return "", errors.Join(errors.New("this home's public address isn't known"), err)
}

func addrOf(text string) (netip.Addr, bool) {
	ip, err := netip.ParseAddr(text)
	return ip, err == nil
}

// reopen asks the modem again for a port it should have open already. An error
// is no answer yet: after a power cut the line comes up later than the panel.
func (s *Service) reopen(ctx context.Context, sv server) error {
	if sv.Way != domain.WayPublicIP || sv.Port == 0 {
		return nil
	}
	on, err := s.openOnModem(ctx, sv.Port)
	if err != nil {
		return fmt.Errorf("ask the modem for port %d: %w", sv.Port, err)
	}
	set := func(m *modem) {
		if m == nil {
			return
		}
		if m.Outside == domain.OutsideNotReached && on.OpenedBy != m.OpenedBy {
			m.Outside = domain.OutsideUnknown // it is open only now: the watch calls again at once
		}
		m.OpenedBy, m.Name = on.OpenedBy, on.Name
	}
	err = s.save(ctx, func(v *saved) {
		if v.Server != nil && v.Server.Port == sv.Port {
			set(v.Server.Modem)
		}
		if v.Job != nil && v.Job.New.Port == sv.Port {
			set(v.Job.New.Modem)
		}
	})
	warn(err, "Can't save how the modem is")
	return nil
}

// reopenLater is for whoever has more to do than the modem: the watch asks it
// again until it answers.
func (s *Service) reopenLater(err error) {
	if err != nil {
		warn(err, "The modem's port isn't open yet; trying again")
		s.tryLater()
	}
}

// pickSite finds the site REALITY pairs with, or checks the one somebody typed.
func (s *Service) pickSite(ctx context.Context) (domain.StepState, string, error) {
	j := s.now().Job
	name := strings.ToLower(j.Request.Site)
	if has := j.New.Site; has != nil && (name == "" || name == has.Name) {
		return domain.StepOK, has.Name, nil
	}
	q, err := s.siteQuery(ctx, j.New)
	if err != nil {
		return "", "", err
	}
	var found domain.Site
	if name != "" {
		found, err = s.p.Sites.CheckSite(ctx, q, name)
	} else {
		found, err = s.p.Sites.FindSite(ctx, q, func(domain.SiteSearch) {})
	}
	if err != nil {
		return "", "", err
	}
	err = s.saveJob(ctx, func(j *job) {
		j.New.Site = siteFrom(found)
		j.OldCodesEnd = len(q.Keep) > 0 && !found.Keeps
	})
	return domain.StepOK, found.Name, err
}

func siteFrom(found domain.Site) *site {
	return &site{Name: found.Name, Dest: found.Dest, FoundIn: found.FoundIn}
}

// siteQuery asks from the server that will use the site.
func (s *Service) siteQuery(ctx context.Context, sv server) (domain.SiteQuery, error) {
	line, err := s.p.Lines.HomeLine(ctx)
	if err != nil {
		return domain.SiteQuery{}, err
	}
	q := domain.SiteQuery{NodeID: sv.NodeID}
	home, _ := addrOf(sv.Home)
	if q.Public = home; sv.VPS != nil {
		q.Public = sv.VPS.Address
	}
	for _, ip := range []netip.Addr{home, line.Outside, line.Address, line.Gateway} {
		if ip.IsValid() && !slices.Contains(q.Skip, ip) {
			q.Skip = append(q.Skip, ip)
		}
	}
	in, err := s.inboundOf(ctx, sv)
	if in != nil && in.RealitySettings != nil {
		q.Keep = in.RealitySettings.ServerNames
	}
	return q, err
}
