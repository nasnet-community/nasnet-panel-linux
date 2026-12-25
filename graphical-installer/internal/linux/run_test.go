package linux

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/pem"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"golang.org/x/crypto/ssh"
)

const checkAnswer = `{"api":1,"os":{"id":"ubuntu","version":"24.04","name":"Ubuntu 24.04.3 LTS"},"arch":"arm64","github":true,` +
	`"packages":{"missing":["dnsmasq"],"reachable":true},"free_mb":12000,"installed":{"state":"none"},"problems":[]}`

func say(out io.Writer, lines ...string) {
	for _, l := range lines {
		fmt.Fprintln(out, l)
	}
}

func TestHostKeyIsPinned(t *testing.T) {
	h := startHost(t, &host{tool: func(_ *host, _ string, out io.Writer) int { say(out, checkAnswer); return 0 }})
	in := testInstaller(t)
	ctx := context.Background()
	check := func(o Options) Report {
		t.Helper()
		rep, err := in.Check(ctx, o)
		if err != nil {
			t.Fatal(err)
		}
		return rep
	}
	first := h.keys[0]
	if rep := check(h.options()); rep.HostKeyChanged != nil || rep.Check.Arch != "arm64" || rep.Version != "v1.5.0" || rep.Upload {
		t.Fatalf("first look: %+v", rep)
	}
	if info, err := os.Stat(in.known.path); err != nil || info.Mode().Perm() != 0o600 {
		t.Fatalf("known hosts file: %v %v", info, err)
	}

	// a second key type next to the known one isn't a change
	h.mu.Lock()
	h.keys = []ssh.Signer{newSigner(t, "rsa"), first}
	h.mu.Unlock()
	if rep := check(h.options()); rep.HostKeyChanged != nil {
		t.Fatalf("another key type was read as a change: %+v", rep.HostKeyChanged)
	}

	for _, kind := range []string{"ed25519", "rsa"} { // same type, then a type never seen
		now := newSigner(t, kind)
		h.mu.Lock()
		h.keys = []ssh.Signer{now}
		before := len(h.lines)
		h.mu.Unlock()
		o := h.options()
		rep := check(o)
		if rep.HostKeyChanged == nil || rep.HostKeyChanged.New != ssh.FingerprintSHA256(now.PublicKey()) {
			t.Fatalf("%s: change not reported: %+v", kind, rep)
		}
		o.TrustHostKey = rep.HostKeyChanged.Old
		if check(o).HostKeyChanged == nil {
			t.Fatal("accepting some other key let the login through")
		}
		if len(h.lines) != before {
			t.Fatal("commands ran on a machine with a changed key")
		}
		o.TrustHostKey = rep.HostKeyChanged.New
		if check(o).HostKeyChanged != nil || check(h.options()).HostKeyChanged != nil {
			t.Fatal("the accepted key wasn't remembered")
		}
	}

	if err := os.WriteFile(in.known.path, []byte("{broken"), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := in.Check(ctx, h.options()); err == nil || !strings.Contains(err.Error(), "can't be read") {
		t.Fatalf("a broken key file was ignored: %v", err)
	}
}

func TestLoginErrors(t *testing.T) {
	h := startHost(t, &host{})
	dir := t.TempDir()
	keyFile := func(name string, block *pem.Block, err error) string {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
		p := filepath.Join(dir, name)
		if err := os.WriteFile(p, pem.EncodeToMemory(block), 0o600); err != nil {
			t.Fatal(err)
		}
		return p
	}
	_, priv := testKey(t)
	block, err := ssh.MarshalPrivateKey(priv, "")
	plain := keyFile("plain", block, err)
	block, err = ssh.MarshalPrivateKeyWithPassphrase(priv, "", []byte("open sesame"))
	locked := keyFile("locked", block, err)
	pub := filepath.Join(dir, "id.pub")
	signer, _ := ssh.NewSignerFromKey(priv)
	if err := os.WriteFile(pub, ssh.MarshalAuthorizedKey(signer.PublicKey()), 0o600); err != nil {
		t.Fatal(err)
	}

	for name, c := range map[string]struct {
		change func(*Options)
		want   string
	}{
		"wrong password":   {func(o *Options) { o.Password = "nope-nope" }, "refused the login"},
		"root password":    {func(o *Options) { o.User, o.Password = "root", "nope-nope" }, "doesn't let root log in"},
		"unknown key":      {func(o *Options) { o.Password, o.KeyPath = "", plain }, "authorized_keys"},
		"locked key":       {func(o *Options) { o.Password, o.KeyPath = "", locked }, "Enter its passphrase"},
		"wrong passphrase": {func(o *Options) { o.KeyPath, o.KeyPassphrase = locked, "guess" }, "doesn't open this key"},
		"public key":       {func(o *Options) { o.KeyPath = pub }, "without .pub"},
		"nothing given":    {func(o *Options) { o.Password = "" }, "pick an SSH key"},
		"nobody there":     {func(o *Options) { o.Port = 1 }, "an't reach 127.0.0.1 on port 1"},
		"address":          {func(o *Options) { o.Host = "ali@box" }, "only the machine's address"},
	} {
		o := h.options()
		c.change(&o)
		_, err := testInstaller(t).Check(context.Background(), o)
		if err == nil || !strings.Contains(err.Error(), c.want) {
			t.Errorf("%s: got %v, want %q", name, err, c.want)
		}
	}

	// the key opens with its passphrase, and gets in
	h.userKey = signer.PublicKey()
	h.tool = func(_ *host, _ string, out io.Writer) int { say(out, checkAnswer); return 0 }
	o := h.options()
	o.Password, o.KeyPath, o.KeyPassphrase = "", locked, "open sesame"
	if _, err := testInstaller(t).Check(context.Background(), o); err != nil {
		t.Fatal(err)
	}
}

func TestSudo(t *testing.T) {
	answer := func(_ *host, _ string, out io.Writer) int { say(out, checkAnswer); return 0 }
	for name, c := range map[string]struct {
		host  *host
		typed string
		want  string
	}{
		"root":                {&host{uid: "0"}, "", ""},
		"no password asked":   {&host{uid: "1000"}, "", ""},
		"login password fits": {&host{uid: "1000", sudoPass: "login-pass"}, "", ""},
		"another password":    {&host{uid: "1000", sudoPass: "other-pass"}, "", "needed"},
		"typed right":         {&host{uid: "1000", sudoPass: "other-pass"}, "other-pass", ""},
		"typed wrong":         {&host{uid: "1000", sudoPass: "other-pass"}, "bad-pass", "wrong"},
		"not a sudoer":        {&host{uid: "1000", sudoSays: "ali is not in the sudoers file."}, "", "denied"},
	} {
		h := c.host
		h.tool = answer
		startHost(t, h)
		o := h.options()
		o.SudoPassword = c.typed
		rep, err := testInstaller(t).Check(context.Background(), o)
		if err != nil || rep.Sudo != c.want || (c.want == "" && rep.Check.API != 1) {
			t.Errorf("%s: %+v, %v", name, rep, err)
		}
		for _, line := range h.lines {
			if strings.Contains(line, "-pass") {
				t.Errorf("%s: a password on a command line: %s", name, line)
			}
		}
		if h.dirs != 0 {
			t.Errorf("%s: %d work folders left behind", name, h.dirs)
		}
	}
}

func TestInstall(t *testing.T) {
	panel := startPanel(t, "127.0.0.1:0", "x")
	h := startHost(t, &host{uid: "1000", sudoPass: "login-pass", tool: func(_ *host, _ string, out io.Writer) int {
		say(out,
			`@nasnet {"event":"step","id":"packages","status":"running"}`,
			"\x1b[32mSetting up dnsmasq\x1b[0m", "10%\r55%\r100%", "echo login-pass",
			`@nasnet {"event":"step","id":"packages","status":"ok","detail":"7 installed"}`)
		_, _ = io.WriteString(out, "no newline ")
		say(out, `@nasnet {"event":"result","action":"install","url":"https://192.0.2.1:`+panel.port+`/x","username":"admin","password":"made-up-secret",`+
			`"credentials_file":"/usr/local/nasnet-panel/admin-credentials.env","fingerprint":"`+panel.fingerprint+`","version":"v1.5.0"}`)
		return 0
	}})
	o := h.options()
	o.Postgres = true
	var r record
	if err := testInstaller(t).Run(context.Background(), o, ActionInstall, "", false, r.events()); err != nil {
		t.Fatal(err)
	}
	if want := []string{"connect running", "connect success", "packages running", "packages success"}; !slices.Equal(r.steps, want) {
		t.Errorf("steps %q", r.steps)
	}
	log := strings.Join(r.log, "\n")
	for _, want := range []string{"Setting up dnsmasq", "\n100%\n", "echo ***", "no newline"} {
		if !strings.Contains(log, want) {
			t.Errorf("log has no %q:\n%s", want, log)
		}
	}
	for _, secret := range []string{"made-up-secret", "login-pass", "\x1b", "55%"} {
		if strings.Contains(log, secret) {
			t.Errorf("log has %q:\n%s", secret, log)
		}
	}
	d := r.done
	if d == nil || d.Login.Password != "made-up-secret" || d.Fingerprint != panel.fingerprint || r.locks != 1 {
		t.Errorf("done %+v, locks %d", d, r.locks)
	} else if d.URL != "https://127.0.0.1:"+panel.port+"/x" || d.Unreachable {
		t.Errorf("link %s, unreachable %v", d.URL, d.Unreachable)
	}
	want := "bash '" + testDir + "/nasnet-tool.sh' install --router --yes --progress --postgres </dev/null 2>&1"
	if !slices.Equal(h.ran, []string{want}) {
		t.Errorf("ran %q", h.ran)
	}
	if string(h.files[testDir+"/nasnet-tool.sh"]) != testScript || h.dirs != 0 {
		t.Errorf("script on the machine %q, folders left %d", h.files, h.dirs)
	}
}

func TestUpdate(t *testing.T) {
	panel := startPanel(t, "127.0.0.1:0", "x")
	h := startHost(t, &host{tool: func(_ *host, _ string, out io.Writer) int {
		say(out, `@nasnet {"event":"result","action":"update","from":"v1.5.0","version":"v1.6.0","url":"https://192.0.2.1:`+panel.port+`/x"}`)
		return 0
	}})
	var r record
	if err := testInstaller(t).Run(context.Background(), h.options(), ActionUpdate, "", false, r.events()); err != nil {
		t.Fatal(err)
	}
	if d := r.done; d.URL != "https://127.0.0.1:"+panel.port+"/x" || d.Unreachable || d.Note != "Updated from v1.5.0 to v1.6.0." {
		t.Errorf("done %+v", d)
	}
}

func TestScriptEndings(t *testing.T) {
	for name, c := range map[string]struct {
		say  string
		code int
		want string
		step string
	}{
		"its own error":     {`@nasnet {"event":"error","message":"apt has no dnsmasq.","step":"packages"}`, 1, "Apt has no dnsmasq.", "packages failed"},
		"no last word":      {"Killed", 137, "stopped without saying why", "connect failed"},
		"exit 0, no result": {"bye", 0, "stopped without saying why", "connect failed"},
		"dropped": {`@nasnet {"event":"step","id":"files","status":"running"}`, -1,
			"The connection dropped, but the machine may still finish the install.", "files failed"},
	} {
		h := startHost(t, &host{tool: func(_ *host, _ string, out io.Writer) int {
			say(out, c.say)
			time.Sleep(20 * time.Millisecond) // let the line through before a cut
			return c.code
		}})
		var r record
		err := testInstaller(t).Run(context.Background(), h.options(), ActionInstall, "", false, r.events())
		if err == nil || !strings.Contains(err.Error(), c.want) {
			t.Errorf("%s: %v", name, err)
		}
		if got := r.steps[len(r.steps)-1]; got != c.step || r.done != nil {
			t.Errorf("%s: last step %q", name, got)
		}
	}
}

func TestDeadLineIsNoticed(t *testing.T) {
	every, wait := keepAliveEvery, keepAliveTimeout
	keepAliveEvery, keepAliveTimeout = 20*time.Millisecond, 100*time.Millisecond
	t.Cleanup(func() { keepAliveEvery, keepAliveTimeout = every, wait })
	over := make(chan struct{})
	h := startHost(t, &host{deaf: make(chan struct{}), tool: func(h *host, _ string, _ io.Writer) int {
		time.Sleep(200 * time.Millisecond) // quiet, but alive
		close(h.deaf)
		<-over
		return 0
	}})
	var r record
	err := testInstaller(t).Run(context.Background(), h.options(), ActionUpdate, "", false, r.events())
	close(over)
	if err == nil || !strings.Contains(err.Error(), "The connection dropped during the update") {
		t.Fatal(err)
	}
}

// uninstallHost plays a machine whose backup is content.
func uninstallHost(t *testing.T, content, sum string) *host {
	return startHost(t, &host{tool: func(h *host, cmd string, out io.Writer) int {
		if strings.Contains(cmd, " backup ") {
			h.mu.Lock()
			h.files[testDir+"/nasnet-backup.tar.gz"] = []byte(content)
			h.mu.Unlock()
			fmt.Fprintf(out, "@nasnet {\"event\":\"result\",\"action\":\"backup\",\"size\":%d,\"sha256\":%q}\n", len(content), sum)
			return 0
		}
		say(out, `@nasnet {"event":"result","action":"uninstall","path":"/var/backups/nasnet-panel/20260131_120000"}`)
		return 0
	}})
}

func sumOf(s string) string {
	sum := sha256.Sum256([]byte(s))
	return hex.EncodeToString(sum[:])
}

func TestUninstallSavesFirst(t *testing.T) {
	content := strings.Repeat("database ", 100_000)
	h := uninstallHost(t, content, sumOf(content))
	path := filepath.Join(t.TempDir(), "backup.tar.gz")
	var r record
	if err := testInstaller(t).Run(context.Background(), h.options(), ActionUninstall, path, false, r.events()); err != nil {
		t.Fatal(err)
	}
	if got, _ := os.ReadFile(path); string(got) != content {
		t.Errorf("saved %d bytes, want %d", len(got), len(content))
	}
	if info, err := os.Stat(path); err != nil || info.Mode().Perm() != 0o600 {
		t.Errorf("backup file: %v %v", info, err)
	}
	if len(h.ran) != 2 || !strings.Contains(h.ran[1], " uninstall --yes --progress") || r.done.SavedTo != path || !strings.HasSuffix(r.done.KeptIn, "/20260131_120000") {
		t.Errorf("ran %q, done %+v", h.ran, r.done)
	}
}

func TestFailedSaveRemovesNothing(t *testing.T) {
	good := filepath.Join(t.TempDir(), "backup.tar.gz")
	cancelled, cancel := context.WithCancel(context.Background())
	for name, c := range map[string]struct {
		ctx       context.Context
		path, sum string
	}{
		"damaged":   {context.Background(), good, sumOf("something else")},
		"no sum":    {context.Background(), good, ""},
		"no folder": {context.Background(), filepath.Join(good, "nowhere", "b.tar.gz"), sumOf("data")},
		"cancelled": {cancelled, good, sumOf("data")},
	} {
		h := uninstallHost(t, "data", c.sum)
		var r record
		ev := r.events()
		if name == "cancelled" {
			ev.Step = func(id, status, _ string) {
				if id == "save" && status == "success" {
					cancel() // the last moment it still counts
				}
			}
		}
		if err := testInstaller(t).Run(c.ctx, h.options(), ActionUninstall, c.path, false, ev); err == nil {
			t.Errorf("%s: no error", name)
		}
		if len(h.ran) != 1 || h.dirs != 0 {
			t.Errorf("%s: ran %q, %d folders left", name, h.ran, h.dirs)
		}
		if left, _ := filepath.Glob(filepath.Join(filepath.Dir(good), ".nasnet-*")); len(left) != 0 {
			t.Errorf("%s: left %q", name, left)
		}
	}
	cancel()
}

func TestCancelStopsBeforeTheScript(t *testing.T) {
	h := startHost(t, &host{tool: func(_ *host, _ string, _ io.Writer) int { return 0 }})
	ctx, cancel := context.WithCancel(context.Background())
	var r record
	ev := r.events()
	ev.Cancelable = func(bool) { cancel() }
	err := testInstaller(t).Run(ctx, h.options(), ActionInstall, "", false, ev)
	if err == nil || err.Error() != "cancelled by user" || len(h.ran) != 0 || h.dirs != 0 {
		t.Fatalf("%v, ran %q, %d folders left", err, h.ran, h.dirs)
	}
}

func TestSteps(t *testing.T) {
	ids := func(s []StepInfo) string {
		var out []string
		for _, i := range s {
			out = append(out, i.ID)
		}
		return strings.Join(out, " ")
	}
	for _, c := range []struct {
		o              Options
		action, backup string
		upload         bool
		want           string
	}{
		{Options{}, ActionInstall, "", false, "connect packages download files start verify"},
		{Options{Postgres: true}, ActionInstall, "", true, "connect bundle-download bundle-upload bundle packages files database start verify"},
		{Options{Source: SourceLocal}, ActionInstall, "", false, "connect bundle-upload bundle packages files start verify"},
		{Options{Source: SourceUpload}, ActionUpdate, "", false, "connect bundle-download bundle-upload update verify"},
		{Options{Source: SourceUpload}, ActionUninstall, "/x", false, "connect backup save stop data remove"},
		{Options{Postgres: true}, ActionUninstall, "", false, "connect stop data remove"},
	} {
		if got := ids(Steps(c.o, c.action, c.backup, c.upload)); got != c.want {
			t.Errorf("%s: %s, want %s", c.action, got, c.want)
		}
	}
}
