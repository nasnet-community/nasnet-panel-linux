package usecase

import (
	"context"
	"errors"
	"fmt"
	"slices"

	nodeDomain "github.com/nasnet-community/nasnet-panel-linux/internal/node/domain"
	settingDomain "github.com/nasnet-community/nasnet-panel-linux/internal/setting/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/setup/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/setup/system"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/logger"
	"gorm.io/gorm"
)

// newestPeople is how far back an undo looks for a person without a known id.
const newestPeople = 50

var errPanelStopped = errors.New("the panel stopped during the setup")

// resume takes back a setup the panel didn't live to finish.
func (s *ServerSetup) resume(ctx context.Context) {
	l, err := s.readLedger(ctx)
	if err != nil {
		logger.GetLogger().WithError(err).Error("[Setup] Can't read whether a setup was left unfinished")
		return
	}
	if l.Run == nil {
		return
	}
	if len(l.Run.Steps) == 0 {
		// Only a certificate: the wizard has nothing to say about it.
		if _, end, err := s.claimCertificate(); err == nil {
			defer end()
			s.undo()
		}
		return
	}
	run := domain.ServerRun{ID: l.Run.ID, Phase: domain.PhaseApplying, Steps: []domain.RunStep{}}
	at := 0
	for i, id := range l.Run.Steps {
		if id == l.Run.At {
			at = i
		}
		run.Steps = append(run.Steps, domain.RunStep{ID: id, State: domain.StepNext})
	}
	// Somebody who applies again already clears up first.
	_, end, err := s.claim(run)
	if err != nil {
		return
	}
	defer end()
	s.fail(at, errPanelStopped)
}

// takeBack undoes the run on record, the last thing first. What is done gets
// crossed off at once; the rest stays on record for the next try.
func (s *ServerSetup) takeBack(ctx context.Context) error {
	l, err := s.readLedger(ctx)
	if err != nil || l.Run == nil {
		return err
	}
	u := l.Run
	err = s.undoParts(ctx, u)
	freed := s.changeLedger(ctx, func(l *ledger) {
		for _, r := range u.Ports {
			// Closed before, so closed again. An old certificate that couldn't
			// renew itself would keep it open.
			if r.Port == acmePort && !slices.Contains(l.Ports, r) && !s.inUse(r.Port) && s.d.Firewall.Remove(ctx, r) == nil {
				continue
			}
			l.Ports = withRules(l.Ports, []system.Rule{r})
		}
		if l.Run != nil {
			l.Run.Ports = nil
		}
	})
	left := errors.Join(err, freed, s.closeUnused(ctx))
	if err == nil && freed == nil {
		// Last, so that a power cut before this makes the next start look again.
		left = errors.Join(left, s.changeLedger(ctx, func(l *ledger) { l.Run = nil }))
	}
	return left
}

// undoParts stops at the first failure: each part stands on the ones below it.
func (s *ServerSetup) undoParts(ctx context.Context, u *unfinished) error {
	parts := []struct {
		name  string
		there bool
		undo  func(context.Context, *unfinished) error
		cross func(*unfinished)
	}{
		{"person", u.Person != nil, s.removePerson, func(u *unfinished) { u.Person = nil }},
		{"connection", u.Connection != "", s.removeConnection, func(u *unfinished) { u.Connection = "" }},
		{"address", u.Address != nil, s.restoreAddress, func(u *unfinished) { u.Address = nil }},
		{"certificate", u.Certificate != "", s.removeCertificate, func(u *unfinished) { u.Certificate = "" }},
	}
	for _, p := range parts {
		if !p.there {
			continue
		}
		err := guard(func() error { return p.undo(ctx, u) })
		if err == nil {
			err = s.note(ctx, u.ID, p.cross)
		}
		if err != nil {
			return fmt.Errorf("take back the %s: %w", p.name, err)
		}
	}
	return nil
}

// guard keeps a panic from taking the panel down, and again at every start.
func guard(do func() error) (err error) {
	defer func() {
		if r := recover(); r != nil {
			err = fmt.Errorf("panic: %v", r)
		}
	}()
	return do()
}

