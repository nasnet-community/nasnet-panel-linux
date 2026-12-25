package usecase

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"net/netip"
	"strings"
	"syscall"
	"time"
	"unicode"

	"github.com/nasnet-community/nasnet-panel-linux/internal/homevpn/domain"
	networkDomain "github.com/nasnet-community/nasnet-panel-linux/internal/network/domain"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/logger"
)

const (
	undoLimit = 3 * time.Minute
	maxName   = 100
)

// stage does one step. The detail is what the page puts in its sentence.
type stage struct {
	limit time.Duration
	do    func(ctx context.Context) (state domain.StepState, detail string, err error)
}

func (s *Service) stage(id domain.StepID) stage {
	switch id {
	case domain.StepModem:
		return stage{6 * time.Minute, s.openPort} // a network change may have to end first
	case domain.StepSignIn:
		return stage{6 * time.Minute, s.signIn}
	case domain.StepInstall:
		return stage{30 * time.Minute, s.install}
	case domain.StepSite:
		return stage{6 * time.Minute, s.pickSite}
	case domain.StepStart:
		return stage{3 * time.Minute, s.start}
	case domain.StepConnect:
		return stage{4 * time.Minute, s.connect}
	case domain.StepPerson:
		return stage{2 * time.Minute, s.person}
	case domain.StepTest:
		return stage{3 * time.Minute, s.test}
	}
	return stage{time.Minute, func(context.Context) (domain.StepState, string, error) {
		return "", "", fmt.Errorf("no such step: %q", id)
	}}
}

// live is how far the step under way is. It isn't worth a write.
type live struct {
	detail  string
	percent int
}

func (s *Service) progress(detail string, percent int) {
	s.mu.Lock()
	s.step = live{detail, percent}
	s.mu.Unlock()
}

// Run is the job as the page shows it.
func (s *Service) Run(ctx context.Context) (domain.Run, error) {
	if err := s.known(ctx); err != nil {
		return domain.Run{}, err
	}
	s.mu.Lock()
	v, step := s.row.copy(), s.step
	s.mu.Unlock()
	if v.Held != nil && v.Held.Request.On && !v.working() {
		out := domain.NewRun(v.Held.ID, v.Held.Request.Way, domain.PhaseHeld)
		out.Port = v.Held.Request.Port
		return out, nil
	}
	j := v.Job
	if j == nil {
		return domain.NewRun("", "", domain.PhaseIdle), nil
	}
	out := domain.Run{ID: j.ID, Way: j.Request.Way, Phase: j.Phase, Port: cmp.Or(j.Request.Port, j.New.Port), Attempt: j.Attempt, Steps: j.Steps, Error: j.Error}
	for i := range out.Steps {
		if out.Steps[i].State != domain.StepWorking {
			continue
		}
		if step.detail != "" {
			out.Steps[i].Detail = step.detail
		}
		if step.percent >= 0 && step.detail != "" {
			out.Steps[i].Percent = &step.percent
		}
	}
	if j.Phase == domain.PhaseDone && v.Server != nil && j.Person != nil {
		out.Result = s.result(ctx, *v.Server, *j.Person)
	}
	return out, nil
}

// result reads the link again each time: it is as good as a password, so it
// isn't saved with the job. Nil once the person is gone.
func (s *Service) result(ctx context.Context, sv server, who newPerson) *domain.RunResult {
	m, err := s.member(ctx, sv, who.ID)
	if err != nil {
		return nil
	}
	link, err := s.linkOf(ctx, m.account.ID)
	if err != nil {
		logger.GetLogger().WithError(err).Warn("[HomeVPN] Can't make the link of the first person")
		return nil
	}
	return &domain.RunResult{SubscriptionID: who.ID, Name: m.sub.Label, Link: link}
}

// SetUp starts the job, for the first time or to change what is there.
func (s *Service) SetUp(ctx context.Context, req domain.Request) (domain.Run, error) {
	if !req.On {
		if _, err := s.TurnOn(ctx, false); err != nil {
			return domain.Run{}, err
		}
		return s.Run(ctx)
	}
	work, end, err := s.change(ctx)
	if err != nil {
		return domain.Run{}, err
	}
	defer end()
	if s.now().Held != nil {
		return domain.Run{}, domain.ErrBusy // it starts as soon as the home network is kept
	}
	facts, err := s.facts(work)
	if err != nil {
		return domain.Run{}, err
	}
	if verdicts := networkDomain.HomeVPNVerdicts(req.Check(facts)); networkDomain.Rejected(verdicts) {
		return domain.Run{}, &Refused{Verdicts: verdicts}
	}
	if err := s.canMove(work, req); err != nil {
		return domain.Run{}, err
	}
	key := s.seenKey(req)
	if err := s.save(work, func(v *saved) { v.begin(newID(), req, "", s.d.Nodes.LocalNodeID(), key) }); err != nil {
		return domain.Run{}, err
	}
	s.audit(work, auditSetUp, req.WithoutSecrets())
	s.launch()
	return s.Run(ctx)
}

