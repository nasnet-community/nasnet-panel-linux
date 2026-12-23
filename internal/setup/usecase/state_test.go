package usecase

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/glebarez/sqlite"
	auditDomain "github.com/nasnet-community/nasnet-panel-linux/internal/audit/domain"
	settingDomain "github.com/nasnet-community/nasnet-panel-linux/internal/setting/domain"
	settingRepo "github.com/nasnet-community/nasnet-panel-linux/internal/setting/repository"
	settingUC "github.com/nasnet-community/nasnet-panel-linux/internal/setting/usecase"
	"github.com/nasnet-community/nasnet-panel-linux/internal/setup/domain"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/events"
	"golang.org/x/crypto/bcrypt"
	"gorm.io/gorm"
)

var admin = domain.Actor{Name: "admin", IP: "203.0.113.50"}

type auditLog struct {
	auditDomain.AuditLogUsecase
	entries []*auditDomain.AuditLog
}

func (a *auditLog) Log(_ context.Context, e *auditDomain.AuditLog) { a.entries = append(a.entries, e) }

func (a *auditLog) actions() []string {
	var out []string
	for _, e := range a.entries {
		out = append(out, e.Action)
	}
	return out
}

func openDB(t *testing.T, path string) *gorm.DB {
	t.Helper()
	db, err := gorm.Open(sqlite.Open(path), &gorm.Config{})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if s, err := db.DB(); err == nil {
			s.Close()
		}
	})
	return db
}

// boot is what the panel does to the settings table at every start.
func boot(t *testing.T, db *gorm.DB, hasLines func(context.Context) (bool, error)) (settingDomain.SettingRepository, settingDomain.SettingUsecase) {
	t.Helper()
	if err := db.AutoMigrate(&settingDomain.Setting{}); err != nil {
		t.Fatal(err)
	}
	repo := settingRepo.NewSettingRepository(db)
	if err := Seed(context.Background(), repo, hasLines); err != nil {
		t.Fatal(err)
	}
	uc := settingUC.NewSettingUsecase(repo, &settingUC.InitialConfig{})
	if err := uc.SeedDefaults(context.Background()); err != nil {
		t.Fatal(err)
	}
	return repo, uc
}

// oldPanel is a database made by the version before this one.
func oldPanel(t *testing.T) *gorm.DB {
	t.Helper()
	dump, err := os.ReadFile("testdata/settings_before_setup.sql")
	if err != nil {
		t.Fatal(err)
	}
	db := openDB(t, filepath.Join(t.TempDir(), "panel.db"))
	if err := db.Exec(string(dump)).Error; err != nil {
		t.Fatal(err)
	}
	return db
}

func view(t *testing.T, repo settingDomain.SettingRepository, role domain.Role) domain.View {
	t.Helper()
	v, err := NewStateService(StateDeps{Repo: repo, Role: role}).View(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	return v
}

func lines(ok bool, err error) func(context.Context) (bool, error) {
	return func(context.Context) (bool, error) { return ok, err }
}

func TestNewInstallStartsEasyWithTheWizard(t *testing.T) {
	for _, role := range []domain.Role{domain.RoleRouter, domain.RoleServer} {
		db := openDB(t, filepath.Join(t.TempDir(), "panel.db"))
		var q func(context.Context) (bool, error)
		if role == domain.RoleRouter {
			q = lines(false, nil)
		}
		repo, _ := boot(t, db, q)
		want := domain.View{Role: role, Mode: domain.ModeEasy, Wizard: domain.WizardNotStarted, NewInstall: true}
		if got := view(t, repo, role); got != want {
			t.Fatalf("%s: %+v, want %+v", role, got, want)
		}
		// The settings are no longer empty, and the answer must not change.
		repo, _ = boot(t, db, q)
		if got := view(t, repo, role); got != want {
			t.Fatalf("%s after a second boot: %+v, want %+v", role, got, want)
		}
	}
}

func TestUpgradeStaysAsItWas(t *testing.T) {
	cases := []struct {
		name     string
		role     domain.Role
		hasLines func(context.Context) (bool, error)
		wizard   domain.WizardState
	}{
		{"VPN server", domain.RoleServer, nil, domain.WizardDone},
		{"router with lines", domain.RoleRouter, lines(true, nil), domain.WizardDone},
		{"router without lines", domain.RoleRouter, lines(false, nil), domain.WizardSkipped},
		{"router we can't read", domain.RoleRouter, lines(false, errors.New("locked")), domain.WizardDone},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			db := oldPanel(t)
			var before int64
			db.Model(&settingDomain.Setting{}).Count(&before)
			if before < 100 {
				t.Fatalf("the old database has only %d settings", before)
			}
			for i := range 2 {
				repo, _ := boot(t, db, c.hasLines)
				want := domain.View{Role: c.role, Mode: domain.ModeAdvanced, Wizard: c.wizard}
				if got := view(t, repo, c.role); got != want {
					t.Fatalf("boot %d: %+v, want %+v", i+1, got, want)
				}
			}
		})
	}
}

