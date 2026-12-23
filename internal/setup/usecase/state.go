package usecase

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"
	"sync"
	"time"

	auditDomain "github.com/nasnet-community/nasnet-panel-linux/internal/audit/domain"
	settingDomain "github.com/nasnet-community/nasnet-panel-linux/internal/setting/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/setup/domain"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/events"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/logger"
	"gorm.io/gorm"
)

const maxStepLen = 64

// Seed writes the setup rows this database doesn't have yet. It has to run
// before the default settings do: an empty table is how a new install looks.
// hasLines says whether a router already has a line; nil on a VPN server.
func Seed(ctx context.Context, repo settingDomain.SettingRepository, hasLines func(context.Context) (bool, error)) error {
	rows, err := repo.GetAll(ctx)
	if err != nil {
		return fmt.Errorf("read settings: %w", err)
	}
	have := make(map[string]bool, len(rows))
	for _, r := range rows {
		have[r.Key] = true
	}

	fresh := len(rows) == 0
	mode, state := domain.ModeEasy, domain.WizardNotStarted
	if !fresh {
		mode, state = domain.ModeAdvanced, domain.WizardDone
		if hasLines != nil && !have[settingDomain.SetupStateKey] {
			switch ok, err := hasLines(ctx); {
			case err != nil:
				logger.GetLogger().WithError(err).Warn("[Setup] Can't read this router's lines; its setup counts as done")
			case !ok:
				state = domain.WizardSkipped
			}
		}
	}

	var missing []*settingDomain.Setting
	for _, s := range []*settingDomain.Setting{
		settingDomain.SetupSetting(settingDomain.PanelModeKey, string(mode)),
		settingDomain.SetupSetting(settingDomain.SetupStateKey, string(state)),
		settingDomain.SetupSetting(settingDomain.SetupStepKey, ""),
		settingDomain.SetupSetting(settingDomain.SetupKindKey, ""),
		settingDomain.SetupSetting(settingDomain.SetupFinishedAtKey, ""),
		settingDomain.SetupSetting(settingDomain.SetupNewInstallKey, fmt.Sprint(fresh)),
	} {
		if !have[s.Key] {
			missing = append(missing, s)
		}
	}
	if len(missing) == 0 {
		return nil
	}
	return repo.UpdateMany(ctx, missing)
}

// PasswordCheck reports whether the admin password is still the installer's.
type PasswordCheck interface {
	IsInstallers(ctx context.Context) bool
}

type StateDeps struct {
	Repo     settingDomain.SettingRepository
	Role     domain.Role
	Password PasswordCheck // optional
	// HasLines is Seed's question again; nil on a VPN server.
	HasLines func(context.Context) (bool, error)
	Audit    auditDomain.AuditLogUsecase
	Bus      *events.EventBus
	Now      func() time.Time
}

// StateService owns the panel's mode and the wizard's state.
type StateService struct {
	d  StateDeps
	mu sync.Mutex // one writer at a time
}

func NewStateService(d StateDeps) *StateService {
	if d.Now == nil {
		d.Now = time.Now
	}
	return &StateService{d: d}
}

func (s *StateService) Role() domain.Role { return s.d.Role }

func (s *StateService) value(ctx context.Context, key string) (string, error) {
	row, err := s.d.Repo.GetByKey(ctx, key)
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return "", nil
	}
	if err != nil {
		return "", err
	}
	return row.Value, nil
}

func (s *StateService) View(ctx context.Context) (domain.View, error) {
	v := domain.View{Role: s.d.Role}
	var vals [6]string
	for i, key := range []string{
		settingDomain.PanelModeKey, settingDomain.SetupStateKey, settingDomain.SetupStepKey,
		settingDomain.SetupKindKey, settingDomain.SetupFinishedAtKey, settingDomain.SetupNewInstallKey,
	} {
		val, err := s.value(ctx, key)
		if err != nil {
			return v, fmt.Errorf("read the setup state: %w", err)
		}
		vals[i] = val
	}
	// A backup from an older panel has no rows; it reads like that panel did.
	v.Mode, v.Wizard = domain.ModeAdvanced, domain.WizardDone
	if m := domain.Mode(vals[0]); m.Valid() {
		v.Mode = m
	}
	if w := domain.WizardState(vals[1]); w.Valid() {
		v.Wizard = w
	}
	v.Step = vals[2]
	if domain.ValidKind(vals[3]) {
		v.Setup = vals[3]
	}
	if vals[4] != "" {
		v.FinishedAt = &vals[4]
	}
	v.NewInstall = vals[5] == "true"
	if s.d.Password != nil {
		v.DefaultPassword = s.d.Password.IsInstallers(ctx)
	}
	return v, nil
}

func (s *StateService) write(ctx context.Context, values map[string]string, with ...*settingDomain.Setting) error {
	rows := slices.Clone(with)
	for k, v := range values {
		rows = append(rows, settingDomain.SetupSetting(k, v))
	}
	return s.d.Repo.UpdateMany(ctx, rows)
}

