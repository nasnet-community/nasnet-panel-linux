package linux

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/sha256"
	"crypto/x509"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"
)

const (
	appAPI     = 1 // the script commands and events this app speaks
	minVersion = "v1.5.0"

	manifestSchema = 1
	maxManifest    = 4 << 20
	maxTool        = 4 << 20
	maxBundle      = 1 << 30

	toolCacheTime = 30 * time.Minute
)

// Tests make these short.
var (
	fetchAttempts  = 3
	fetchRetryWait = 3 * time.Second
	stallTimeout   = 60 * time.Second
)

// releaseKeys are RELEASE_KEYS in nasnet-tool.sh. A test fails while the two differ.
var releaseKeys = []ed25519.PublicKey{
	mustKey("MCowBQYDK2VwAyEACZ4YjZukhQtDUIjbEgoV5uM8/dt7l2A+CHrd8PiU3HI="),
}

func mustKey(der string) ed25519.PublicKey {
	k, err := parseKey(der)
	if err != nil {
		panic(err)
	}
	return k
}

// parseKey reads a base64 public key, with or without its DER wrapping.
func parseKey(s string) (ed25519.PublicKey, error) {
	raw, err := base64.StdEncoding.DecodeString(strings.TrimSpace(s))
	if err != nil {
		return nil, err
	}
	if len(raw) == ed25519.PublicKeySize {
		return raw, nil
	}
	k, err := x509.ParsePKIXPublicKey(raw)
	if err != nil {
		return nil, err
	}
	pub, ok := k.(ed25519.PublicKey)
	if !ok {
		return nil, errors.New("not an Ed25519 key")
	}
	return pub, nil
}

func verify(keys []ed25519.PublicKey, data, sigFile []byte) error {
	sig, err := base64.StdEncoding.DecodeString(strings.TrimSpace(string(sigFile)))
	if err == nil && len(sig) == ed25519.SignatureSize {
		for _, k := range keys {
			if ed25519.Verify(k, data, sig) {
				return nil
			}
		}
	}
	return errors.New("the signature doesn't match, so this isn't an official NasNet release")
}

// tool is a verified nasnet-tool.sh and where it came from.
type tool struct {
	script  []byte
	version string
	arch    string           // set for a bundle file
	assets  map[string]asset // set for a release
	bundle  *bundleFile
	fetched time.Time
}

type asset struct {
	SHA256 string `json:"sha256"`
	Size   int64  `json:"size"`
}

var (
	versionRe = regexp.MustCompile(`^v\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$`)
	apiRe     = regexp.MustCompile(`(?m)^(?:readonly )?NASNET_APP_API=["']?(\d+)`)
)

// tool returns the script to run: out of the bundle file, or from the latest release.
func (in *Installer) tool(ctx context.Context, o Options, log func(string, ...any)) (*tool, error) {
	if log == nil {
		log = func(string, ...any) {}
	}
	if o.Source == SourceLocal {
		if o.BundlePath == "" {
			return nil, errors.New("pick the bundle file")
		}
		log("checking %s", filepath.Base(o.BundlePath))
		b, err := openBundle(ctx, o.BundlePath, in.keys)
		if err != nil {
			return nil, err
		}
		t := &tool{script: b.script, version: b.version, arch: b.arch, bundle: b}
		return t, t.supported()
	}
	if in.fakeTool != nil {
		return in.fakeTool()
	}
	in.mu.Lock()
	last := in.last
	in.mu.Unlock()
	if last != nil && time.Since(last.fetched) < toolCacheTime {
		return last, nil
	}
	log("looking up the latest nasnet-panel-linux release")
	t, err := in.latest(ctx)
	if err != nil {
		return nil, err
	}
	if err := t.supported(); err != nil {
		return nil, err
	}
	in.mu.Lock()
	in.last = t
	in.mu.Unlock()
	return t, nil
}

