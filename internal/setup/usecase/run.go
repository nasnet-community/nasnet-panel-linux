package usecase

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"

	"github.com/google/uuid"
	auditDomain "github.com/nasnet-community/nasnet-panel-linux/internal/audit/domain"
	nodeUC "github.com/nasnet-community/nasnet-panel-linux/internal/node/usecase"
	settingDomain "github.com/nasnet-community/nasnet-panel-linux/internal/setting/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/setup/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/setup/system"
	subUsecase "github.com/nasnet-community/nasnet-panel-linux/internal/subscription/usecase"
	wgUsecase "github.com/nasnet-community/nasnet-panel-linux/internal/wireguard/usecase"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/acme"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/logger"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/publicaddr"
)

const (
	applyTimeout  = 5 * time.Minute // a certificate can take a while
	undoTimeout   = time.Minute
	commitTimeout = 10 * time.Second
	answerTimeout = 25 * time.Second
)

// stepError is a failure with words for the person at the screen.
type stepError struct {
	message string
	key     string // of the panel's own text for it, if there is one
	params  map[string]any
	holder  string
	free    int
	cause   error
}

func (e *stepError) Error() string {
	if e.cause != nil {
		return e.message + " " + e.cause.Error()
	}
	return e.message
}

func (e *stepError) Unwrap() error { return e.cause }

// job is one apply under way.
type job struct {
	s    *ServerSetup
	id   string
	plan *domain.ServerPlan
	conn connection
	by   domain.Actor

	opened string

	certID    uint
	inboundID uint
	target    string
	result    domain.RunResult

	tool   system.Tool // the firewall nobody could read
	byHand []string    // what opens the ports there
}

type step struct {
	id string
	do func(context.Context) error
}

// Apply checks the answers and starts the work. The plan comes back with
// ErrRejected when an answer has to change. opened is the URL the panel is open
// at, for one that has none in its settings.
func (s *ServerSetup) Apply(ctx context.Context, req domain.ServerSetupRequest, by domain.Actor, opened string) (domain.ServerRun, *domain.ServerPlan, error) {
	if s.Run().Phase == domain.PhaseApplying {
		return domain.ServerRun{}, nil, domain.ErrRunning
	}
	plan, err := s.Plan(ctx, req)
	if err != nil {
		return domain.ServerRun{}, plan, err
	}
	if slices.ContainsFunc(plan.Verdicts, func(v domain.Verdict) bool {
		return v.Level == domain.LevelReject && v.Rule != rulePortTaken
	}) {
		return domain.ServerRun{}, plan, domain.ErrRejected
	}

	j := &job{s: s, id: uuid.NewString(), plan: plan, conn: connections[plan.Connection.Type], by: by, opened: opened}
	steps := j.steps()
	run := domain.ServerRun{ID: j.id, Phase: domain.PhaseApplying, Steps: []domain.RunStep{}}
	for _, st := range steps {
		run.Steps = append(run.Steps, domain.RunStep{ID: st.id, State: domain.StepNext})
	}
	work, end, err := s.claim(run)
	if err != nil {
		return domain.ServerRun{}, nil, err
	}
	// What it saves on the way is theirs as well.
	work = auditDomain.WithActor(work, auditDomain.Actor{Name: by.Name, IP: by.IP, RequestID: by.RequestID})
	go func() {
		defer end()
		j.work(work, steps)
	}()
	return s.Run(), plan, nil
}

// Run returns the last apply, or an idle one.
func (s *ServerSetup) Run() domain.ServerRun {
	s.mu.Lock()
	defer s.mu.Unlock()
	r := s.run
	r.Steps = slices.Clone(r.Steps)
	return r
}

