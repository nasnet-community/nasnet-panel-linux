package linux

import (
	"cmp"
	"compress/gzip"
	"context"
	"crypto/ed25519"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"testing"
	"time"
)

// TestLive drives the real engine against a real machine:
//
//	NASNET_LIVE_HOST=192.168.64.5 NASNET_LIVE_USER=ubuntu NASNET_LIVE_KEY=~/key NASNET_LIVE_ACTION=check \
//	NASNET_LIVE_TOOL=$PWD/../nasnet-tool.sh go test ./internal/linux -run TestLive -v -timeout 40m
//
// Also: _PORT, _PASSWORD, _PASSPHRASE, _SUDO, _ACTION (check, install, update, uninstall), _SOURCE (auto, upload,
// local), _POSTGRES=1, _BUNDLE with _BUNDLE_PUB (the key it is signed with), _BACKUP (where uninstall saves).
func TestLive(t *testing.T) {
	env := func(name string) string { return os.Getenv("NASNET_LIVE_" + name) }
	if env("HOST") == "" {
		t.Skip("NASNET_LIVE_HOST is not set")
	}
	port, _ := strconv.Atoi(cmp.Or(env("PORT"), "22"))
	o := Options{
		Host: env("HOST"), Port: port, User: cmp.Or(env("USER"), "root"),
		Password: env("PASSWORD"), KeyPath: env("KEY"), KeyPassphrase: env("PASSPHRASE"), SudoPassword: env("SUDO"),
		Postgres: env("POSTGRES") == "1", Source: cmp.Or(env("SOURCE"), SourceAuto), BundlePath: env("BUNDLE"),
	}
	in := testInstaller(t)
	in.fakeTool = nil
	if s := env("BUNDLE_PUB"); s != "" {
		pub, err := parseKey(s)
		if err != nil {
			t.Fatal(err)
		}
		in.keys = []ed25519.PublicKey{pub}
	}
	var fake *tool
	if path := env("TOOL"); path != "" {
		script, err := os.ReadFile(path)
		if err != nil {
			t.Fatal(err)
		}
		fake = &tool{script: script, version: "v0.0.0-live"}
	}
	if o.BundlePath != "" && o.Source != SourceLocal {
		// serve the bundle as if it were a release's
		b, err := openBundle(t.Context(), o.BundlePath, in.keys)
		if err != nil {
			t.Fatal(err)
		}
		if fake == nil {
			fake = &tool{script: b.script}
		}
		fake.version = b.version
		fake.assets = map[string]asset{b.dir() + ".tar.gz": {SHA256: b.sha256, Size: b.size}}
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { http.ServeFile(w, r, o.BundlePath) }))
		defer srv.Close()
		in.baseURL = srv.URL
	}
	if fake != nil {
		in.fakeTool = func() (*tool, error) { return fake, fake.supported() }
	}

	ctx, cancel := context.WithTimeout(t.Context(), 35*time.Minute)
	defer cancel()
	rep, err := in.Check(ctx, o)
	if err != nil {
		t.Fatal(err)
	}
	t.Logf("report: %+v", rep)
	action := cmp.Or(env("ACTION"), "check")
	if action == "check" {
		return
	}
	if rep.Sudo != "" {
		t.Fatal(sudoError(rep.Sudo))
	}
	backup := ""
	if action == ActionUninstall {
		backup = cmp.Or(env("BACKUP"), filepath.Join(t.TempDir(), "backup.tar.gz"))
	}
	t.Logf("steps: %+v", Steps(o, action, backup, rep.Upload))
	err = in.Run(ctx, o, action, backup, rep.Upload, Events{
		Step:       func(id, status, detail string) { t.Logf("== %s %s %s", id, status, detail) },
		Log:        func(line string) { t.Log(line) },
		Progress:   func(string, float64, string) {},
		Cancelable: func(can bool) { t.Logf("cancelable: %v", can) },
		Done: func(d Done) {
			if d.Login != nil && d.Login.Password != "" {
				d.Login.Password = "(set)"
			}
			t.Logf("done: %+v login: %+v", d, d.Login)
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	if backup == "" {
		return
	}
	f, err := os.Open(backup)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = f.Close() }()
	if _, err := gzip.NewReader(f); err != nil {
		t.Errorf("the saved backup isn't a .tar.gz: %v", err)
	}
}