func (s *StateService) SetMode(ctx context.Context, mode domain.Mode, by domain.Actor) (domain.View, error) {
	if !mode.Valid() {
		return domain.View{}, domain.ErrBadMode
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	before, err := s.View(ctx)
	if err != nil || before.Mode == mode {
		return before, err
	}
	if err := s.write(ctx, map[string]string{settingDomain.PanelModeKey: string(mode)}); err != nil {
		return before, err
	}
	s.audit(ctx, auditDomain.AuditSetupMode, by, string(before.Mode), string(mode))
	return s.changed(ctx)
}

func (s *StateService) SetWizard(ctx context.Context, next domain.WizardState, step *string, by domain.Actor) (domain.View, error) {
	if next == domain.WizardDone {
		return domain.View{}, domain.ErrOnlyByDone
	}
	if !next.Valid() {
		return domain.View{}, domain.ErrBadWizard
	}
	if step != nil && len(*step) > maxStepLen {
		return domain.View{}, domain.ErrBadStep
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	before, err := s.View(ctx)
	if err != nil {
		return before, err
	}
	// Leaving a second run doesn't unfinish the first one.
	if next == domain.WizardSkipped && s.finished(ctx, before) {
		next = domain.WizardDone
	}
	values := map[string]string{}
	if next != before.Wizard {
		values[settingDomain.SetupStateKey] = string(next)
	}
	switch {
	case next == domain.WizardNotStarted || next == domain.WizardDone:
		if before.Step != "" {
			values[settingDomain.SetupStepKey] = ""
		}
	case step != nil && *step != before.Step:
		values[settingDomain.SetupStepKey] = *step
	}
	if len(values) == 0 {
		return before, nil
	}
	if err := s.write(ctx, values); err != nil {
		return before, err
	}
	if next == domain.WizardSkipped && before.Wizard != domain.WizardSkipped {
		s.audit(ctx, auditDomain.AuditSetupSkipped, by, string(before.Wizard), string(next))
	}
	return s.changed(ctx)
}

// finished: applied before, or a panel that was already running when this
// version arrived.
func (s *StateService) finished(ctx context.Context, v domain.View) bool {
	if v.Wizard == domain.WizardDone || v.FinishedAt != nil {
		return true
	}
	if v.NewInstall {
		return false
	}
	if s.d.HasLines == nil {
		return s.d.Role == domain.RoleServer
	}
	ok, err := s.d.HasLines(ctx)
	return err == nil && ok
}

// StartedBy keeps who pressed Apply: a router may finish after a restart, or
// from a phone nobody is logged in on.
func (s *StateService) StartedBy(ctx context.Context, name string) error {
	return s.write(ctx, map[string]string{settingDomain.SetupStartedByKey: name})
}

// MarkApplied is called by whichever setup just finished applying.
func (s *StateService) MarkApplied(ctx context.Context, kind string) error {
	name, err := s.value(ctx, settingDomain.SetupStartedByKey)
	if err != nil {
		return err
	}
	return s.markApplied(ctx, kind, domain.Actor{Name: name}, settingDomain.SetupSetting(settingDomain.SetupStartedByKey, ""))
}

// markApplied saves the rows in with along with it: all of them or none.
func (s *StateService) markApplied(ctx context.Context, kind string, by domain.Actor, with ...*settingDomain.Setting) error {
	if !domain.ValidKind(kind) {
		return domain.ErrBadKind
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	before, err := s.View(ctx)
	if err != nil {
		return err
	}
	err = s.write(ctx, map[string]string{
		settingDomain.SetupStateKey:      string(domain.WizardDone),
		settingDomain.SetupStepKey:       "",
		settingDomain.SetupKindKey:       kind,
		settingDomain.SetupFinishedAtKey: s.d.Now().UTC().Format(time.RFC3339),
	}, with...)
	if err != nil {
		return err
	}
	s.audit(ctx, auditDomain.AuditSetupApplied, by, string(before.Wizard), strings.TrimSpace(string(s.d.Role)+" "+kind))
	// It is saved; an open page that isn't told finds out on its own.
	if _, err := s.changed(ctx); err != nil {
		logger.GetLogger().WithError(err).Warn("[Setup] Can't tell the open pages that the setup is done")
	}
	return nil
}

func (s *StateService) changed(ctx context.Context) (domain.View, error) {
	v, err := s.View(ctx)
	if err != nil {
		return v, err
	}
	if s.d.Bus != nil {
		s.d.Bus.Publish(events.Event{
			Type:      events.EventSetupChanged,
			Timestamp: s.d.Now(),
			Payload:   events.SetupPayload{Mode: string(v.Mode), Wizard: string(v.Wizard)},
		})
	}
	return v, nil
}

func (s *StateService) audit(ctx context.Context, action auditDomain.AuditAction, by domain.Actor, old, next string) {
	if s.d.Audit == nil {
		return
	}
	source := "web"
	if by.Name == "" {
		source = "system"
	}
	s.d.Audit.Log(ctx, &auditDomain.AuditLog{
		Action:     string(action),
		ActorName:  by.Name,
		EntityType: "setup",
		OldValues:  old,
		NewValues:  next,
		IPAddress:  by.IP,
		RequestID:  by.RequestID,
		Source:     source,
	})
}