// steps are in the order they happen. The person comes after the start: a
// person can only be added to a connection that exists.
func (j *job) steps() []step {
	out := []step{{domain.StepKeys, j.keys}, {domain.StepPort, j.port}}
	// After the port: a taken one is the likeliest failure, and only a few
	// certificates a week are given out for the same domain.
	if j.plan.Certificate {
		out = append(out, step{domain.StepCertificate, j.certificate})
	}
	return append(out,
		step{domain.StepStart, j.start},
		step{domain.StepPerson, j.person},
		step{domain.StepAnswer, j.answer})
}

func (j *job) set(i int, st domain.StepState) {
	j.s.mu.Lock()
	j.s.run.Steps[i].State = st
	j.s.mu.Unlock()
}

func (j *job) work(ctx context.Context, steps []step) {
	ids := make([]string, len(steps))
	for i, st := range steps {
		ids[i] = st.id
	}
	at, err := 0, j.s.begin(ctx, j.id, ids)
	for i := 0; err == nil && i < len(steps); i++ {
		at = i
		j.set(i, domain.StepWorking)
		if err = j.do(ctx, steps[i]); err == nil {
			j.set(i, domain.StepOK)
		}
	}
	if err == nil {
		err = j.commit(ctx)
	}
	if err != nil {
		j.s.fail(at, err)
		return
	}

	// Counting starts now, so the self-check above isn't taken for a phone.
	j.s.d.Counter.Packets(ctx, j.conn.on(j.plan.Connection.Port)[0])
	if len(j.byHand) > 0 {
		// Nobody gets through before that, so it goes before any other warning.
		j.result.Warning = cantRead(j.tool, j.byHand)
	}
	j.s.mu.Lock()
	j.s.run.Phase, j.s.run.Result = domain.PhaseDone, &j.result
	j.s.mu.Unlock()
}

// do keeps a panic in one step from leaving the run stuck.
func (j *job) do(ctx context.Context, st step) error {
	return guard(func() error {
		if err := j.note(ctx, func(u *unfinished) { u.At = st.id }); err != nil {
			return err
		}
		return st.do(ctx)
	})
}

func (j *job) note(ctx context.Context, change func(*unfinished)) error {
	return j.s.note(ctx, j.id, change)
}

// commit is the one write that makes the setup final. Before it everything is
// taken back, after it nothing is.
func (j *job) commit(ctx context.Context) error {
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), commitTimeout)
	defer cancel()
	j.s.books.Lock()
	defer j.s.books.Unlock()
	l, err := j.s.readLedger(ctx)
	if err != nil {
		return err
	}
	l.keep()
	if j.s.d.Role != domain.RoleServer || j.s.d.State == nil {
		return j.s.saveLedger(ctx, l)
	}
	row, err := l.row()
	if err != nil {
		return err
	}
	return j.s.d.State.markApplied(ctx, "", j.by, row)
}

// fail takes everything back and says what went wrong at step at.
func (s *ServerSetup) fail(at int, err error) {
	run := s.Run()
	out := &domain.RunError{Message: "This step failed. The panel's log has the details."}
	if at < len(run.Steps) {
		out.Step = run.Steps[at].ID
	}
	log := logger.GetLogger().WithField("step", out.Step)
	log.WithError(err).Error("[Setup] The VPN server setup didn't finish; undoing it")

	var se *stepError
	switch {
	case errors.Is(err, errPanelStopped) || s.stopping():
		out.Message = "The panel stopped before the setup was finished. Try again."
	case errors.As(err, &se):
		out.Message, out.Holder, out.FreePort = se.message, se.holder, se.free
		out.Key, out.Params = se.key, se.params
	}
	out.Message += s.undo()

	s.mu.Lock()
	defer s.mu.Unlock()
	for i := range s.run.Steps {
		switch {
		case i < at:
			s.run.Steps[i].State = domain.StepUndone
		case i == at:
			s.run.Steps[i].State = domain.StepFailed
		}
	}
	s.run.Phase, s.run.Error = domain.PhaseFailed, out
}