// canMove looks at another port before the one that works is touched.
func (s *Service) canMove(ctx context.Context, req domain.Request) error {
	sv := s.now().Server
	if sv == nil || sv.Way != domain.WayPublicIP || req.Way != sv.Way || req.Port == 0 || req.Port == sv.Port {
		return nil
	}
	holder, free, err := s.portHolder(ctx, req.Port)
	if err == nil && holder != "" {
		return portTaken(req.Port, holder, free)
	}
	return err
}

func (s *Service) facts(ctx context.Context) (domain.Facts, error) {
	line, err := s.p.Lines.HomeLine(ctx)
	if err != nil {
		return domain.Facts{}, err
	}
	now, err := s.Answers(ctx)
	if err != nil {
		return domain.Facts{}, err
	}
	return domain.Facts{
		HomeLine: line.InterfaceID != 0, NeedsLogin: s.NeedsLogin, Now: now,
		InIran: func(ip netip.Addr) bool { return s.p.InIran(ctx, ip) },
	}, nil
}

// begin puts a new job in the row. What a failed one left is used again when it
// fits, and taken away later when it doesn't. hostKey is what somebody saw in the
// check of a VPS: from now on only that one gets the login.
func (v *saved) begin(id string, req domain.Request, setupRun string, router uint, hostKey string) {
	req = *req.WithoutSecrets()
	j := &job{
		ID: id, SetupRun: setupRun, Request: req, Phase: domain.PhaseWorking, Attempt: 1,
		Steps: domain.NewRun("", req.Way, "").Steps, Person: &newPerson{Name: cleanName(req.Person)},
	}
	same := func(sv *server) bool {
		return sv != nil && sv.Way == req.Way && (req.Way == domain.WayPublicIP || sv.onVPS(req.VPS.Address))
	}
	last := v.Job
	if last != nil && (last.Phase == domain.PhaseDone || last.Again) {
		last = nil
	}
	switch {
	case same(v.Server):
		j.New, j.Again = *v.Server, true
	case last != nil && same(&last.New):
		j.New, last = last.New, nil
		if on := j.New.VPS; hostKey != "" && on != nil && on.Ready && req.Port != 0 && req.Port != j.New.Port {
			on.Ready, on.Begun = false, true // only an install opens another port there
		}
	default:
		j.New = server{Way: req.Way}
		if req.Way == domain.WayPublicIP {
			j.New.NodeID = router
		} else {
			j.New.VPS = newVPS(*req.VPS)
		}
	}
	if last != nil && last.New.there() {
		v.Down = append(v.Down, last.New)
	}
	if j.New.VPS != nil && !j.New.VPS.Ready {
		j.New.VPS.way(req.VPS.SSHPort, req.VPS.User)
		if hostKey != "" {
			j.New.VPS.HostKey = hostKey
		}
	}
	j.asked()
	v.Job = j
}

// asked puts the answers into the server that is to be.
func (j *job) asked() {
	j.New.Off = false
	if j.Request.Way == domain.WayPublicIP {
		j.New.Domain = strings.ToLower(j.Request.Host)
	}
}

// cleanName fits a person's name into a label.
func cleanName(name string) string {
	name = strings.TrimSpace(strings.Map(func(r rune) rune {
		if unicode.IsControl(r) {
			return ' '
		}
		return r
	}, name))
	if r := []rune(name); len(r) > maxName {
		name = strings.TrimSpace(string(r[:maxName]))
	}
	return name
}

