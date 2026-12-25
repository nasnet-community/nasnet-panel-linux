package usecase

import (
	"context"
	"errors"
	"net"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"time"

	"gorm.io/gorm"

	accountDomain "github.com/nasnet-community/nasnet-panel-linux/internal/account/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/homevpn/domain"
	setupDomain "github.com/nasnet-community/nasnet-panel-linux/internal/setup/domain"
	setupUC "github.com/nasnet-community/nasnet-panel-linux/internal/setup/usecase"
	subDomain "github.com/nasnet-community/nasnet-panel-linux/internal/subscription/domain"
	subUsecase "github.com/nasnet-community/nasnet-panel-linux/internal/subscription/usecase"
)

// member is one person on the connection.
type member struct {
	sub     *subDomain.Subscription
	account *accountDomain.Account
}

func (m member) on() bool {
	return m.sub.GrantsAccess() && m.account.Status != accountDomain.AccountStatusDisabled
}

// members is everybody on the connection of sv, the first one first. Also those
// somebody put there under Subscriptions.
func (s *Service) members(ctx context.Context, sv server) ([]member, error) {
	if sv.InboundID == 0 {
		return nil, nil
	}
	accounts, err := s.d.Accounts.ListAccountsByInbound(ctx, sv.InboundID)
	if err != nil {
		return nil, err
	}
	var out []member
	for _, a := range accounts {
		if a.SubscriptionID == nil || a.Source == accountDomain.AccountSourceAdminExcluded {
			continue
		}
		sub, err := s.d.Subs.GetByID(ctx, *a.SubscriptionID)
		if errors.Is(err, gorm.ErrRecordNotFound) {
			continue
		}
		if err != nil {
			return nil, err
		}
		out = append(out, member{sub: sub, account: a})
	}
	slices.SortFunc(out, func(a, b member) int { return int(a.sub.ID) - int(b.sub.ID) })
	return out, nil
}

func (s *Service) member(ctx context.Context, sv server, id uint) (member, error) {
	all, err := s.members(ctx, sv)
	if err != nil {
		return member{}, err
	}
	for _, m := range all {
		if m.sub.ID == id {
			return m, nil
		}
	}
	return member{}, domain.ErrNoSuchPerson
}

func (s *Service) peopleOn(ctx context.Context, sv server) ([]uint, error) {
	all, err := s.members(ctx, sv)
	ids := make([]uint, 0, len(all))
	for _, m := range all {
		ids = append(ids, m.sub.ID)
	}
	return ids, err
}

// there is the server that is set up, or ErrNotSetUp.
func (s *Service) there() (server, error) {
	v := s.now()
	if v.Server == nil {
		return server{}, domain.ErrNotSetUp
	}
	return *v.Server, nil
}

// switchedOff says what to do first. The page gets it like any other refusal.
type switchedOff struct{}

func (switchedOff) Error() string        { return "turn the VPN server on first" }
func (switchedOff) Is(target error) bool { return target == domain.ErrNotSetUp }

func (s *Service) AddPerson(ctx context.Context, who domain.PersonRequest) (domain.NewPerson, error) {
	who.Name = cleanName(who.Name)
	if err := checked(who.Check(s.d.Now())); err != nil {
		return domain.NewPerson{}, err
	}
	ctx, end, err := s.change(ctx)
	if err != nil {
		return domain.NewPerson{}, err
	}
	defer end()
	sv, err := s.there()
	if err != nil {
		return domain.NewPerson{}, err
	}
	if sv.Off {
		return domain.NewPerson{}, switchedOff{}
	}
	sub, _, err := s.d.Subs.CreateManual(ctx, &subUsecase.ManualSubscriptionRequest{
		Label: who.Name, InboundIDs: []uint{sv.InboundID}, DataLimit: who.Limit, EndDate: who.EndsAt,
	})
	if err != nil {
		return domain.NewPerson{}, err
	}
	if err := s.save(ctx, func(v *saved) { v.Made = with(v.Made, sub.ID) }); err != nil {
		// Nobody would know that this one was made here.
		return domain.NewPerson{}, errors.Join(err, s.d.Switches.DeleteSubscription(ctx, sub.ID))
	}
	s.audit(ctx, auditPersonAdd, map[string]any{"subscription_id": sub.ID, "name": who.Name})
	m, err := s.member(ctx, sv, sub.ID)
	if err != nil {
		return domain.NewPerson{}, err
	}
	link, err := s.linkOf(ctx, m.account.ID)
	if err != nil {
		return domain.NewPerson{}, err
	}
	return domain.NewPerson{Person: s.personView(ctx, s.now(), sv, m), Link: link}, nil
}