// undo takes the run on record back, and says so when a part of it stays.
func (s *ServerSetup) undo() string {
	// The run's own time may be what ran out.
	ctx, cancel := context.WithTimeout(context.WithoutCancel(s.d.Base), undoTimeout)
	defer cancel()
	if err := s.takeBack(ctx); err != nil {
		logger.GetLogger().WithError(err).Error("[Setup] Part of the setup couldn't be undone")
		return " Some of it is still there; the panel removes it at its next start."
	}
	return ""
}

// keys picks the cover site and makes sure keys can be made at all.
func (j *job) keys(ctx context.Context) error {
	if j.plan.Connection.Type == domain.TypeVLESSReality {
		site := j.plan.Connection.Target
		if site == "" { // the plan stopped at the port, before this check
			var err error
			if site, err = j.s.cover.pick(ctx); err != nil {
				return &stepError{message: "None of the well-known sites this connection borrows its look from answered this server.", cause: err}
			}
			j.plan.Connection.Target = site
		}
		j.target = site
	}
	return nil
}

func (j *job) certificate(ctx context.Context) error {
	name := j.plan.Address.Value
	if holder, held := j.s.d.Ports.Holder(acmePort); held {
		return &stepError{message: fmt.Sprintf("Making the certificate needs port 80 for a moment, and %s uses it.", holderName(holder)), holder: holder}
	}
	old, err := j.s.d.Certs.GetByDomain(ctx, name)
	if err != nil {
		old = nil
	}
	if old != nil && (!old.IsAutoIssued || old.ChallengeType == acme.ChallengeDNS01) {
		return &stepError{message: fmt.Sprintf("The saved certificate for %s has run out. Replace or delete it first.", name)}
	}
	// It stays open: the certificate renews itself the same way.
	err = j.open(ctx, acmePort)
	if errors.Is(err, system.ErrDenied) {
		return &stepError{
			message: fmt.Sprintf("Making the certificate for %s needs port 80, and this server's firewall has a rule that refuses it. Allow port 80 in the firewall, then try again.", name),
			key:     domain.KeyPortDeniedCertificate, params: map[string]any{"port": acmePort.Number, "domain": name}, cause: err,
		}
	}
	if err != nil {
		return err
	}
	// The old one would be in the way of a new one.
	if old != nil {
		if err := j.s.d.Certs.RenewCertificate(ctx, old.ID); err != nil {
			return certError(name, err)
		}
		j.certID = old.ID
		return nil
	}
	if err := j.note(ctx, func(u *unfinished) { u.Certificate = name }); err != nil {
		return err
	}
	cert, err := j.s.d.Certs.IssueCertHTTP01(ctx, name, name)
	if err != nil {
		return certError(name, err)
	}
	j.certID = cert.ID
	return nil
}

func certError(name string, err error) error {
	return &stepError{message: fmt.Sprintf("The certificate for %s couldn't be made. %s", name, whyNoCertificate(err)), cause: err}
}

func (j *job) port(ctx context.Context) error {
	port := j.plan.Connection.Port
	inbounds, err := j.s.d.Nodes.ListInbounds(ctx, j.s.d.Nodes.LocalNodeID())
	if err != nil {
		return err
	}
	if holder, held := j.s.portHolder(j.conn, inbounds, port); held {
		return &stepError{message: portTaken(port, holder), holder: holder, free: j.s.freePort(ctx, j.conn, inbounds, port)}
	}
	for _, p := range j.conn.on(port) {
		err := j.open(ctx, p)
		if errors.Is(err, system.ErrDenied) {
			return &stepError{
				message: fmt.Sprintf("This server's firewall has a rule that refuses port %d. Allow port %d in the firewall, or pick another port.", port, port),
				key:     domain.KeyPortDenied, params: map[string]any{"port": port},
				free: j.s.freePort(ctx, j.conn, inbounds, port), cause: err,
			}
		}
		if err != nil {
			return err
		}
	}
	return nil
}