// Retry goes on with a job that failed, with a new login if one is given.
func (s *Service) Retry(ctx context.Context, user string, login domain.Login) (domain.Run, error) {
	work, end, err := s.change(ctx)
	if err != nil {
		return domain.Run{}, err
	}
	defer end()
	if s.now().Held != nil {
		return domain.Run{}, domain.ErrBusy
	}
	j := s.now().Job
	if j == nil {
		return domain.Run{}, domain.ErrNotSetUp
	}
	if j.Phase == domain.PhaseDone {
		return s.Run(ctx)
	}
	if on := j.New.VPS; on != nil && !on.Ready {
		if user == "" {
			user = on.User
		}
		if !login.Empty() {
			s.logins.put(domain.VPSAccess{Address: on.Address, SSHPort: on.SSHPort, User: user, HostKey: on.HostKey, Login: login})
		} else if _, ok := s.logins.at(on.Address.String()); !ok {
			return domain.Run{}, domain.Fail(domain.CodeVPSLoginGone, nil, nil)
		}
	}
	err = s.save(work, func(v *saved) {
		j := v.Job
		if j.Again && v.Server != nil {
			// Somebody may have changed the server since.
			site := v.Server.Site
			if j.Error != nil && j.Error.Code == domain.CodeNoSite {
				site = j.New.Site
			}
			j.New = *v.Server
			j.New.Site = site
			j.asked()
		}
		j.Phase, j.Error, j.Broke = domain.PhaseWorking, nil, nil
		j.Attempt++
		if j.New.VPS != nil && !j.New.VPS.Ready && !login.Empty() {
			j.New.VPS.User = user
		}
		j.again()
	})
	if err != nil {
		return domain.Run{}, err
	}
	s.audit(work, auditRetry, map[string]any{"way": j.Request.Way})
	s.launch()
	return s.Run(ctx)
}

// again readies the steps for another try. What the last one found or installed
// still counts, the rest is quick and runs once more.
func (j *job) again() {
	there := map[domain.StepID]bool{
		domain.StepModem: j.New.Modem != nil, domain.StepSite: j.New.Site != nil,
		domain.StepSignIn: j.New.installed(), domain.StepInstall: j.New.installed(),
	}
	for i, step := range j.Steps {
		if j.Again || !there[step.ID] || !j.did(step.ID) {
			j.Steps[i] = domain.Step{ID: step.ID, State: domain.StepNext}
		}
	}
}

func (j *job) did(id domain.StepID) bool {
	for _, step := range j.Steps {
		if step.ID == id {
			return step.State == domain.StepOK || step.State == domain.StepWarn
		}
	}
	return false
}

// launch starts the job in the row. The caller has the turn.
func (s *Service) launch() {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.base == nil || s.stopped || s.job != nil {
		return
	}
	ctx, cancel := context.WithCancel(s.base)
	me := &running{cancel: cancel, done: make(chan struct{})}
	s.job, s.step, s.told = me, live{}, newKey{}
	s.dropCheck()
	s.logins.use()
	go func() {
		defer close(me.done)
		defer cancel()
		s.work(ctx)
		s.mu.Lock()
		s.job = nil
		s.mu.Unlock()
		s.sweep(ctx)
	}()
}

func (s *Service) work(ctx context.Context) {
	j := s.now().Job
	if j.Broke != nil {
		s.takeBack(ctx, j.Broke)
		return
	}
	if j.Request.Way == domain.WayPublicIP && j.did(domain.StepModem) {
		// The modem's port isn't kept over a restart.
		s.reopenLater(s.patiently(ctx, func() error { return s.reopen(ctx, j.New) }))
	}
	for {
		id, err := s.nextStep(ctx)
		if err == nil && id == "" {
			if err = s.finish(ctx); err == nil {
				return
			}
			id = domain.StepTest
		}
		if err == nil {
			err = s.runStep(ctx, id)
		}
		if ctx.Err() != nil {
			return // the panel stops; the next start goes on here
		}
		if err != nil {
			s.fail(ctx, id, err)
			return
		}
	}
}

// nextStep is the first one that isn't done, empty when all are.
func (s *Service) nextStep(ctx context.Context) (id domain.StepID, err error) {
	s.progress("", -1)
	err = s.saveJob(ctx, func(j *job) {
		for i := range j.Steps {
			if st := j.Steps[i].State; st == domain.StepOK || st == domain.StepWarn {
				continue
			}
			id = j.Steps[i].ID
			j.Steps[i] = domain.Step{ID: id, State: domain.StepWorking}
			return
		}
	})
	return id, err
}

// tooLong is what a step that never ends most likely means.
var tooLong = map[domain.StepID]domain.Code{
	domain.StepModem: domain.CodeInternal, domain.StepSite: domain.CodeNoSite, domain.StepStart: domain.CodeStartFailed,
	domain.StepSignIn: domain.CodeVPSUnreachable, domain.StepInstall: domain.CodeVPSUnreachable,
	domain.StepConnect: domain.CodeTunnelDown, domain.StepPerson: domain.CodeInternal, domain.StepTest: domain.CodeInternal,
}

