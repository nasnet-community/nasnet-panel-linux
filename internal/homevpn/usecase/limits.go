package usecase

import (
	"context"
	"errors"
	"maps"
	"slices"
	"time"

	accountDomain "github.com/nasnet-community/nasnet-panel-linux/internal/account/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/homevpn/domain"
	networkDomain "github.com/nasnet-community/nasnet-panel-linux/internal/network/domain"
	subDomain "github.com/nasnet-community/nasnet-panel-linux/internal/subscription/domain"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/logger"
)

func (m member) stopped() domain.StopReason {
	switch {
	case m.sub.IsDataExhausted():
		return domain.StoppedByLimit
	case m.sub.IsExpired():
		return domain.StoppedByEnd
	}
	return ""
}

// switchedOn is where somebody put the switch. A limit that is reached turns the
// account off too, and that is no switch.
func (m member) switchedOn() bool {
	switch m.sub.Status {
	case subDomain.SubscriptionStatusPaused, subDomain.SubscriptionStatusCancelled:
		return false
	case subDomain.SubscriptionStatusExpired, subDomain.SubscriptionStatusTrafficExhausted:
		return true
	}
	return m.account.Status != accountDomain.AccountStatusDisabled || m.stopped() != ""
}

func checked(found []domain.Finding) error {
	if len(found) == 0 {
		return nil
	}
	return &Refused{Verdicts: networkDomain.HomeVPNVerdicts(found)}
}

// ChangePerson does one Save of the page.
func (s *Service) ChangePerson(ctx context.Context, id uint, c domain.PersonChange) (domain.Person, error) {
	if c.Name != nil {
		name := cleanName(*c.Name)
		c.Name = &name
	}
	if err := checked(c.Check(s.d.Now())); err != nil {
		return domain.Person{}, err
	}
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
	if err := s.changeMember(ctx, m, c); err != nil {
		return domain.Person{}, err
	}
	s.stopWhoIsDone(ctx) // a limit below what is used counts from now on
	was := m
	if m, err = s.member(ctx, sv, id); err != nil {
		return domain.Person{}, err
	}
	if !was.on() {
		s.back(sv, m)
	} else if !m.on() {
		s.leaves(ctx, sv, m)
	}
	s.audit(ctx, auditPersonEdit, map[string]any{
		"subscription_id": id, "name": m.sub.Label, "limit_bytes": m.sub.GetEffectiveDataLimit(), "ends_at": m.sub.GetEffectiveEndDate(), "reset": c.ResetUsed,
	})
	return s.personView(ctx, s.now(), sv, m), nil
}

func (s *Service) changeMember(ctx context.Context, m member, c domain.PersonChange) error {
	id := m.sub.ID
	if c.Name != nil && *c.Name != m.sub.Label {
		if err := s.d.Subs.RenameSubscription(ctx, id, *c.Name); err != nil {
			return err
		}
	}
	if c.ResetUsed {
		if err := s.d.Subs.ResetDataUsed(ctx, id); err != nil {
			return err
		}
		if c.Limit == nil {
			// Only setting a limit lets somebody in again who had reached it.
			same := m.sub.GetEffectiveDataLimit()
			c.Limit = &same
		}
	}
	if c.Limit != nil {
		gb := float64(*c.Limit) / float64(subDomain.GB)
		if err := s.d.Subs.SetCustomDataLimit(ctx, id, &gb); err != nil {
			return err
		}
	}
	if c.EndsAt != nil || c.NoEnd {
		if _, err := s.d.Subs.SetCustomEndDate(ctx, id, c.EndsAt, true); err != nil {
			return err
		}
	}
	return nil
}

// NewLink gives somebody another code. The one they have stops working.
func (s *Service) NewLink(ctx context.Context, id uint) (domain.Link, error) {
	ctx, end, err := s.change(ctx)
	if err != nil {
		return domain.Link{}, err
	}
	defer end()
	sv, err := s.there()
	if err != nil {
		return domain.Link{}, err
	}
	m, err := s.member(ctx, sv, id)
	if err != nil {
		return domain.Link{}, err
	}
	if !m.on() {
		// The new account would be let in, switched off or not.
		return domain.Link{}, checked([]domain.Finding{{Level: domain.LevelReject, Field: domain.FieldPerson, Message: domain.SayTurnOn}})
	}
	if _, err := s.d.Subs.RegenerateUUID(ctx, id); err != nil {
		return domain.Link{}, err
	}
	s.leaves(ctx, sv, m)
	s.audit(ctx, auditPersonNewLink, map[string]any{"subscription_id": id, "name": m.sub.Label})
	if m, err = s.member(ctx, sv, id); err != nil {
		return domain.Link{}, err
	}
	link, err := s.linkOf(ctx, m.account.ID)
	if err != nil {
		return domain.Link{}, err
	}
	return link, s.save(ctx, func(v *saved) {
		v.NewCodes = without(v.NewCodes, id)
		v.codesSettled()
	})
}

