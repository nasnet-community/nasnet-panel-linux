package linux

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func testKey(t *testing.T) (ed25519.PublicKey, ed25519.PrivateKey) {
	t.Helper()
	pub, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	return pub, priv
}

func sign(priv ed25519.PrivateKey, data []byte) string {
	return base64.StdEncoding.EncodeToString(ed25519.Sign(priv, data)) + "\n"
}

type entry struct {
	name, body string
	kind       byte
}

const bundleTop = "nasnet-panel-offline-linux-arm64"

// makeBundle writes a signed bundle; change may spoil the entries before they are packed.
func makeBundle(t *testing.T, priv ed25519.PrivateKey, change func([]entry) []entry) string {
	t.Helper()
	files := map[string]string{"nasnet-tool.sh": testScript, "install.sh": "#!/bin/sh\n", "bin/nasnet-panel": "binary"}
	sums := map[string]string{}
	entries := []entry{{bundleTop + "/", "", tar.TypeDir}, {bundleTop + "/bin/", "", tar.TypeDir}}
	for name, body := range files {
		sums[name] = sumOf(body)
		entries = append(entries, entry{bundleTop + "/" + name, body, tar.TypeReg})
	}
	list, _ := json.Marshal(map[string]any{"schema": 1, "version": "v1.5.0", "arch": "arm64", "files": sums})
	entries = append(entries,
		entry{bundleTop + "/bundle.json", string(list), tar.TypeReg},
		entry{bundleTop + "/bundle.json.sig", sign(priv, list), tar.TypeReg},
		entry{bundleTop + "/checksums.txt", "x", tar.TypeReg})
	if change != nil {
		entries = change(entries)
	}
	var buf bytes.Buffer
	zw := gzip.NewWriter(&buf)
	tw := tar.NewWriter(zw)
	for _, e := range entries {
		h := &tar.Header{Name: e.name, Typeflag: e.kind, Size: int64(len(e.body)), Mode: 0o644}
		if e.kind == tar.TypeSymlink {
			h.Linkname, h.Size = "/etc/passwd", 0
		}
		if err := tw.WriteHeader(h); err != nil {
			t.Fatal(err)
		}
		if h.Size > 0 {
			_, _ = tw.Write([]byte(e.body))
		}
	}
	_ = tw.Close()
	_ = zw.Close()
	path := filepath.Join(t.TempDir(), "bundle.tar.gz")
	if err := os.WriteFile(path, buf.Bytes(), 0o600); err != nil {
		t.Fatal(err)
	}
	return path
}

func TestOpenBundle(t *testing.T) {
	pub, priv := testKey(t)
	_, stranger := testKey(t)
	keys := []ed25519.PublicKey{pub}
	path := makeBundle(t, priv, nil)
	b, err := openBundle(context.Background(), path, keys)
	if err != nil {
		t.Fatal(err)
	}
	data, _ := os.ReadFile(path)
	if b.version != "v1.5.0" || b.arch != "arm64" || string(b.script) != testScript || b.sha256 != sumOf(string(data)) {
		t.Fatalf("%+v", b)
	}

	add := func(e entry) func([]entry) []entry {
		return func(all []entry) []entry { return append(all, e) }
	}
	for name, c := range map[string]struct {
		change func([]entry) []entry
		want   string
	}{
		"changed file": {func(all []entry) []entry {
			for i := range all {
				if strings.HasSuffix(all[i].name, "bin/nasnet-panel") {
					all[i].body = "evil"
				}
			}
			return all
		}, "damaged"},
		"missing file": {func(all []entry) []entry {
			var out []entry
			for _, e := range all {
				if !strings.HasSuffix(e.name, "install.sh") {
					out = append(out, e)
				}
			}
			return out
		}, "damaged"},
		"extra file":   {add(entry{bundleTop + "/extra", "x", tar.TypeReg}), "signed list"},
		"symlink":      {add(entry{bundleTop + "/link", "", tar.TypeSymlink}), "isn't a"},
		"climbs out":   {add(entry{bundleTop + "/../../etc/cron.d/x", "x", tar.TypeReg}), "isn't a"},
		"absolute":     {add(entry{"/etc/cron.d/x", "x", tar.TypeReg}), "isn't a"},
		"second top":   {add(entry{"other/file", "x", tar.TypeReg}), "isn't a"},
		"same name":    {add(entry{bundleTop + "/install.sh", "#!/bin/sh\n", tar.TypeReg}), "isn't a"},
		"huge list":    {add(entry{bundleTop + "/bundle.json", strings.Repeat(" ", maxManifest+1), tar.TypeReg}), "isn't a"},
		"empty bundle": {func([]entry) []entry { return nil }, "isn't a"},
	} {
		if _, err := openBundle(context.Background(), makeBundle(t, priv, c.change), keys); err == nil || !strings.Contains(err.Error(), c.want) {
			t.Errorf("%s: %v", name, err)
		}
	}
	if _, err := openBundle(context.Background(), makeBundle(t, stranger, nil), keys); err == nil || !strings.Contains(err.Error(), "signature") {
		t.Errorf("a stranger's bundle: %v", err)
	}
	text := filepath.Join(t.TempDir(), "x.tar.gz")
	_ = os.WriteFile(text, []byte("not an archive"), 0o600)
	if _, err := openBundle(context.Background(), text, keys); err == nil {
		t.Error("a text file was accepted")
	}
}