func (t *tool) supported() error {
	m := apiRe.FindSubmatch(t.script)
	if m == nil {
		return fmt.Errorf("this needs nasnet-panel-linux %s or newer, and this is %s", minVersion, t.version)
	}
	if n, _ := strconv.Atoi(string(m[1])); n > appAPI {
		return fmt.Errorf("nasnet-panel-linux %s needs a newer installer. Download the latest one and try again", t.version)
	}
	return nil
}

func (in *Installer) latest(ctx context.Context) (*tool, error) {
	data, err := in.fetch(ctx, in.baseURL+"/latest/download/release.json", maxManifest)
	if err != nil {
		return nil, fmt.Errorf("this computer couldn't get the latest release from GitHub: %w. Check its internet connection, or use a bundle file under Advanced options", err)
	}
	// the version isn't trusted yet, but it says which release the rest has to come from
	var m struct {
		Schema  int              `json:"schema"`
		Version string           `json:"version"`
		Assets  map[string]asset `json:"assets"`
	}
	if err := json.Unmarshal(data, &m); err != nil || !versionRe.MatchString(m.Version) {
		return nil, errors.New("the release on GitHub can't be read")
	}
	base := in.baseURL + "/download/" + m.Version + "/"
	sig, err := in.fetch(ctx, base+"release.json.sig", 4<<10)
	if err != nil {
		return nil, err
	}
	if err := verify(in.keys, data, sig); err != nil {
		return nil, err
	}
	if m.Schema != manifestSchema {
		return nil, fmt.Errorf("nasnet-panel-linux %s needs a newer installer. Download the latest one and try again", m.Version)
	}
	a, ok := m.Assets[toolName]
	if !ok {
		return nil, fmt.Errorf("release %s has no %s", m.Version, toolName)
	}
	script, err := in.fetch(ctx, base+toolName, maxTool)
	if err != nil {
		return nil, err
	}
	if sum := sha256.Sum256(script); hex.EncodeToString(sum[:]) != a.SHA256 {
		return nil, fmt.Errorf("%s doesn't match the checksum in release %s", toolName, m.Version)
	}
	return &tool{script: script, version: m.Version, assets: m.Assets, fetched: time.Now()}, nil
}

func transport() *http.Transport {
	t := http.DefaultTransport.(*http.Transport).Clone() // proxy from the environment
	t.ResponseHeaderTimeout = 30 * time.Second
	return t
}

type statusError struct{ code int }

func (e statusError) Error() string {
	return fmt.Sprintf("GitHub answered %d %s", e.code, http.StatusText(e.code))
}

// retry runs fn again after a failure a second try may fix.
func retry(ctx context.Context, fn func() error) error {
	for attempt := 1; ; attempt++ {
		err := fn()
		var status statusError
		final := errors.As(err, &status) && status.code >= 400 && status.code < 500 && status.code != http.StatusTooManyRequests
		switch {
		case err == nil:
			return nil
		case ctx.Err() != nil:
			return ctx.Err()
		case final || attempt >= fetchAttempts:
			return err
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(fetchRetryWait):
		}
	}
}

func (in *Installer) fetch(ctx context.Context, url string, limit int64) ([]byte, error) {
	var out bytes.Buffer
	err := retry(ctx, func() error {
		out.Reset()
		body, _, err := in.open(ctx, url, 0)
		if err != nil {
			return err
		}
		defer func() { _ = body.Close() }()
		n, err := io.Copy(&out, io.LimitReader(body, limit+1))
		if err == nil && n > limit {
			err = fmt.Errorf("%s is larger than it should be", filepath.Base(url))
		}
		return err
	})
	return out.Bytes(), err
}

// open starts a download from byte from on. It fails when no data comes for stallTimeout.
func (in *Installer) open(ctx context.Context, url string, from int64) (io.ReadCloser, bool, error) {
	ctx, cancel := context.WithCancel(ctx)
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, http.NoBody)
	if err != nil {
		cancel()
		return nil, false, err
	}
	if from > 0 {
		req.Header.Set("Range", "bytes="+strconv.FormatInt(from, 10)+"-")
	}
	resp, err := in.http.Do(req)
	if err != nil {
		cancel()
		return nil, false, err
	}
	if resp.StatusCode != http.StatusOK && resp.StatusCode != http.StatusPartialContent {
		_ = resp.Body.Close()
		cancel()
		return nil, false, statusError{resp.StatusCode}
	}
	s := &stallReader{body: resp.Body, cancel: cancel}
	s.timer = time.AfterFunc(stallTimeout, cancel)
	return s, resp.StatusCode == http.StatusPartialContent, nil
}