// stopWhoIsDone doesn't wait for the panel's own round, which comes less often.
func (s *Service) stopWhoIsDone(ctx context.Context) {
	warn(errors.Join(s.d.Subs.CheckAndExpireByDataLimit(ctx), s.d.Subs.CheckAndExpireSubscriptions(ctx)), "Can't stop people at their limit")
}

// leaver is somebody who was taken out while the Xray with this process ID ran,
// which lets their open connection run on. 0 is not known.
type leaver struct {
	name string
	pid  int64
}

// seen is somebody who was let in at the last look.
type seen struct {
	name             string
	account, inbound uint
}

// usage is what somebody who is kept out had moved. Until late it may still
// grow: the last traffic before a cut is counted after it.
type usage struct {
	name, email string
	moved       int64
	late        time.Time
}

const countedLate = 3 * time.Minute

// gone is an account somebody lost since the last look: deleted, or a new UUID. They
// may have been let in just before, and who is online comes in up to 15 s late.
type gone struct {
	name, email string
	from, until time.Time
}

const (
	onlineLate = 30 * time.Second // after a cut, until nobody is online by mistake
	goneWatch  = 45 * time.Second
)

// leaves notes that what m has open must end.
func (s *Service) leaves(ctx context.Context, sv server, m member) {
	s.inLine(ctx, sv, map[uint]string{m.sub.ID: m.sub.Label})
	select {
	case s.left <- struct{}{}:
	default:
	}
}

func (s *Service) inLine(ctx context.Context, sv server, names map[uint]string) {
	pid, err := s.d.Nodes.XrayPID(ctx, sv.NodeID)
	if err != nil {
		pid = 0
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	for id, name := range names {
		s.leavers[id] = leaver{name, pid}
		delete(s.in, id)
	}
}

// back forgets how somebody was kept out, for the next time. The next look may be
// too late to see that they are in.
func (s *Service) back(sv server, m member) {
	s.mu.Lock()
	defer s.mu.Unlock()
	delete(s.out, m.sub.ID)
	if m.on() {
		if s.in == nil {
			s.in = map[uint]seen{}
		}
		s.in[m.sub.ID] = seen{m.sub.Label, m.account.ID, sv.InboundID}
	}
}

// watchPeople stops people at their limit or after their last day, and ends what
// anybody who was taken out still has open.
func (s *Service) watchPeople(ctx context.Context) {
	tick := time.NewTicker(s.waits.people)
	defer tick.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
		case <-s.left:
		}
		sv := s.running()
		if sv == nil {
			s.mu.Lock()
			s.in = nil // nobody is let in
			s.mu.Unlock()
			continue
		}
		s.stopWhoIsDone(ctx)
		s.findLeavers(ctx, *sv)
		if !s.anyLeft() {
			continue
		}
		for more := true; more; {
			select {
			case <-ctx.Done():
				return
			case <-s.left:
			case <-time.After(s.waits.leave):
				more = false
			}
		}
		s.cutOpen(ctx, *sv)
	}
}

func (s *Service) anyLeft() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return len(s.leavers) > 0
}

// findLeavers finds those nobody here took out: a limit, a last day, or the page
// Subscriptions did.
func (s *Service) findLeavers(ctx context.Context, sv server) {
	everybody, err := s.members(ctx, sv)
	if err != nil {
		return
	}
	online := map[string]bool{}
	s.mu.Lock()
	for _, u := range s.out {
		online[u.email] = false
	}
	for _, g := range s.gone {
		online[g.email] = false
	}
	s.mu.Unlock()
	for _, m := range everybody {
		online[m.account.Email] = false
	}
	for email := range online {
		online[email] = s.d.Online != nil && email != "" && s.d.Online(email, sv.NodeID)
	}
	if found := s.whoLeft(sv, everybody, online); len(found) > 0 {
		s.inLine(ctx, sv, found)
	}
}