// open lets p through the firewall that is on, if any.
func (j *job) open(ctx context.Context, p system.Port) error {
	if j.s.d.Role == domain.RoleRouter {
		return nil
	}
	if err := j.addRules(ctx, p); err != nil {
		return &stepError{message: fmt.Sprintf("Port %d couldn't be opened in this server's firewall.", p.Number), cause: err}
	}
	return nil
}

func (j *job) addRules(ctx context.Context, p system.Port) error {
	fw := j.s.d.Firewall
	tool := fw.Detect(ctx)
	rules, err := fw.Missing(ctx, tool, p)
	if errors.Is(err, system.ErrUnreadable) {
		j.tool, j.byHand = tool, append(j.byHand, tool.ByHand(p))
		logger.GetLogger().WithError(err).Warnf("[Setup] Port %s has to be opened by hand", p)
		return nil
	}
	if err != nil || len(rules) == 0 {
		return err
	}
	if err := j.note(ctx, func(u *unfinished) { u.Ports = withRules(u.Ports, rules) }); err != nil {
		return err
	}
	for _, r := range rules {
		if err := fw.Add(ctx, r); err != nil {
			return err
		}
	}
	return nil
}

func (j *job) start(ctx context.Context) error {
	if err := j.saveAddress(ctx); err != nil {
		return err
	}
	if j.certID == 0 && j.plan.Address.Kind == domain.KindDomain {
		if cert := j.s.usableCert(ctx, j.plan.Address.Value); cert != nil {
			j.certID = cert.ID
		}
	}
	in, err := buildInbound(j.s.d.Nodes.LocalNodeID(), j.plan, j.certID)
	if err != nil {
		return err
	}
	if err := j.note(ctx, func(u *unfinished) { u.Connection = in.Tag }); err != nil {
		return err
	}
	if err := j.s.d.Nodes.AddInbound(ctx, in); err != nil {
		j.s.cover.forget()
		var port *stepError
		var cover *nodeUC.RealityDestError
		switch {
		case errors.As(err, &port):
			return port
		case errors.As(err, &cover):
			return &stepError{message: fmt.Sprintf("%s, the site this connection borrows its look from, stopped answering this server. Try again, the panel then picks another one.", j.target), cause: err}
		}
		return &stepError{message: "The connection didn't start. The panel's log has the details.", cause: err}
	}
	j.inboundID = in.ID
	return nil
}

// saveAddress puts the chosen address into every link. This server's own
// address isn't saved: links find it by themselves and follow a change. Only
// one that somebody gave the server by hand would be in the way of that.
func (j *job) saveAddress(ctx context.Context) error {
	value := j.plan.Address.Value
	if a := j.s.d.Address.Address(ctx); j.plan.Address.Kind == domain.KindIP && value == a.IP && a.Source == domain.SourceInterface && publicaddr.Reachable(value) {
		node, err := j.s.d.Nodes.GetNode(ctx, j.s.d.Nodes.LocalNodeID())
		if err != nil {
			return err
		}
		if node.IP == value || publicaddr.IsLoopback(node.IP) {
			value = ""
		}
	}
	old, err := j.s.d.Settings.GetByKey(ctx, settingDomain.PublicAddressKey)
	if err != nil || old == value {
		return err
	}
	if err := j.note(ctx, func(u *unfinished) { u.Address = &addressChange{Old: old, New: value} }); err != nil {
		return err
	}
	return j.s.putAddress(ctx, value)
}