func (s *ServerSetup) removePerson(ctx context.Context, u *unfinished) error {
	id := u.Person.ID
	if id == 0 {
		var err error
		if id, err = s.findPerson(ctx, u); err != nil || id == 0 {
			return err
		}
	}
	if _, err := s.d.Subs.GetByID(ctx, id); errors.Is(err, gorm.ErrRecordNotFound) {
		return nil
	} else if err != nil {
		return err
	}
	devices, err := s.d.Devices.ListDevices(ctx, id)
	if err != nil {
		return err
	}
	var failed []error
	for _, d := range devices {
		failed = append(failed, s.d.Devices.RemoveDevice(ctx, id, d.ID))
	}
	// Telling Xray may fail while the device itself is gone, and that is enough.
	if devices, err = s.d.Devices.ListDevices(ctx, id); err != nil || len(devices) > 0 {
		return errors.Join(append(failed, err)...)
	}
	return s.d.Remove.DeleteSubscription(ctx, id)
}

// nextPerson is what goes on record right before a person is added.
func (s *ServerSetup) nextPerson(ctx context.Context, run, name string) (*newPerson, error) {
	people, err := s.d.Subs.ListAllSubscriptions(ctx, "", 0, newestPeople)
	if err != nil {
		return nil, err
	}
	out := &newPerson{Mark: personMark(run, name)}
	for _, p := range people {
		out.After = max(out.After, p.ID)
	}
	return out, nil
}

// findPerson looks for a person of this run whose id was never written down.
func (s *ServerSetup) findPerson(ctx context.Context, u *unfinished) (uint, error) {
	in, err := s.connectionByTag(ctx, u.Connection)
	if err != nil {
		return 0, err
	}
	people, err := s.d.Subs.ListAllSubscriptions(ctx, "", 0, newestPeople)
	if err != nil {
		return 0, err
	}
	for _, p := range people {
		if p.ID <= u.Person.After || !p.IsManual || personMark(u.ID, p.Label) != u.Person.Mark {
			continue
		}
		accounts, err := s.d.Accounts.ListAccountsBySubscription(ctx, p.ID)
		if err != nil {
			return 0, err
		}
		elsewhere := false
		for _, a := range accounts {
			elsewhere = elsewhere || in == nil || a.InboundID != in.ID
		}
		if !elsewhere {
			return p.ID, nil
		}
	}
	return 0, nil
}

func (s *ServerSetup) connectionByTag(ctx context.Context, tag string) (*nodeDomain.Inbound, error) {
	inbounds, err := s.d.Nodes.ListInbounds(ctx, s.d.Nodes.LocalNodeID())
	if err != nil {
		return nil, err
	}
	for _, in := range inbounds {
		if in.Tag == tag {
			return in, nil
		}
	}
	return nil, nil
}

func (s *ServerSetup) removeConnection(ctx context.Context, u *unfinished) error {
	in, err := s.connectionByTag(ctx, u.Connection)
	if err != nil || in == nil {
		return err
	}
	return s.d.Nodes.DeleteInbound(ctx, in.ID)
}

func (s *ServerSetup) restoreAddress(ctx context.Context, u *unfinished) error {
	now, err := s.d.Settings.GetByKey(ctx, settingDomain.PublicAddressKey)
	if err != nil || now != u.Address.New {
		return err // never written, or changed by somebody since
	}
	return s.putAddress(ctx, u.Address.Old)
}

func (s *ServerSetup) putAddress(ctx context.Context, v string) error {
	return s.d.Settings.UpdateMany(ctx, []*settingDomain.Setting{{Key: settingDomain.PublicAddressKey, Value: v}})
}

func (s *ServerSetup) removeCertificate(ctx context.Context, u *unfinished) error {
	cert, err := s.d.Certs.GetByDomain(ctx, u.Certificate)
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return nil
	}
	if err != nil {
		return err
	}
	if cert == nil || !cert.IsAutoIssued {
		return nil
	}
	return s.d.Certs.Delete(ctx, cert.ID)
}