// Lines set up later must not reopen or finish anything on the next boot.
func TestSeedNeverGuessesTwice(t *testing.T) {
	db := oldPanel(t)
	repo, _ := boot(t, db, lines(false, nil))
	repo, _ = boot(t, db, lines(true, nil))
	if v := view(t, repo, domain.RoleRouter); v.Wizard != domain.WizardSkipped {
		t.Fatalf("wizard = %s", v.Wizard)
	}
}

func TestRestoreKeepsWhatTheBackupSays(t *testing.T) {
	dir := t.TempDir()
	live, backup := filepath.Join(dir, "live.db"), filepath.Join(dir, "backup.db")
	db := openDB(t, live)
	repo, _ := boot(t, db, nil)
	svc := NewStateService(StateDeps{Repo: repo, Role: domain.RoleServer})
	step := "person"
	if _, err := svc.SetWizard(context.Background(), domain.WizardInProgress, &step, admin); err != nil {
		t.Fatal(err)
	}
	if err := db.Exec("VACUUM INTO ?", backup).Error; err != nil {
		t.Fatal(err)
	}
	if err := svc.MarkApplied(context.Background(), ""); err != nil {
		t.Fatal(err)
	}
	if _, err := svc.SetMode(context.Background(), domain.ModeAdvanced, admin); err != nil {
		t.Fatal(err)
	}

	restored, _ := boot(t, openDB(t, backup), nil)
	want := domain.View{Role: domain.RoleServer, Mode: domain.ModeEasy, Wizard: domain.WizardInProgress, Step: "person", NewInstall: true}
	if got := view(t, restored, domain.RoleServer); got != want {
		t.Fatalf("restored %+v, want %+v", got, want)
	}

	// A backup from before the setup existed comes up like that panel did.
	old, _ := boot(t, oldPanel(t), nil)
	if v := view(t, old, domain.RoleServer); v.Mode != domain.ModeAdvanced || v.Wizard != domain.WizardDone {
		t.Fatalf("an old backup came up as %+v", v)
	}
}

// Postgres restores into the running panel, so rows can be missing until the next boot.
func TestMissingRowsReadAsAnExistingPanel(t *testing.T) {
	db := openDB(t, filepath.Join(t.TempDir(), "panel.db"))
	if err := db.AutoMigrate(&settingDomain.Setting{}); err != nil {
		t.Fatal(err)
	}
	v := view(t, settingRepo.NewSettingRepository(db), domain.RoleServer)
	if v.Mode != domain.ModeAdvanced || v.Wizard != domain.WizardDone || v.NewInstall {
		t.Fatalf("%+v", v)
	}
}

func TestSettingsAPICantTouchTheSetupRows(t *testing.T) {
	ctx := context.Background()
	repo, uc := boot(t, openDB(t, filepath.Join(t.TempDir(), "panel.db")), nil)
	before := view(t, repo, domain.RoleServer)

	var rows []*settingDomain.Setting
	for _, key := range []string{
		settingDomain.PanelModeKey, settingDomain.SetupStateKey, settingDomain.SetupStepKey, settingDomain.SetupKindKey,
		settingDomain.SetupFinishedAtKey, settingDomain.SetupNewInstallKey, settingDomain.AddressLookupKey,
		settingDomain.SetupStartedByKey,
	} {
		rows = append(rows, &settingDomain.Setting{Key: key, Value: "advanced", Category: "general"})
	}
	if err := uc.UpdateMany(ctx, rows); err != nil {
		t.Fatal(err)
	}
	res, err := uc.Import(ctx, rows)
	if err != nil {
		t.Fatal(err)
	}
	if len(res.Applied) != 0 {
		t.Fatalf("import applied %v", res.Applied)
	}
	if after := view(t, repo, domain.RoleServer); after != before {
		t.Fatalf("the settings API changed %+v to %+v", before, after)
	}
	all, err := uc.GetAll(ctx)
	if err != nil {
		t.Fatal(err)
	}
	for _, group := range all {
		for _, s := range group {
			if settingDomain.IsProtectedKey(s.Key) && s.Category == "admin" {
				t.Errorf("%s shows on the settings page", s.Key)
			}
		}
	}
}

func newService(t *testing.T, role domain.Role) (*StateService, *auditLog, *events.EventBus) {
	t.Helper()
	repo, _ := boot(t, openDB(t, filepath.Join(t.TempDir(), "panel.db")), nil)
	log, bus := &auditLog{}, events.NewEventBus()
	now := func() time.Time { return time.Date(2026, 12, 22, 20, 0, 0, 0, time.UTC) }
	return NewStateService(StateDeps{Repo: repo, Role: role, Audit: log, Bus: bus, Now: now}), log, bus
}

