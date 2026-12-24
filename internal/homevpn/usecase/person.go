package usecase

import (
	"context"
	"errors"
	"fmt"
	"net"
	"net/netip"
	"strconv"
	"strings"
	"time"

	"github.com/nasnet-community/nasnet-panel-linux/internal/homevpn/domain"
	setupUC "github.com/nasnet-community/nasnet-panel-linux/internal/setup/usecase"
	subUsecase "github.com/nasnet-community/nasnet-panel-linux/internal/subscription/usecase"
)

const (
	// newestPeople is how far back to look for a person a power cut left unnoted.
	newestPeople = 50
	nameLimit    = 10 * time.Second
)

// person moves everybody over from the old way, then makes sure the one from
// the wizard is there.
func (s *Service) person(ctx context.Context) (domain.StepState, string, error) {
	v := s.now()
	if v.Server != nil && !v.Job.Again && !v.Job.Moved {
		if err := s.move(ctx, *v.Server, v.Job.New); err != nil {
			return "", "", err
		}
		if err := s.saveJob(ctx, func(j *job) { j.Moved = true }); err != nil {
			return "", "", err
		}
	}
	if err := s.gather(ctx, v.Job.New); err != nil {
		return "", "", err
	}
	j := s.now().Job
	members, err := s.members(ctx, j.New)
	if err != nil {
		return "", "", err
	}
	for _, m := range members {
		if m.sub.ID == j.Person.ID || (j.Person.ID == 0 && m.sub.Label == j.Person.Name) {
			// Newer than everybody the job knew: it made them right before a power cut.
			mine := j.Person.Mine || (j.Person.After > 0 && m.sub.ID > j.Person.After)
			return domain.StepOK, j.Person.Name, s.notePerson(ctx, m.sub.ID, mine)
		}
	}
	if err := s.dropHalfMade(ctx, *j.Person); err != nil {
		return "", "", err
	}
	newest, err := s.newestPerson(ctx)
	if err != nil {
		return "", "", err
	}
	if err := s.saveJob(ctx, func(j *job) { j.Person.After, j.Person.ID, j.Person.Mine = max(newest, 1), 0, false }); err != nil {
		return "", "", err
	}
	sub, _, err := s.d.Subs.CreateManual(ctx, &subUsecase.ManualSubscriptionRequest{Label: j.Person.Name, InboundIDs: []uint{j.New.InboundID}})
	if err != nil {
		return "", "", err
	}
	return domain.StepOK, j.Person.Name, s.notePerson(ctx, sub.ID, true)
}

func (s *Service) notePerson(ctx context.Context, id uint, mine bool) error {
	return s.save(ctx, func(v *saved) {
		v.Job.Person.ID, v.Job.Person.Mine = id, mine
		if mine {
			v.Made = with(v.Made, id)
		}
	})
}

// gather puts everybody on sv whom a failed change left on a server that goes
// away. They would go with it.
func (s *Service) gather(ctx context.Context, sv server) error {
	for _, old := range s.now().Down {
		left, err := s.members(ctx, old)
		if err == nil && len(left) > 0 {
			err = s.move(ctx, old, sv)
		}
		if err != nil {
			return err
		}
	}
	return nil
}

func (s *Service) newestPerson(ctx context.Context) (newest uint, err error) {
	people, err := s.d.Subs.ListAllSubscriptions(ctx, "", 0, newestPeople)
	for _, p := range people {
		newest = max(newest, p.ID)
	}
	return newest, err
}

// dropHalfMade removes a person whose connection was never made.
func (s *Service) dropHalfMade(ctx context.Context, who newPerson) error {
	if who.After == 0 {
		return nil
	}
	people, err := s.d.Subs.ListAllSubscriptions(ctx, "", 0, newestPeople)
	if err != nil {
		return err
	}
	for _, p := range people {
		if p.ID <= who.After || !p.IsManual || p.Label != who.Name {
			continue
		}
		accounts, err := s.d.Accounts.ListAccountsBySubscription(ctx, p.ID)
		if err != nil {
			return err
		}
		if len(accounts) == 0 {
			if err := s.d.Switches.DeleteSubscription(ctx, p.ID); err != nil {
				return err
			}
		}
	}
	return nil
}