// site serves one signed release, and can cut downloads short.
type site struct {
	files map[string][]byte
	cut   int // so many bundle downloads stop halfway
	gets  []string
}

func newSite(t *testing.T, in *Installer, script string, bundle []byte) *site {
	t.Helper()
	pub, priv := testKey(t)
	in.keys, in.fakeTool = []ed25519.PublicKey{pub}, nil
	assets := map[string]asset{
		toolName:              {sumOf(script), int64(len(script))},
		bundleTop + ".tar.gz": {sumOf(string(bundle)), int64(len(bundle))},
	}
	list, _ := json.Marshal(map[string]any{"schema": 1, "version": "v1.5.0", "assets": assets})
	s := &site{files: map[string][]byte{
		"/latest/download/release.json":             list,
		"/download/v1.5.0/release.json.sig":         []byte(sign(priv, list)),
		"/download/v1.5.0/" + toolName:              []byte(script),
		"/download/v1.5.0/" + bundleTop + ".tar.gz": bundle,
	}}
	srv := httptest.NewServer(s)
	t.Cleanup(srv.Close)
	in.baseURL = srv.URL
	wait := fetchRetryWait
	fetchRetryWait = time.Millisecond
	t.Cleanup(func() { fetchRetryWait = wait })
	return s
}

func (s *site) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	s.gets = append(s.gets, r.URL.Path+" "+r.Header.Get("Range"))
	data, ok := s.files[r.URL.Path]
	if !ok {
		http.NotFound(w, r)
		return
	}
	if s.cut > 0 && strings.HasSuffix(r.URL.Path, ".tar.gz") {
		s.cut--
		w.Header().Set("Content-Length", fmt.Sprint(len(data)))
		_, _ = w.Write(data[:len(data)/2])
		return
	}
	http.ServeContent(w, r, "", time.Time{}, bytes.NewReader(data))
}

// The app and the script it runs live in one repository, so they can't drift apart unseen.
func TestInStepWithTheScript(t *testing.T) {
	script, err := os.ReadFile("../../../nasnet-tool.sh")
	if err != nil {
		t.Fatal(err)
	}
	_, list, _ := strings.Cut(string(script), "\nRELEASE_KEYS=(\n")
	list, _, _ = strings.Cut(list, "\n)")
	keys := strings.Fields(list)
	if len(keys) != len(releaseKeys) {
		t.Fatalf("nasnet-tool.sh trusts %d keys, the app %d", len(keys), len(releaseKeys))
	}
	for i, key := range keys {
		if !mustKey(strings.Trim(key, `"`)).Equal(releaseKeys[i]) {
			t.Errorf("key %d in nasnet-tool.sh isn't the app's", i+1)
		}
	}
	if err := (&tool{script: script, version: "this one"}).supported(); err != nil {
		t.Error(err)
	}
}

