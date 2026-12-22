package tool

import (
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"testing"
)

// Load declarations only; bootstrap's privileged main entrypoint is never run.
func offlineInstallerFunctions(t *testing.T) string {
	t.Helper()
	data, err := os.ReadFile("../../scripts/offline-install.sh")
	if err != nil {
		t.Fatal(err)
	}
	source := string(data)
	main := strings.Index(source, "# ── Main ")
	if main < 0 {
		t.Fatal("offline installer main boundary not found")
	}
	return source[:main]
}

func TestOfflineInstallCancellationDoesNotDeploy(t *testing.T) {
	root := t.TempDir()
	script := offlineInstallerFunctions(t) + `
INSTALL_DIR="$1/panel"
PGSQL_INSTALL_DIR="$1/pgsql"
BUNDLE_VERSION=test
BUNDLE_ARCH=amd64
install_postgresql() { echo "unexpected PostgreSQL installation" >&2; exit 91; }
deploy_artifacts() { echo "unexpected deployment" >&2; exit 92; }
bash() { return 0; } # nasnet-tool.sh router-check: this machine can be a router
do_install
`
	cmd := exec.Command("bash", "-c", script, "offline-install-test", root)
	cmd.Stdin = strings.NewReader("n\n")
	output, err := cmd.CombinedOutput()
	if err != nil || !strings.Contains(string(output), "no files were deployed") {
		t.Fatalf("cancel output = %s, error = %v", output, err)
	}
	entries, err := os.ReadDir(root)
	if err != nil || len(entries) != 0 {
		t.Fatalf("cancellation changed directory: %v, %v", entries, err)
	}
}

func TestOfflineInstallStopsWhereARouterCantRun(t *testing.T) {
	root := t.TempDir()
	script := offlineInstallerFunctions(t) + `
INSTALL_DIR="$1/panel"
PGSQL_INSTALL_DIR="$1/pgsql"
BUNDLE_VERSION=test
BUNDLE_ARCH=amd64
install_postgresql() { echo "unexpected PostgreSQL installation"; }
deploy_artifacts() { echo "unexpected deployment"; }
bash() { echo "asked: $*"; return 1; }
parse_args --yes --postgres
do_install
`
	output, err := exec.Command("bash", "-c", script, "offline-install-test", root).CombinedOutput()
	if err == nil || strings.Contains(string(output), "unexpected") || !strings.Contains(string(output), "router-check --yes --postgres") {
		t.Fatalf("output = %s, error = %v", output, err)
	}
	if entries, err := os.ReadDir(root); err != nil || len(entries) != 0 {
		t.Fatalf("the check changed something: %v, %v", entries, err)
	}
}

func TestOfflineInstallRetryPreservesPostgresCluster(t *testing.T) {
	root := t.TempDir()
	pgDir := filepath.Join(root, "pgsql")
	if err := os.MkdirAll(filepath.Join(pgDir, "bin"), 0755); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(pgDir, "data"), 0700); err != nil {
		t.Fatal(err)
	}
	config := filepath.Join(pgDir, "data", "postgresql.conf")
	if err := os.WriteFile(config, []byte("existing database settings\n"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(pgDir, "bin", "pg_ctl"), []byte("#!/usr/bin/env bash\nprintf 'PostgreSQL 17.9\\n'\n"), 0755); err != nil {
		t.Fatal(err)
	}
	script := offlineInstallerFunctions(t) + `
PGSQL_INSTALL_DIR="$1/pgsql"
install_postgresql
`
	output, err := exec.Command("bash", "-c", script, "offline-install-test", root).CombinedOutput()
	if err != nil || !strings.Contains(string(output), "Keeping existing PostgreSQL") {
		t.Fatalf("retry output = %s, error = %v", output, err)
	}
	data, err := os.ReadFile(config)
	if err != nil || string(data) != "existing database settings\n" {
		t.Fatalf("existing database config = %q, error = %v", data, err)
	}
}

func TestOfflineInstallDoesNotOverwriteDamagedRuntimeWithExistingData(t *testing.T) {
	root := t.TempDir()
	dataDir := filepath.Join(root, "pgsql", "data")
	if err := os.MkdirAll(dataDir, 0700); err != nil {
		t.Fatal(err)
	}
	script := offlineInstallerFunctions(t) + `
PGSQL_INSTALL_DIR="$1/pgsql"
install_postgresql
`
	output, err := exec.Command("bash", "-c", script, "offline-install-test", root).CombinedOutput()
	if err == nil || !strings.Contains(string(output), "data directory has been preserved") {
		t.Fatalf("invalid-runtime output = %s, error = %v", output, err)
	}
	if _, err := os.Stat(dataDir); err != nil {
		t.Fatalf("existing data directory was lost: %v", err)
	}
}