func (j *job) person(ctx context.Context) error {
	req := &subUsecase.ManualSubscriptionRequest{
		Label:      j.plan.Person.Name,
		InboundIDs: []uint{j.inboundID},
		DataLimit:  j.plan.Person.DataLimitBytes,
	}
	if j.plan.Person.Days > 0 {
		end := j.s.d.Now().AddDate(0, 0, j.plan.Person.Days)
		req.EndDate = &end
	}
	failed := func(err error) error {
		return &stepError{message: j.plan.Person.Name + " couldn't be added. The panel's log has the details.", cause: err}
	}
	who, err := j.s.nextPerson(ctx, j.id, req.Label)
	if err != nil {
		return failed(err)
	}
	if err := j.note(ctx, func(u *unfinished) { u.Person = who }); err != nil {
		return failed(err)
	}
	sub, _, err := j.s.d.Subs.CreateManual(ctx, req)
	if err != nil {
		return failed(err)
	}
	if err := j.note(ctx, func(u *unfinished) { u.Person.ID = sub.ID }); err != nil {
		return failed(err)
	}

	if j.plan.Connection.Type == domain.TypeWireGuard {
		if _, err := j.s.d.Devices.CreateDevice(ctx, sub.ID, wgUsecase.CreateDeviceInput{InboundID: j.inboundID, Label: j.plan.Person.Name}); err != nil {
			return failed(err)
		}
	}
	conf, err := j.s.d.Subs.GetSubscriptionConfig(ctx, sub.GetLinkKey())
	if err != nil {
		return failed(err)
	}
	link := firstLink(conf.Config)
	if link == "" {
		return failed(errors.New("the new person has no link"))
	}
	j.result = domain.RunResult{
		SubscriptionID: sub.ID, UUID: sub.GetLinkKey(), Name: j.plan.Person.Name,
		Link: link, SubURL: j.subURL(ctx, sub.GetLinkKey()),
		Type: j.plan.Connection.Type, Port: j.plan.Connection.Port,
	}
	return nil
}

func firstLink(config string) string {
	for _, l := range strings.Split(config, "\n") {
		if l = strings.TrimSpace(l); l != "" {
			return l
		}
	}
	return ""
}

func (j *job) subURL(ctx context.Context, key string) string {
	base := j.s.d.BaseURL
	if v, err := j.s.d.Settings.GetByKey(ctx, "app_base_url"); err == nil && v != "" {
		base = v
	}
	if base == "" {
		base = j.opened
	}
	if base == "" {
		return ""
	}
	return strings.TrimRight(publicaddr.BaseURL(base), "/") + "/sub/" + key
}

func (j *job) answer(ctx context.Context) error {
	portCtx, cancel := context.WithTimeout(ctx, answerTimeout)
	defer cancel()
	p := j.conn.on(j.plan.Connection.Port)[0]
	if err := j.s.d.Ports.Answers(portCtx, p, j.target); err != nil {
		if !j.coverIsAway(ctx, p) {
			return &stepError{message: fmt.Sprintf("The connection started, but port %d doesn't answer.", p.Number), cause: err}
		}
		j.warn(err, "The connection is ready, but %s doesn't answer this server right now. Phones can only connect while that site answers.", j.target)
		return nil
	}
	err := j.tryLink(ctx)
	if errors.Is(err, errUntested) {
		j.warn(err, "The connection is ready, but the link of %s couldn't be tested, because the sites used for the test didn't answer this server.", j.result.Name)
		return nil
	}
	if err != nil {
		return &stepError{message: fmt.Sprintf("The connection started, but a test with the link of %s didn't get through.", j.result.Name), cause: err}
	}
	return nil
}

func (j *job) warn(cause error, message string, about string) {
	j.result.Warning = fmt.Sprintf(message, about)
	logger.GetLogger().WithError(cause).Warn("[Setup] " + j.result.Warning)
}

// coverIsAway is whether the port is fine and only the site behind it is silent:
// with REALITY it is that site's handshake that comes back.
func (j *job) coverIsAway(ctx context.Context, p system.Port) bool {
	if j.target == "" || ctx.Err() != nil {
		return false
	}
	portCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	if j.s.d.Ports.Answers(portCtx, p, "") != nil {
		return false
	}
	checkCtx, stop := context.WithTimeout(ctx, coverWait)
	defer stop()
	report, err := j.s.cover.check(checkCtx, j.target)
	if ctx.Err() != nil || (err == nil && coverPasses(report)) {
		return false
	}
	j.s.cover.forget()
	return true
}