func TestModeChange(t *testing.T) {
	ctx := context.Background()
	svc, log, bus := newService(t, domain.RoleServer)
	got := bus.Subscribe("test")

	v, err := svc.SetMode(ctx, domain.ModeAdvanced, admin)
	if err != nil || v.Mode != domain.ModeAdvanced {
		t.Fatalf("%+v, %v", v, err)
	}
	if _, err := svc.SetMode(ctx, domain.ModeAdvanced, admin); err != nil {
		t.Fatal(err)
	}
	if _, err := svc.SetMode(ctx, "expert", admin); !errors.Is(err, domain.ErrBadMode) {
		t.Fatalf("err = %v", err)
	}
	if a := log.entries; len(a) != 1 || a[0].Action != "setup.mode" || a[0].ActorName != "admin" || a[0].OldValues != "easy" || a[0].NewValues != "advanced" {
		t.Fatalf("audit %+v", a)
	}
	select {
	case e := <-got:
		if e.Payload != (events.SetupPayload{Mode: "advanced", Wizard: "not_started"}) {
			t.Fatalf("payload %+v", e.Payload)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("no setup.changed event")
	}
}

func TestWizardStates(t *testing.T) {
	ctx := context.Background()
	svc, log, _ := newService(t, domain.RoleRouter)
	step := "lines"
	v, err := svc.SetWizard(ctx, domain.WizardInProgress, &step, admin)
	if err != nil || v.Wizard != domain.WizardInProgress || v.Step != "lines" {
		t.Fatalf("%+v, %v", v, err)
	}
	if _, err := svc.SetWizard(ctx, domain.WizardDone, nil, admin); !errors.Is(err, domain.ErrOnlyByDone) {
		t.Fatalf("done was accepted: %v", err)
	}
	if _, err := svc.SetWizard(ctx, "paused", nil, admin); !errors.Is(err, domain.ErrBadWizard) {
		t.Fatalf("err = %v", err)
	}
	// Skipping keeps the step, so "continue" goes back to it.
	v, err = svc.SetWizard(ctx, domain.WizardSkipped, nil, admin)
	if err != nil || v.Wizard != domain.WizardSkipped || v.Step != "lines" {
		t.Fatalf("%+v, %v", v, err)
	}
	if err := svc.MarkApplied(ctx, domain.KindTwoLines); err != nil {
		t.Fatal(err)
	}
	v, _ = svc.View(ctx)
	if v.Wizard != domain.WizardDone || v.Setup != domain.KindTwoLines || v.Step != "" || v.FinishedAt == nil || *v.FinishedAt != "2026-12-22T20:00:00Z" {
		t.Fatalf("%+v", v)
	}
	if err := svc.MarkApplied(ctx, "three_lines"); !errors.Is(err, domain.ErrBadKind) {
		t.Fatalf("err = %v", err)
	}
	// Opening it again and leaving doesn't undo the first run.
	if _, err := svc.SetWizard(ctx, domain.WizardInProgress, &step, admin); err != nil {
		t.Fatal(err)
	}
	if v, err = svc.SetWizard(ctx, domain.WizardSkipped, nil, admin); err != nil || v.Wizard != domain.WizardDone {
		t.Fatalf("%+v, %v", v, err)
	}
	want := []string{"setup.skipped", "setup.applied"}
	if got := log.actions(); len(got) != 2 || got[0] != want[0] || got[1] != want[1] {
		t.Fatalf("audit %v, want %v", got, want)
	}
}

// A router finishes on its own, or from a phone that isn't logged in.
func TestTheRouterRemembersWhoPressedApply(t *testing.T) {
	ctx := context.Background()
	db := openDB(t, filepath.Join(t.TempDir(), "panel.db"))
	repo, _ := boot(t, db, nil)
	log := &auditLog{}
	svc := func() *StateService { // the panel may start again in between
		return NewStateService(StateDeps{Repo: repo, Role: domain.RoleRouter, Audit: log})
	}
	if err := svc().StartedBy(ctx, "admin"); err != nil {
		t.Fatal(err)
	}
	for range 2 {
		if err := svc().MarkApplied(ctx, domain.KindTwoLines); err != nil {
			t.Fatal(err)
		}
	}
	if len(log.entries) != 2 {
		t.Fatalf("%v", log.actions())
	}
	if e := log.entries[0]; e.ActorName != "admin" || e.Source != "web" {
		t.Errorf("the setup of admin: %+v", e)
	}
	if e := log.entries[1]; e.ActorName != "" || e.Source != "system" {
		t.Errorf("one nobody started here: %+v", e)
	}
}

func TestInstallerPassword(t *testing.T) {
	ctx := context.Background()
	path := filepath.Join(t.TempDir(), CredentialsFile)
	mk := func(p string) string {
		h, err := bcrypt.GenerateFromPassword([]byte(p), bcrypt.MinCost)
		if err != nil {
			t.Fatal(err)
		}
		return string(h)
	}
	live := mk(`a$b"c\d`)
	p := NewInstallerPassword(path, func(context.Context) string { return live })
	if p.IsInstallers(ctx) {
		t.Fatal("true without the installer's file")
	}
	if err := os.WriteFile(path, []byte("ADMIN_USERNAME=admin\nADMIN_PASSWORD=\"a\\$b\\\"c\\\\d\"\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if !p.IsInstallers(ctx) || !p.IsInstallers(ctx) {
		t.Fatal("false with the installer's password in use")
	}
	live = mk("my own password")
	if p.IsInstallers(ctx) {
		t.Fatal("true after the password was changed")
	}
}