// runOffline sources the script's functions, stubs what would touch the
// machine and runs body with stdin closed.
func runOffline(t *testing.T, body string) (string, error) {
	t.Helper()
	root := t.TempDir()
	tool := "#!/usr/bin/env bash\necho \"tool: $*\"\n"
	if err := os.WriteFile(filepath.Join(root, "nasnet-tool.sh"), []byte(tool), 0755); err != nil {
		t.Fatal(err)
	}
	script := offlineInstallerFunctions(t) + `
INSTALL_DIR="$1"
PGSQL_INSTALL_DIR="$1/pgsql"
BUNDLE_VERSION=v9.9.9
BUNDLE_ARCH=arm64
install_postgresql() { :; }
deploy_artifacts() { echo deployed; }
bash() { return 0; } # router-check: this machine can be a router
trap report_failure EXIT
` + body
	out, err := exec.Command("bash", "-c", script, "offline-install-test", root).CombinedOutput()
	return string(out), err
}

// events reads the @nasnet lines, which all have to be valid JSON.
func events(t *testing.T, out string) []map[string]string {
	t.Helper()
	var evs []map[string]string
	for _, line := range strings.Split(out, "\n") {
		data, ok := strings.CutPrefix(line, "@nasnet ")
		if !ok {
			continue
		}
		var ev map[string]string
		if err := json.Unmarshal([]byte(data), &ev); err != nil {
			t.Fatalf("bad event %q: %v", data, err)
		}
		evs = append(evs, ev)
	}
	return evs
}

func TestOfflineInstallUnattended(t *testing.T) {
	out, err := runOffline(t, "parse_args --progress --router --postgres\ndo_install\n")
	if err != nil || !strings.Contains(out, "deployed") {
		t.Fatalf("output = %s, error = %v", out, err)
	}
	if !strings.Contains(out, "tool: --offline --yes --progress --router --postgres\n") {
		t.Fatalf("options didn't reach nasnet-tool.sh: %s", out)
	}
	evs := events(t, out)
	if len(evs) != 1 || evs[0]["id"] != "bundle" || evs[0]["status"] != "ok" || evs[0]["detail"] != "v9.9.9" {
		t.Fatalf("events = %v", evs)
	}
}

func TestOfflineInstallWithoutProgressPrintsNoEvents(t *testing.T) {
	out, err := runOffline(t, "parse_args --yes\ndo_install\n")
	if err != nil || !strings.Contains(out, "tool: --offline --yes\n") || len(events(t, out)) != 0 {
		t.Fatalf("output = %s, error = %v", out, err)
	}
}

func TestOfflineInstallFailureEndsWithOneError(t *testing.T) {
	for name, tc := range map[string]struct{ body, want string }{
		"a reason":  {`fail 'a "quoted" \path'; exit 1`, `a "quoted" \path`},
		"no reason": {`false`, "Unpacking the bundle failed. The last lines of the log say why."},
	} {
		out, err := runOffline(t, "parse_args --progress\n"+tc.body+"\n")
		evs := events(t, out)
		if err == nil || len(evs) != 2 {
			t.Fatalf("%s: output = %s, error = %v", name, out, err)
		}
		last := evs[1]
		if evs[0]["status"] != "failed" || last["event"] != "error" || last["step"] != "bundle" || last["message"] != tc.want {
			t.Fatalf("%s: events = %v", name, evs)
		}
	}
}

func TestOfflineInstallTellsTheAppWhyItCantBeARouter(t *testing.T) {
	out, err := runOffline(t, "bash() { printf '  \\033[0;31m✘\\033[0m A router needs Ubuntu 24.04.\\n  ℹ Nothing was changed\\n'; return 1; }\nparse_args --progress\ndo_install\n")
	evs := events(t, out)
	if err == nil || strings.Contains(out, "deployed") || len(evs) != 2 || evs[1]["message"] != "A router needs Ubuntu 24.04." {
		t.Fatalf("output = %s, error = %v", out, err)
	}
}

// The bundle has to carry what the installer asks apt for, or an offline
// router install stops at the package step.
func TestBundlePackagesCoverRouterInstall(t *testing.T) {
	read := func(path, pattern string) []string {
		data, err := os.ReadFile(path)
		if err != nil {
			t.Fatal(err)
		}
		var pkgs []string
		for _, m := range regexp.MustCompile(pattern).FindAllStringSubmatch(string(data), -1) {
			pkgs = append(pkgs, strings.Fields(m[1])...)
		}
		return pkgs
	}
	bundled := read("../../scripts/bundle-packages.sh", `(?s)\nPACKAGES=\(([^)]*)\)`)
	wanted := read("../../nasnet-tool.sh", `SYSTEM_PKGS\+?=\(([^)]*)\)`)
	if len(bundled) == 0 || !slices.Contains(wanted, "dnsmasq") {
		t.Fatalf("package lists not found: bundled %v, wanted %v", bundled, wanted)
	}
	wanted = append(wanted, "libxml2") // the bundle's PostgreSQL is linked to it
	for _, p := range wanted {
		// only installs from source use these two
		if p != "git" && p != "build-essential" && !slices.Contains(bundled, p) {
			t.Errorf("nasnet-tool.sh installs %s, scripts/bundle-packages.sh doesn't bundle it", p)
		}
	}
}