type stallReader struct {
	body   io.ReadCloser
	timer  *time.Timer
	cancel context.CancelFunc
}

func (s *stallReader) Read(p []byte) (int, error) {
	n, err := s.body.Read(p)
	s.timer.Reset(stallTimeout)
	if errors.Is(err, context.Canceled) {
		err = errors.New("the download stalled")
	}
	return n, err
}

func (s *stallReader) Close() error {
	s.timer.Stop()
	s.cancel()
	return s.body.Close()
}

// downloadBundle fetches the offline bundle for arch and returns its path. What
// an earlier try got is kept, and carried on from.
func (in *Installer) downloadBundle(ctx context.Context, t *tool, arch string, progress func(done, total int64)) (*bundleFile, error) {
	name := "nasnet-panel-offline-linux-" + arch + ".tar.gz"
	a, ok := t.assets[name]
	if !ok || a.Size <= 0 || a.Size > maxBundle {
		return nil, fmt.Errorf("release %s has no bundle for %s", t.version, arch)
	}
	if err := os.MkdirAll(in.cache, 0o700); err != nil {
		return nil, err
	}
	path := filepath.Join(in.cache, t.version+"-"+name)
	in.dropDownloads(path)
	err := retry(ctx, func() error {
		return in.download(ctx, in.baseURL+"/download/"+t.version+"/"+name, path, a.Size, progress)
	})
	if err != nil {
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		return nil, fmt.Errorf("downloading the bundle failed: %w", err)
	}
	sum, _, err := hashFile(ctx, path)
	if err != nil {
		return nil, err
	}
	if sum != a.SHA256 {
		_ = os.Remove(path)
		return nil, errors.New("the downloaded bundle is damaged. Try again")
	}
	return &bundleFile{path: path, sha256: sum, size: a.Size, version: t.version, arch: arch}, nil
}

func (in *Installer) download(ctx context.Context, url, path string, size int64, progress func(done, total int64)) error {
	f, err := os.OpenFile(path, os.O_RDWR|os.O_CREATE, 0o600)
	if err != nil {
		return err
	}
	defer func() { _ = f.Close() }()
	have, err := f.Seek(0, io.SeekEnd)
	if err != nil {
		return err
	}
	if have == size {
		progress(have, size)
		return nil
	}
	if have > size {
		have = 0
	}
	body, resumed, err := in.open(ctx, url, have)
	if err != nil {
		return err
	}
	defer func() { _ = body.Close() }()
	if !resumed {
		have = 0
	}
	if err := f.Truncate(have); err != nil {
		return err
	}
	if _, err := f.Seek(have, io.SeekStart); err != nil {
		return err
	}
	n, err := io.Copy(f, &counter{r: io.LimitReader(body, size-have+1), done: have, total: size, report: progress})
	if err == nil && have+n != size {
		err = io.ErrUnexpectedEOF
	}
	return err
}

// dropDownloads empties the cache but for keep.
func (in *Installer) dropDownloads(keep string) {
	files, _ := filepath.Glob(filepath.Join(in.cache, "v*-nasnet-panel-offline-linux-*.tar.gz"))
	for _, f := range files {
		if f != keep {
			_ = os.Remove(f)
		}
	}
}

// counter reports how far a copy got, a few times a second.
type counter struct {
	r           io.Reader
	done, total int64
	report      func(done, total int64)
	last        time.Time
}

func (c *counter) Read(p []byte) (int, error) {
	n, err := c.r.Read(p)
	c.done += int64(n)
	if n > 0 && (time.Since(c.last) > 200*time.Millisecond || c.done == c.total) {
		c.last = time.Now()
		c.report(c.done, c.total)
	}
	return n, err
}