// move puts everybody of one connection on another. Their keys stay.
func (s *Service) move(ctx context.Context, from, to server) error {
	old, err := s.inboundOf(ctx, from)
	if err != nil || old == nil {
		return err
	}
	in, err := s.inboundOf(ctx, to)
	if err != nil {
		return err
	}
	if in == nil {
		return errors.New("the connection people should move to is gone")
	}
	got, err := s.d.Nodes.MigrateInbound(ctx, old.ID, in.ID)
	if err != nil {
		return err
	}
	if got.FailedAccounts > 0 {
		return fmt.Errorf("%d people couldn't be moved", got.FailedAccounts)
	}
	return nil
}

// test tries the first person's link as their phone will, and calls from
// outside when it can.
func (s *Service) test(ctx context.Context) (domain.StepState, string, error) {
	j := s.now().Job
	tested, err := s.tryLink(ctx, *j)
	if err != nil {
		return "", "", err
	}
	state := domain.StepOK
	if !tested {
		state = domain.StepWarn
	}
	if j.New.Way == domain.WayVPS {
		return state, "", nil // this router came in from outside itself
	}
	outside, err := s.callFromOutside(ctx, j.New)
	if err != nil {
		return "", "", err
	}
	if outside != domain.OutsideReached {
		state = domain.StepWarn
	}
	return state, "", s.saveJob(ctx, func(j *job) { j.New.Modem.found(outside, s.d.Now()) })
}

func (s *Service) tryLink(ctx context.Context, j job) (tested bool, err error) {
	m, err := s.member(ctx, j.New, j.Person.ID)
	if err != nil {
		return false, err
	}
	link, err := s.d.Accounts.GenerateAccountLink(ctx, m.account.ID)
	if err != nil {
		return false, err
	}
	in, err := s.inboundOf(ctx, j.New)
	if err != nil {
		return false, err
	}
	if in == nil {
		return false, domain.Fail(domain.CodeStartFailed, nil, errors.New("the connection is gone"))
	}
	if err := setupUC.MatchReality(link, in); err != nil {
		return false, domain.Fail(domain.CodeStartFailed, nil, err)
	}
	want := net.JoinHostPort(j.New.host(), strconv.Itoa(j.New.Port))
	if at := setupUC.LinkAddress(link); !strings.EqualFold(at, want) {
		return false, domain.Fail(domain.CodeStartFailed, nil, fmt.Errorf("the link goes to %s, not to %s", at, want))
	}
	if j.New.Way == domain.WayPublicIP {
		// Few modems let a home call its own public address.
		link = strings.Replace(link, "@"+want, "@"+net.JoinHostPort("127.0.0.1", strconv.Itoa(j.New.Port)), 1)
	}
	at, byName := s.siteAddress(ctx, *j.New.Site)
	tested, err = s.p.Server.TryLink(ctx, m.sub.ID, link, at)
	switch {
	case ctx.Err() != nil:
		return false, ctx.Err()
	case err == nil:
		return true, nil
	case tested && !byName:
		return true, domain.Fail(domain.CodeStartFailed, nil, err)
	}
	return false, nil
}

// siteAddress is the site by number if possible. A name is looked up by the
// connection itself, maybe over the VPN, which can still be starting: then a
// refusal says nothing about the link.
func (s *Service) siteAddress(ctx context.Context, at site) (address string, byName bool) {
	host, port, err := net.SplitHostPort(at.Dest)
	if err != nil {
		host, port = at.Name, strconv.Itoa(defaultWeb)
	}
	if _, ok := addrOf(host); ok {
		return at.Dest, false
	}
	ctx, cancel := context.WithTimeout(ctx, nameLimit)
	defer cancel()
	if ip, err := s.p.Resolve(ctx, host); err == nil {
		return net.JoinHostPort(ip.String(), port), false
	}
	return net.JoinHostPort(host, port), true
}

func (s *Service) callFromOutside(ctx context.Context, sv server) (domain.Outside, error) {
	home, ok := addrOf(sv.Home)
	if !ok || sv.Site == nil {
		return domain.OutsideUnknown, nil
	}
	return s.p.Outside.CallFromOutside(ctx, netip.AddrPortFrom(home, uint16(sv.Port)), sv.Site.Name)
}
