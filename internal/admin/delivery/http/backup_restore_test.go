package http

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/nasnet-community/nasnet-panel-linux/config"
	adminUC "github.com/nasnet-community/nasnet-panel-linux/internal/admin/usecase"
	settingDomain "github.com/nasnet-community/nasnet-panel-linux/internal/setting/domain"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/database"
	"gorm.io/gorm"
)

type noReseed struct{ settingDomain.SettingUsecase }

func (noReseed) ReseedEnvSettings(context.Context) error { return nil }

type restoreRig struct {
	t      *testing.T
	cfg    config.DatabaseConfig
	db     *gorm.DB
	svc    *adminUC.BackupService
	router *gin.Engine
	dir    string
}

func newRig(t *testing.T, cfg config.DatabaseConfig) *restoreRig {
	t.Helper()
	gin.SetMode(gin.TestMode)
	r := &restoreRig{t: t, cfg: cfg, dir: t.TempDir()}
	r.open()
	for _, table := range []string{"settings", "users", "nodes", "subscriptions"} {
		r.exec("DROP TABLE IF EXISTS " + table)
		r.exec("CREATE TABLE " + table + " (id integer PRIMARY KEY, value text)")
	}
	r.exec("INSERT INTO settings VALUES (1, 'old')")
	return r
}

func (r *restoreRig) open() {
	r.t.Helper()
	db, err := database.Connect(&r.cfg)
	if err != nil {
		r.t.Fatal(err)
	}
	r.db = db
	r.svc = adminUC.NewBackupService(db, r.cfg, r.dir)
	r.svc.Restart = func() {}
	r.router = gin.New()
	NewBackupHandler(r.svc, nil, noReseed{}).RegisterRoutes(r.router.Group(""))
	r.t.Cleanup(func() {
		if sqlDB, err := db.DB(); err == nil {
			sqlDB.Close()
		}
	})
}

func (r *restoreRig) exec(q string) {
	r.t.Helper()
	if err := r.db.Exec(q).Error; err != nil {
		r.t.Fatal(err)
	}
}

func (r *restoreRig) value() string {
	r.t.Helper()
	var v string
	if err := r.db.Raw("SELECT value FROM settings WHERE id = 1").Scan(&v).Error; err != nil {
		r.t.Fatal(err)
	}
	return v
}

func (r *restoreRig) backup() string {
	r.t.Helper()
	path := filepath.Join(r.dir, "backup_20260101_000000.sql")
	if err := r.svc.RunPgDump(context.Background(), path); err != nil {
		r.t.Fatal(err)
	}
	return path
}

func (r *restoreRig) post(req *http.Request) (int, string) {
	r.t.Helper()
	w := httptest.NewRecorder()
	r.router.ServeHTTP(w, req)
	var body struct {
		Success bool
		Error   string
	}
	if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil {
		r.t.Fatal(err)
	}
	if body.Success != (w.Code == http.StatusOK) {
		r.t.Fatalf("%d says success=%v", w.Code, body.Success)
	}
	return w.Code, body.Error
}

func (r *restoreRig) restoreExisting(path string) (int, string) {
	return r.post(httptest.NewRequest(http.MethodPost, "/admin/backups/"+filepath.Base(path)+"/restore", nil))
}

func (r *restoreRig) upload(content []byte) (int, string) {
	r.t.Helper()
	var body bytes.Buffer
	form := multipart.NewWriter(&body)
	part, _ := form.CreateFormFile("backup_file", "mine.sql")
	part.Write(content)
	form.Close()
	req := httptest.NewRequest(http.MethodPost, "/admin/backups/restore", &body)
	req.Header.Set("Content-Type", form.FormDataContentType())
	return r.post(req)
}