// nameOnPhones is what the connection is called in a phone's app.
const nameOnPhones = "NasNet Home"

func (s *Service) linkOf(ctx context.Context, accountID uint) (domain.Link, error) {
	link, err := s.d.Accounts.GenerateAccountLink(ctx, accountID)
	if err != nil {
		return domain.Link{}, err
	}
	link, _, _ = strings.Cut(link, "#")
	link += "#" + url.PathEscape(nameOnPhones)
	host, port, err := net.SplitHostPort(setupUC.LinkAddress(link))
	if err != nil {
		return domain.Link{}, errors.New("the link has no address in it")
	}
	number, err := strconv.Atoi(port)
	return domain.Link{Link: link, Host: host, Port: number}, err
}

// PersonLink shows a code. That is all a person with an old one needs.
func (s *Service) PersonLink(ctx context.Context, id uint) (domain.Link, error) {
	sv, err := s.there()
	if err != nil {
		return domain.Link{}, err
	}
	m, err := s.member(ctx, sv, id)
	if err != nil {
		return domain.Link{}, err
	}
	link, err := s.linkOf(ctx, m.account.ID)
	if err != nil {
		return domain.Link{}, err
	}
	if !slices.Contains(s.now().NewCodes, id) {
		return link, nil
	}
	err = s.save(ctx, func(v *saved) {
		v.NewCodes = without(v.NewCodes, id)
		v.codesSettled()
	})
	s.audit(ctx, auditPersonLink, map[string]any{"subscription_id": id, "name": m.sub.Label})
	return link, err
}

// TurnPerson pauses people made here as a whole. Somebody from Subscriptions
// only loses this one connection.
func (s *Service) TurnPerson(ctx context.Context, id uint, on bool) (domain.Person, error) {
	ctx, end, err := s.change(ctx)
	if err != nil {
		return domain.Person{}, err
	}
	defer end()
	sv, err := s.there()
	if err != nil {
		return domain.Person{}, err
	}
	m, err := s.member(ctx, sv, id)
	if err != nil {
		return domain.Person{}, err
	}
	if m.switchedOn() != on {
		if why := map[domain.StopReason]string{domain.StoppedByLimit: domain.SayLimitFirst, domain.StoppedByEnd: domain.SayDayFirst}[m.stopped()]; on && why != "" {
			return domain.Person{}, checked([]domain.Finding{{Level: domain.LevelReject, Field: domain.FieldPerson, Message: why}})
		}
		if err := s.turnMember(ctx, m, on); err != nil {
			return domain.Person{}, err
		}
		if !on && m.on() {
			s.leaves(ctx, sv, m)
		}
		s.audit(ctx, auditPersonTurn, map[string]any{"subscription_id": id, "name": m.sub.Label, "on": on})
	}
	was := m
	if m, err = s.member(ctx, sv, id); err != nil {
		return domain.Person{}, err
	}
	if on && !was.on() {
		s.back(sv, m)
	}
	return s.personView(ctx, s.now(), sv, m), nil
}

func (s *Service) turnMember(ctx context.Context, m member, on bool) error {
	made := slices.Contains(s.now().Made, m.sub.ID)
	switch {
	case !on && made:
		return s.d.Switches.PauseSubscription(ctx, m.sub.ID)
	case !on:
		return s.d.Accounts.DisableAccount(ctx, m.account.ID)
	}
	// Either of the two can be what keeps them out.
	if !m.sub.GrantsAccess() {
		if err := s.d.Switches.ResumeSubscription(ctx, m.sub.ID); err != nil {
			return err
		}
	}
	if m.account.Status == accountDomain.AccountStatusDisabled {
		return s.d.Accounts.EnableAccount(ctx, m.account.ID)
	}
	return nil
}