func TestLatestRelease(t *testing.T) {
	for name, c := range map[string]struct {
		script string
		spoil  func(*site)
		want   string
	}{
		"good":          {testScript, func(*site) {}, ""},
		"old release":   {"#!/bin/bash\n# NASNET_APP_API=1\n", func(*site) {}, "needs nasnet-panel-linux v1.5.0 or newer"},
		"newer api":     {"NASNET_APP_API=2\n", func(*site) {}, "newer installer"},
		"other script":  {testScript, func(s *site) { s.files["/download/v1.5.0/"+toolName] = []byte("evil") }, "checksum"},
		"bad signature": {testScript, func(s *site) { s.files["/download/v1.5.0/release.json.sig"] = []byte("AAAA") }, "signature"},
		"changed list": {testScript, func(s *site) {
			s.files["/latest/download/release.json"] = append(s.files["/latest/download/release.json"], ' ')
		}, "signature"},
		"no internet": {testScript, func(s *site) { delete(s.files, "/latest/download/release.json") }, "use a bundle file"},
	} {
		in := testInstaller(t)
		c.spoil(newSite(t, in, c.script, []byte("bundle")))
		got, err := in.tool(context.Background(), Options{Source: SourceAuto}, nil)
		switch {
		case c.want == "" && (err != nil || got.version != "v1.5.0" || string(got.script) != testScript):
			t.Errorf("%s: %+v, %v", name, got, err)
		case c.want != "" && (err == nil || !strings.Contains(err.Error(), c.want)):
			t.Errorf("%s: %v", name, err)
		}
	}
}

const updated = `@nasnet {"event":"result","action":"update","from":"v1.4.0","version":"v1.5.0"}`

func TestUploadThroughThisComputer(t *testing.T) {
	bundle := bytes.Repeat([]byte("0123456789abcdef"), 40_000)
	var cmd string
	h := &host{}
	h.tool = func(_ *host, c string, out io.Writer) int { cmd = c; say(out, updated); return 0 }
	startHost(t, h)
	in := testInstaller(t)
	s := newSite(t, in, testScript, bundle)
	s.cut = 1
	var r record
	if err := in.Run(context.Background(), h.options(), ActionUpdate, "", true, r.events()); err != nil {
		t.Fatal(err)
	}
	remote := testDir + "/bundle.tar.gz"
	if !bytes.Equal(h.files[remote], bundle) || !strings.Contains(cmd, "auto-update --yes --progress --file '"+remote+"'") {
		t.Errorf("%d bytes arrived, ran %s", len(h.files[remote]), cmd)
	}
	if last := s.gets[len(s.gets)-1]; !strings.HasSuffix(last, fmt.Sprintf("bytes=%d-", len(bundle)/2)) {
		t.Errorf("the cut download didn't carry on: %q", s.gets)
	}
	if left, _ := os.ReadDir(in.cache); len(left) != 0 {
		t.Errorf("downloads left behind: %v", left)
	}

	h.freeKB = 100
	if err := in.Run(context.Background(), h.options(), ActionUpdate, "", true, r.events()); err == nil || !strings.Contains(err.Error(), "Free some space") {
		t.Errorf("full disk: %v", err)
	}
	h.freeKB, h.corrupt = 10<<20, true
	if err := in.Run(context.Background(), h.options(), ActionUpdate, "", true, r.events()); err == nil || !strings.Contains(err.Error(), "damaged") {
		t.Errorf("damaged upload: %v", err)
	}
}

func TestInstallFromLocalBundle(t *testing.T) {
	pub, priv := testKey(t)
	h := &host{}
	h.tool = func(_ *host, _ string, out io.Writer) int {
		say(out, `@nasnet {"event":"result","action":"install"}`)
		return 0
	}
	startHost(t, h)
	in := testInstaller(t)
	in.keys = []ed25519.PublicKey{pub}
	o := h.options()
	o.Source, o.BundlePath = SourceLocal, makeBundle(t, priv, nil)
	var r record
	if err := in.Run(context.Background(), o, ActionInstall, "", false, r.events()); err != nil {
		t.Fatal(err)
	}
	want := "cd '" + testDir + "/" + bundleTop + "' && bash ./install.sh --yes --progress --router </dev/null 2>&1"
	if len(h.ran) != 1 || h.ran[0] != want {
		t.Errorf("ran %q", h.ran)
	}
	if _, err := os.Stat(o.BundlePath); err != nil {
		t.Error("the person's own bundle file is gone")
	}
}

func TestNeedsUpload(t *testing.T) {
	for _, c := range []struct {
		check string
		want  bool
	}{
		{`{"github":true,"packages":{"missing":["a"],"reachable":true}}`, false},
		{`{"github":false,"packages":{"reachable":true}}`, true},
		{`{"github":true,"packages":{"missing":["a"],"reachable":false}}`, true},
		{`{"github":true,"packages":{"missing":["a"],"reachable":false},"installed":{"state":"complete"}}`, false},
	} {
		var got Check
		if err := json.Unmarshal([]byte(c.check), &got); err != nil {
			t.Fatal(err)
		}
		if needsUpload(got) != c.want {
			t.Errorf("%s: want %v", c.check, c.want)
		}
	}
}