func (s *Service) whoLeft(sv server, everybody []member, online map[string]bool) map[uint]string {
	now := s.d.Now()
	s.mu.Lock()
	defer s.mu.Unlock()
	found, in, out := map[uint]string{}, map[uint]seen{}, map[uint]usage{}
	account, email := map[uint]uint{}, map[uint]string{}
	for _, m := range everybody {
		id := m.sub.ID
		email[id] = m.account.Email
		_, leaving := s.leavers[id]
		if m.on() || !m.sub.GrantsAccess() {
			account[id] = m.account.ID
		}
		if m.sub.GrantsAccess() {
			if m.on() && !leaving {
				in[id] = seen{m.sub.Label, m.account.ID, sv.InboundID}
			}
			continue
		}
		last, known := s.out[id]
		out[id] = usage{m.sub.Label, m.account.Email, m.sub.LifetimeDataUsed, last.late}
		if leaving || now.Before(last.late) {
			continue
		}
		if (known && m.sub.LifetimeDataUsed > last.moved) || (!known && online[m.account.Email]) {
			found[id] = m.sub.Label
		}
	}
	// Deleted, switched off or with another account now, on the page Subscriptions.
	for id, was := range s.in {
		if _, leaving := s.leavers[id]; !leaving && was.inbound == sv.InboundID && account[id] != was.account {
			found[id] = was.name
		}
	}
	for id, was := range s.out {
		if email[id] == was.email {
			continue
		}
		g := gone{name: was.name, email: was.email, from: now}
		if cut := was.late.Add(onlineLate - countedLate); cut.After(now) {
			g.from = cut
		}
		g.until = g.from.Add(goneWatch)
		s.gone[id] = g
	}
	for id, g := range s.gone {
		if online[g.email] && !now.Before(g.from) {
			found[id] = g.name
		}
		if found[id] != "" || now.After(g.until) {
			delete(s.gone, id)
		}
	}
	s.in, s.out = in, out
	return found
}

// cutOpen has Xray start again without the people who were taken out. Everybody
// drops for a moment, and only the others get back in. Often the new config alone
// does it; it doesn't when Xray only heard of somebody through its API.
func (s *Service) cutOpen(ctx context.Context, sv server) {
	if line, err := s.p.Lines.HomeLine(ctx); err != nil || !line.Up {
		return // Xray needs the line when it starts
	}
	if sv.VPS != nil {
		if up, _, err := s.tunnelState(ctx, sv, false); err != nil || !up {
			return
		}
	}
	ctx, end, err := s.change(ctx)
	if err != nil {
		return // a job is at work: at the next look
	}
	defer end()
	if now := s.running(); now == nil || !now.same(sv) {
		return
	}
	s.mu.Lock()
	leavers := maps.Clone(s.leavers)
	s.mu.Unlock()
	var names []string
	for _, l := range leavers {
		names = append(names, l.name)
	}
	err = s.d.Xray.PushConfigViaAgent(ctx, sv.NodeID)
	if err == nil && !s.startedWithout(ctx, sv.NodeID, leavers) {
		err = s.d.Nodes.RestartXray(ctx, sv.NodeID)
	}
	if err != nil {
		warn(err, "Can't end the connections of people who were taken out")
		return
	}
	s.mu.Lock()
	for id := range leavers {
		delete(s.leavers, id)
		u := s.out[id]
		u.late = s.d.Now().Add(countedLate)
		s.out[id] = u
	}
	s.mu.Unlock()
	slices.Sort(names)
	logger.GetLogger().WithField("people", names).Info("[HomeVPN] Xray started again to end the connections of people who were taken out")
}

// startedWithout is whether Xray started again after all of them were taken out, or
// was stopped by hand. In doubt it didn't: one start too many hurts less.
func (s *Service) startedWithout(ctx context.Context, nodeID uint, leavers map[uint]leaver) bool {
	if node, err := s.d.Nodes.GetNode(ctx, nodeID); err == nil && node.XrayStopped {
		return true
	}
	for range 2 {
		if pid, err := s.d.Nodes.XrayPID(ctx, nodeID); err == nil && pid != 0 {
			for _, l := range leavers {
				if l.pid == 0 || l.pid == pid {
					return false
				}
			}
			return true
		}
		select {
		case <-ctx.Done():
			return false
		case <-time.After(s.waits.every):
		}
	}
	return false
}
