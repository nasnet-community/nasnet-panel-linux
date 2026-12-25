package linux

import (
	"archive/tar"
	"bufio"
	"compress/gzip"
	"context"
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path"
	"strings"
)

const (
	maxUnpacked = 3 << 30
	maxEntries  = 10000
)

// bundleFile is an offline bundle on this computer, checked.
type bundleFile struct {
	path     string
	sha256   string // of the .tar.gz
	size     int64
	unpacked int64 // 0 when it wasn't read
	version  string
	arch     string
	script   []byte
}

func (b *bundleFile) dir() string { return "nasnet-panel-offline-linux-" + b.arch }

var errNotBundle = errors.New("this isn't a nasnet-panel-linux offline bundle")

// openBundle reads the whole file once: every file in it has to be on the
// signed list, and nothing else may be there.
func openBundle(ctx context.Context, name string, keys []ed25519.PublicKey) (*bundleFile, error) {
	f, err := os.Open(name)
	if err != nil {
		return nil, fmt.Errorf("couldn't open the bundle: %w", err)
	}
	defer func() { _ = f.Close() }()
	info, err := f.Stat()
	if err != nil {
		return nil, err
	}
	if !info.Mode().IsRegular() || info.Size() > maxBundle {
		return nil, errNotBundle
	}
	b := &bundleFile{path: name, size: info.Size()}
	whole := sha256.New()
	src := bufio.NewReaderSize(io.TeeReader(ctxReader{ctx, f}, whole), 1<<20)
	zr, err := gzip.NewReader(src)
	if err != nil {
		return nil, ctxOr(ctx, errNotBundle)
	}

	top := ""
	files := map[string]string{}
	keep := map[string][]byte{"bundle.json": nil, "bundle.json.sig": nil, toolName: nil}
	tr := tar.NewReader(zr)
	for entries := 0; ; entries++ {
		h, err := tr.Next()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil || entries > maxEntries {
			return nil, ctxOr(ctx, errNotBundle)
		}
		dir, rel, ok := splitEntry(h.Name)
		if !ok || (top != "" && dir != top) {
			return nil, errNotBundle
		}
		top = dir
		if h.Typeflag == tar.TypeDir {
			continue
		}
		if _, twice := files[rel]; twice || h.Typeflag != tar.TypeReg || rel == "" {
			return nil, errNotBundle
		}
		if b.unpacked += h.Size; b.unpacked > maxUnpacked {
			return nil, errNotBundle
		}
		sum := sha256.New()
		var body io.Reader = tr
		if _, wanted := keep[rel]; wanted {
			if h.Size > maxManifest {
				return nil, errNotBundle
			}
			data, err := io.ReadAll(tr)
			if err != nil {
				return nil, ctxOr(ctx, errNotBundle)
			}
			keep[rel], body = data, strings.NewReader(string(data))
		}
		if _, err := io.Copy(sum, body); err != nil {
			return nil, ctxOr(ctx, errNotBundle)
		}
		files[rel] = hex.EncodeToString(sum.Sum(nil))
	}
	// the rest of the file counts for its checksum
	if _, err := io.Copy(io.Discard, src); err != nil {
		return nil, ctxOr(ctx, err)
	}
	b.sha256 = hex.EncodeToString(whole.Sum(nil))

	list := keep["bundle.json"]
	if list == nil {
		return nil, errNotBundle
	}
	if err := verify(keys, list, keep["bundle.json.sig"]); err != nil {
		return nil, err
	}
	var m struct {
		Schema  int               `json:"schema"`
		Version string            `json:"version"`
		Arch    string            `json:"arch"`
		Files   map[string]string `json:"files"`
	}
	if err := json.Unmarshal(list, &m); err != nil || !versionRe.MatchString(m.Version) {
		return nil, errNotBundle
	}
	if m.Schema != manifestSchema {
		return nil, fmt.Errorf("bundle %s needs a newer installer. Download the latest one and try again", m.Version)
	}
	b.version, b.arch, b.script = m.Version, m.Arch, keep[toolName]
	if (b.arch != "amd64" && b.arch != "arm64") || top != b.dir() {
		return nil, errNotBundle
	}
	for name, sum := range m.Files {
		if files[name] != sum {
			return nil, fmt.Errorf("the bundle is damaged: %s doesn't match. Download it again", name)
		}
		delete(files, name)
	}
	for _, own := range []string{"bundle.json", "bundle.json.sig", "checksums.txt"} {
		delete(files, own)
	}
	for name := range files {
		return nil, fmt.Errorf("the bundle has a file that isn't on its signed list: %s", name)
	}
	if b.script == nil {
		return nil, errNotBundle
	}
	return b, nil
}

// splitEntry parts an archive name into its top folder and the path below it,
// and refuses names that lead anywhere else.
func splitEntry(name string) (top, rel string, ok bool) {
	name = strings.TrimPrefix(name, "./")
	clean := path.Clean(name)
	if name == "" || strings.HasPrefix(name, "/") || strings.Contains(name, "\\") ||
		clean != strings.TrimSuffix(name, "/") || clean == ".." || strings.HasPrefix(clean, "../") {
		return "", "", false
	}
	top, rel, _ = strings.Cut(clean, "/")
	return top, rel, top != "."
}

// ctxReader stops a long read of a local file when the person cancels.
type ctxReader struct {
	ctx context.Context
	r   io.Reader
}

func (c ctxReader) Read(p []byte) (int, error) {
	if err := c.ctx.Err(); err != nil {
		return 0, err
	}
	return c.r.Read(p)
}

func ctxOr(ctx context.Context, err error) error {
	if ctx.Err() != nil {
		return ctx.Err()
	}
	return err
}

func hashFile(ctx context.Context, name string) (string, int64, error) {
	f, err := os.Open(name)
	if err != nil {
		return "", 0, err
	}
	defer func() { _ = f.Close() }()
	h := sha256.New()
	n, err := io.Copy(h, ctxReader{ctx, f})
	return hex.EncodeToString(h.Sum(nil)), n, err
}