func testRestore(t *testing.T, r *restoreRig) {
	backup := r.backup()
	good, err := os.ReadFile(backup)
	if err != nil {
		t.Fatal(err)
	}
	r.exec("UPDATE settings SET value = 'current'")

	broken := map[string][]byte{
		"cut short":  good[:len(good)*2/3],
		"not a dump": []byte("hello"),
		"empty":      nil,
	}
	if database.IsPostgres() {
		text := string(good)
		broken["other database"] = []byte(strings.ReplaceAll(text, "subscriptions", "something"))
		broken["psql command"] = []byte(strings.Replace(text, "SET ", "\\! touch /tmp/pwned\nSET ", 1))
		broken["SQL error"] = []byte(strings.Replace(text, "CREATE TABLE public.users", "CREATE TABLE public.oops (id nonsense);\nCREATE TABLE public.users", 1))
	} else {
		damaged := bytes.Clone(good)
		for i := 4096; i < 8192; i++ {
			damaged[i] = 0xff
		}
		broken["damaged"] = damaged
	}
	for name, content := range broken {
		if code, msg := r.upload(content); code == http.StatusOK || msg == "" {
			t.Errorf("%s: %d %q", name, code, msg)
		}
		if got := r.value(); got != "current" {
			t.Fatalf("%s: the data is now %q", name, got)
		}
		// the same file lying in the backups folder
		path := filepath.Join(r.dir, "backup_20260101_000001.sql")
		if err := os.WriteFile(path, content, 0o600); err != nil {
			t.Fatal(err)
		}
		if code, _ := r.restoreExisting(path); code == http.StatusOK {
			t.Errorf("%s: restored from disk", name)
		}
	}

	// data this version can't use
	r.svc.Migrate = func(db *gorm.DB) error {
		db.Exec("UPDATE settings SET value = 'half migrated'")
		return errors.New("no")
	}
	if code, msg := r.restoreExisting(backup); code == http.StatusOK || !strings.Contains(msg, "the old data is back") {
		t.Errorf("unusable data: %d %q", code, msg)
	}
	r.svc.Migrate = func(db *gorm.DB) error { return db.Exec("CREATE TABLE added (id integer)").Error }
	if got := r.value(); got != "current" {
		t.Fatalf("unusable data: now %q", got)
	}

	// the undo of a waiting network change would write into the restored data
	r.svc.NetPending = func() bool { return true }
	if code, msg := r.restoreExisting(backup); code == http.StatusOK || !strings.Contains(msg, "network change") || r.value() != "current" {
		t.Fatalf("restored over a waiting network change: %d %q", code, msg)
	}
	r.svc.NetPending = nil

	if code, msg := r.restoreExisting(backup); code != http.StatusOK {
		t.Fatalf("a good backup: %d %s", code, msg)
	}
	if database.IsSQLite() {
		r.open() // the panel restarts here
	}
	if got := r.value(); got != "old" {
		t.Fatalf("after the restore: %q", got)
	}
	r.exec("INSERT INTO added VALUES (1)")
	safety, _ := filepath.Glob(filepath.Join(r.dir, "pre_restore_*.sql"))
	if len(safety) == 0 {
		t.Fatal("no safety backup")
	}
}

func TestRestoreSQLite(t *testing.T) {
	testRestore(t, newRig(t, config.DatabaseConfig{Driver: "sqlite", Path: filepath.Join(t.TempDir(), "panel.db")}))
}

// Needs a throwaway server and its client tools: TEST_POSTGRES=host:port, user,
// password and database "postgres". It drops everything in there.
func TestRestorePostgres(t *testing.T) {
	addr := os.Getenv("TEST_POSTGRES")
	if addr == "" {
		t.Skip("TEST_POSTGRES not set")
	}
	host, portText, _ := strings.Cut(addr, ":")
	port, _ := strconv.Atoi(portText)
	testRestore(t, newRig(t, config.DatabaseConfig{Driver: "postgres", Host: host, Port: port, User: "postgres", Password: "postgres", Name: "postgres", SSLMode: "disable"}))
}