func (s *Service) runStep(ctx context.Context, id domain.StepID) error {
	todo := s.stage(id)
	stepCtx, cancel := context.WithTimeout(ctx, todo.limit)
	defer cancel()
	var state domain.StepState
	var detail string
	err := guard(func() (err error) {
		state, detail, err = todo.do(stepCtx)
		return err
	})
	if err != nil {
		if stepCtx.Err() != nil && problem(err).Code == domain.CodeInternal {
			return domain.Fail(tooLong[id], nil, err)
		}
		return err
	}
	return s.saveJob(ctx, func(j *job) {
		for i := range j.Steps {
			if j.Steps[i].ID == id {
				j.Steps[i] = domain.Step{ID: id, State: state, Detail: detail}
			}
		}
	})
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

// finish makes the new server the one there is.
func (s *Service) finish(ctx context.Context) error {
	v := s.now()
	everybody, err := s.peopleOn(ctx, v.Job.New)
	if err != nil {
		return err
	}
	err = s.save(ctx, func(v *saved) {
		j, old := v.Job, v.Server
		next := j.New
		if old != nil && !j.Again {
			v.Down = append(v.Down, *old)
		}
		if old != nil && (j.OldCodesEnd || !j.Again || !old.sameWayIn(next)) {
			v.NewCodes = with(v.NewCodes, everybody...)
		}
		v.Server, j.Phase = &next, domain.PhaseDone
	})
	if err != nil {
		return err
	}
	s.logins.wipe()
	logger.GetLogger().WithField("way", v.Job.Request.Way).Info("[HomeVPN] The VPN server is set up")
	return nil
}

// problem gives a failure its code.
func problem(err error) *domain.Problem {
	p := domain.ProblemOf(err)
	if p.Code == domain.CodeInternal && outOfRoom(err) {
		return domain.Fail(domain.CodeNoDisk, nil, err)
	}
	return p
}

func outOfRoom(err error) bool {
	return errors.Is(err, syscall.ENOSPC) || strings.Contains(strings.ToLower(err.Error()), "no space left on device")
}

func (s *Service) fail(ctx context.Context, step domain.StepID, err error) {
	p := s.logins.clean(problem(err))
	logger.GetLogger().WithError(p.Cause).WithField("step", step).WithField("code", p.Code).
		Error("[HomeVPN] The VPN server couldn't be set up")
	switch p.Code {
	case domain.CodeNoSite:
		step = domain.StepSite // the start may be the one that finds out
	case domain.CodeTunnelDown:
		p.Params = domain.Params{"port": s.now().Job.New.Port} // the provider's firewall may hold it
	}
	broke := p.At(step)
	s.mustSave(ctx, func(v *saved) { v.Job.Broke = broke })
	s.takeBack(ctx, broke)
}

// takeBack undoes what this attempt made and says why.
func (s *Service) takeBack(ctx context.Context, broke *domain.RunError) {
	undo, cancel := context.WithTimeout(context.WithoutCancel(ctx), undoLimit)
	defer cancel()
	if err := guard(func() error { return s.undo(undo) }); err != nil {
		logger.GetLogger().WithError(err).Error("[HomeVPN] Part of the VPN server couldn't be taken back; trying again later")
		s.tryLater()
	}
	phase := domain.PhaseFailed
	if broke.Code == domain.CodeVPSLogin || broke.Code == domain.CodeVPSLoginGone {
		phase = domain.PhaseNeedsLogin
	}
	s.mustSave(ctx, func(v *saved) {
		j := v.Job
		if broke.Code == domain.CodeNoSite {
			j.New.Site = nil
		}
		failed := false
		for i := range j.Steps {
			step := &j.Steps[i]
			if failed = failed || step.ID == broke.Step; failed {
				*step = domain.Step{ID: step.ID, State: domain.StepNext}
			}
			if step.ID == broke.Step {
				step.State = domain.StepFailed
			}
		}
		j.Phase, j.Error, j.Broke = phase, broke, nil
	})
	if broke.Code == domain.CodeVPSLogin {
		s.logins.wipe()
	} else {
		s.logins.release()
	}
}

// mustSave changes the row even when it can't be written: a job nobody can end
// would block everything until the next start.
func (s *Service) mustSave(ctx context.Context, change func(*saved)) {
	err := s.save(ctx, change)
	if err == nil {
		return
	}
	logger.GetLogger().WithError(err).Error("[HomeVPN] Can't write down how the VPN server is doing")
	s.mu.Lock()
	change(&s.row)
	s.mu.Unlock()
}