func (s *Service) RemovePerson(ctx context.Context, id uint) error {
	ctx, end, err := s.change(ctx)
	if err != nil {
		return err
	}
	defer end()
	sv, err := s.there()
	if err != nil {
		return err
	}
	m, err := s.member(ctx, sv, id)
	if err != nil {
		return err
	}
	if err := s.removeMember(ctx, m); err != nil {
		return err
	}
	if m.on() {
		s.leaves(ctx, sv, m)
	}
	s.audit(ctx, auditPersonRemove, map[string]any{"subscription_id": id, "name": m.sub.Label})
	return nil
}

// removeMember deletes people made here. The others only leave the connection.
func (s *Service) removeMember(ctx context.Context, m member) error {
	var err error
	if slices.Contains(s.now().Made, m.sub.ID) {
		err = s.d.Switches.DeleteSubscription(ctx, m.sub.ID)
	} else {
		err = s.d.Accounts.DeleteAccount(ctx, m.account.ID)
	}
	if err != nil {
		return err
	}
	return s.save(ctx, func(v *saved) {
		v.Made, v.NewCodes = without(v.Made, m.sub.ID), without(v.NewCodes, m.sub.ID)
		v.codesSettled()
	})
}

// codesSettled ends the notice about a new address when nobody has an old code
// any more. With an own name it is the name that counts.
func (v *saved) codesSettled() {
	if len(v.NewCodes) == 0 && v.Server != nil && v.Server.Domain == "" {
		v.Server.Changed = nil
	}
}

// First says whether the first phone got through.
func (s *Service) First(ctx context.Context, id uint) (setupDomain.FirstPhone, error) {
	got, err := s.p.Server.First(ctx, id)
	if errors.Is(err, setupDomain.ErrNoSuchPerson) {
		err = domain.ErrNoSuchPerson
	}
	return got, err
}

// rate remembers how much somebody had used, to tell how fast it grows.
type rate struct {
	bytes int64
	at    time.Time
	bits  int64
}

// The counters move once per sweep, so a pause between two is no standstill.
const rateQuiet = 90 * time.Second

func (s *Service) speed(id uint, bytes int64) int64 {
	now := s.d.Now()
	s.mu.Lock()
	defer s.mu.Unlock()
	last, known := s.rates[id]
	switch passed := now.Sub(last.at); {
	case !known || bytes < last.bytes || passed > 10*rateQuiet:
		last = rate{bytes: bytes, at: now}
	case bytes > last.bytes && passed >= time.Second:
		last = rate{bytes: bytes, at: now, bits: int64(float64(bytes-last.bytes) * 8 / passed.Seconds())}
	case bytes == last.bytes && passed > rateQuiet:
		last.bits = 0
	}
	s.rates[id] = last
	return last.bits
}

func (s *Service) personView(ctx context.Context, v saved, sv server, m member) domain.Person {
	p := domain.Person{
		SubscriptionID: m.sub.ID, Name: m.sub.Label, On: m.switchedOn(), LastSeen: m.account.LastActivityAt,
		NeedsNewCode: slices.Contains(v.NewCodes, m.sub.ID), Stopped: m.stopped(), Shared: !slices.Contains(v.Made, m.sub.ID),
		Limit: m.sub.GetEffectiveDataLimit(), Used: m.sub.DataUsed, EndsAt: m.sub.GetEffectiveEndDate(),
	}
	if p.LastSeen == nil {
		p.LastSeen = m.sub.LastActiveAt
	}
	if !sv.Off && s.d.Online != nil {
		p.Online = s.d.Online(m.account.Email, sv.NodeID)
	}
	if bits := s.speed(m.sub.ID, m.sub.LifetimeDataUsed); p.Online {
		p.BitsPerSecond = bits
	}
	today := s.d.Now().UTC().Format(time.DateOnly)
	if days, err := s.d.Subs.ListDailyUsageRecords(ctx, m.sub.ID, 1); err == nil {
		for _, d := range days {
			if d.Date.UTC().Format(time.DateOnly) == today {
				p.UsedToday += d.DataUsed
			}
		}
	}
	return p
}
