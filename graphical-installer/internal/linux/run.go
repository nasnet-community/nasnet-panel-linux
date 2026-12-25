package linux

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

// Run installs, updates or uninstalls, and reports through ev.
func (in *Installer) Run(ctx context.Context, o Options, action, backupPath string, upload bool, ev Events) error {
	r := &run{in: in, o: o, ctx: ctx, ev: ev, action: action, backupPath: backupPath, upload: upload || o.uploads()}
	done, err := r.do()
	if r.dir != "" {
		r.c.cleanUp(ctx, r.dir)
	}
	if r.c != nil {
		r.c.close()
	}
	if err != nil {
		err = o.friendly(err)
		detail := err.Error()
		if errors.Is(err, errCancelled) {
			detail = "cancelled"
		}
		r.ev.Step(r.step, "failed", detail)
		return err
	}
	ev.Done(done)
	return nil
}

type run struct {
	in         *Installer
	o          Options
	ctx        context.Context
	ev         Events
	action     string
	backupPath string
	upload     bool

	c    *conn
	t    *tool
	dir  string // on the machine
	step string // the one running, or the one that failed
}

func (r *run) log(format string, args ...any) { r.ev.Log(r.o.scrub(fmt.Sprintf(format, args...))) }

func (r *run) begin(id string) {
	r.step = id
	r.ev.Step(id, "running", "")
}

func (r *run) end(detail string) { r.ev.Step(r.step, "success", r.o.scrub(detail)) }

func (r *run) do() (Done, error) {
	switch r.action {
	case ActionInstall, ActionUpdate, ActionUninstall:
	default:
		r.step = "connect"
		return Done{}, fmt.Errorf("unknown action %q", r.action)
	}
	if err := r.connect(); err != nil {
		return Done{}, err
	}
	if r.action == ActionUninstall {
		return r.uninstall()
	}
	bundle := ""
	if r.upload {
		var err error
		if bundle, err = r.sendBundle(); err != nil {
			return Done{}, err
		}
	}
	if err := r.noWayBack(); err != nil {
		return Done{}, err
	}
	if r.action == ActionUpdate {
		return r.update(bundle)
	}
	return r.install(bundle)
}

func (r *run) connect() error {
	r.begin("connect")
	addr, err := r.o.addr()
	if err != nil {
		return err
	}
	r.log("connecting to %s@%s", strings.TrimSpace(r.o.User), addr)
	if r.c, err = r.in.connect(r.ctx, r.o); err != nil {
		return err
	}
	state, err := r.c.sudo(r.ctx)
	if err == nil {
		err = sudoError(state)
	}
	if err != nil {
		return err
	}
	if r.t, err = r.in.tool(r.ctx, r.o, r.log); err != nil {
		return err
	}
	r.log("using nasnet-tool.sh from nasnet-panel-linux %s", r.t.version)
	if r.dir, err = r.c.workDir(r.ctx); err != nil {
		return err
	}
	if err := r.c.put(r.ctx, r.dir+"/"+toolName, r.t.script); err != nil {
		return err
	}
	r.end(strings.TrimSpace(r.o.User) + "@" + addr)
	return nil
}

// sendBundle puts the offline bundle on the machine and returns its path there.
func (r *run) sendBundle() (string, error) {
	arch, err := r.c.arch(r.ctx)
	if err != nil {
		return "", err
	}
	b := r.t.bundle
	if b == nil {
		r.begin("bundle-download")
		if b, err = r.in.downloadBundle(r.ctx, r.t, arch, r.progress); err != nil {
			return "", err
		}
		r.end(b.version + ", " + humanBytes(b.size))
	}
	r.begin("bundle-upload")
	if b.arch != arch {
		return "", wrongArch(b.arch, arch)
	}
	need := b.size + 100<<20
	if r.action == ActionInstall {
		need = b.size + max(b.unpacked, 4*b.size) // it is unpacked beside itself
	}
	if err := r.c.freeSpace(r.ctx, need); err != nil {
		return "", err
	}
	f, err := os.Open(b.path)
	if err != nil {
		return "", err
	}
	defer func() { _ = f.Close() }()
	remote := r.dir + "/bundle.tar.gz"
	if err := r.c.upload(r.ctx, remote, f, b.size, b.sha256, r.progress); err != nil {
		return "", err
	}
	if r.action == ActionInstall {
		r.log("unpacking the bundle on the machine")
		ctx, cancel := context.WithTimeout(r.ctx, 10*time.Minute)
		defer cancel()
		_, err := r.c.rootOutput(ctx, "cd "+shq(r.dir)+" && tar --no-same-owner -xzf bundle.tar.gz && rm -f bundle.tar.gz")
		if err != nil {
			return "", fmt.Errorf("unpacking the bundle on the machine failed: %w", err)
		}
		remote = r.dir + "/" + b.dir()
	}
	r.end(humanBytes(b.size))
	return remote, nil
}

func (r *run) progress(done, total int64) {
	r.ev.Progress(r.step, float64(done)*100/float64(max(total, 1)), humanBytes(done)+" / "+humanBytes(total))
}

// noWayBack: from here the script changes the machine, and stopping apt halfway breaks dpkg.
func (r *run) noWayBack() error {
	r.ev.Cancelable(false)
	return r.ctx.Err() // a cancel that came just before still counts
}

func (r *run) install(bundle string) (Done, error) {
	cmd := "bash " + shq(r.dir+"/"+toolName) + " install --router --yes --progress"
	if bundle != "" {
		cmd = "cd " + shq(bundle) + " && bash ./install.sh --yes --progress --router"
	}
	if r.o.Postgres {
		cmd += " --postgres"
	}
	res, err := r.script(context.WithoutCancel(r.ctx), cmd)
	if err != nil {
		return Done{}, err
	}
	r.in.dropDownloads("")
	link, unreachable := r.panelLink(res.URL, res.Fingerprint)
	return Done{
		Action: r.action, URL: link, Unreachable: unreachable, Version: res.Version, Fingerprint: res.Fingerprint,
		Login: &Login{Username: res.Username, Password: res.Password, CredentialsFile: res.CredentialsFile},
		Note:  "The panel is running. Open it to set up the router.",
	}, nil
}

func (r *run) update(bundle string) (Done, error) {
	cmd := "bash " + shq(r.dir+"/"+toolName) + " auto-update --yes --progress"
	if bundle != "" {
		cmd += " --file " + shq(bundle)
	}
	res, err := r.script(context.WithoutCancel(r.ctx), cmd)
	if err != nil {
		return Done{}, err
	}
	r.in.dropDownloads("")
	note := fmt.Sprintf("Updated from %s to %s.", res.From, res.Version)
	if res.From == res.Version {
		note = fmt.Sprintf("Already up to date (%s).", res.Version)
	}
	link, unreachable := r.panelLink(res.URL, "")
	return Done{Action: r.action, URL: link, Unreachable: unreachable, Version: res.Version, Note: note}, nil
}

// uninstall saves the backup here first. Until that file is safe, nothing on the machine changes.
func (r *run) uninstall() (Done, error) {
	tool := "bash " + shq(r.dir+"/"+toolName)
	if r.backupPath != "" {
		remote := r.dir + "/nasnet-backup.tar.gz"
		res, err := r.script(r.ctx, tool+" backup --progress --output "+shq(remote))
		if err != nil {
			return Done{}, err
		}
		r.begin("save")
		if err := r.c.save(r.ctx, remote, r.backupPath, res.Size, res.SHA256, r.progress); err != nil {
			return Done{}, fmt.Errorf("the backup wasn't saved, so nothing was removed: %w", err)
		}
		r.log("backup saved to %s", r.backupPath)
		r.end(filepath.Base(r.backupPath))
	}
	if err := r.noWayBack(); err != nil {
		return Done{}, err
	}
	res, err := r.script(context.WithoutCancel(r.ctx), tool+" uninstall --yes --progress")
	if err != nil {
		return Done{}, err
	}
	return Done{
		Action: r.action, SavedTo: r.backupPath, KeptIn: res.Path,
		Note: "The panel is removed. The machine keeps Xray and the installed packages.",
	}, nil
}

// script runs nasnet-tool.sh as root and follows it to its last event.
func (r *run) script(ctx context.Context, cmd string) (*event, error) {
	var result, failure *event
	out := &splitter{onLog: func(line string) { r.log("%s", line) }}
	out.onEvent = func(e event) {
		switch e.Event {
		case "step":
			status := e.Status
			switch status {
			case "ok":
				status = "success"
			case "running", "failed":
				r.step = e.ID
			}
			r.ev.Step(e.ID, status, r.o.scrub(e.Detail))
		case "result":
			result = &e
		case "error":
			failure = &e
		}
	}
	err := r.c.root(ctx, cmd+" </dev/null 2>&1", out)
	out.flush()
	var ran *cmdError
	switch {
	case result != nil:
		return result, nil
	case failure != nil:
		if failure.Step != "" {
			r.step = failure.Step
		}
		return nil, errors.New(failure.Message)
	case ctx.Err() != nil:
		return nil, ctx.Err()
	case err == nil:
		return nil, errStopped
	case errors.As(err, &ran):
		if ran.stderr != "" {
			r.log("%s", strings.TrimSpace(ran.stderr))
		}
		return nil, errStopped
	}
	return nil, errors.New(dropped[r.action])
}

var errStopped = errors.New("the script on the machine stopped without saying why. Its last lines are in the log")

var dropped = map[string]string{
	ActionInstall:   "The connection dropped, but the machine may still finish the install. Connect again in a few minutes, and choose Resume if it didn't.",
	ActionUpdate:    "The connection dropped during the update. The machine may still finish it: connect again in a few minutes to see.",
	ActionUninstall: "The connection dropped, but the machine may still finish. Connect again in a few minutes to see.",
}

// put writes a small file on the machine.
func (c *conn) put(ctx context.Context, remote string, data []byte) error {
	sum := sha256.Sum256(data)
	return c.upload(ctx, remote, bytes.NewReader(data), int64(len(data)), hex.EncodeToString(sum[:]), func(int64, int64) {})
}

// upload sends a file as the login user and checks what arrived.
func (c *conn) upload(ctx context.Context, remote string, src io.Reader, size int64, sum string, progress func(done, total int64)) error {
	err := c.run(ctx, "sh -c "+shq("umask 077; cat > "+shq(remote)), &counter{r: src, total: size, report: progress}, nil)
	if err != nil {
		return ctxOr(ctx, fmt.Errorf("the upload failed: %w", err))
	}
	sctx, cancel := context.WithTimeout(ctx, 5*time.Minute)
	defer cancel()
	out, err := c.output(sctx, "sha256sum "+shq(remote))
	if err != nil {
		return ctxOr(ctx, fmt.Errorf("the upload couldn't be checked: %w", err))
	}
	if got, _, _ := strings.Cut(lastLine(out), " "); got != sum {
		return errors.New("the upload arrived damaged. Try again")
	}
	return nil
}

func (c *conn) freeSpace(ctx context.Context, need int64) error {
	out, err := c.output(ctx, "df -Pk /var/tmp | awk 'NR==2 {print $4}'")
	if err != nil {
		return err
	}
	kb, err := strconv.ParseInt(lastLine(out), 10, 64)
	if err != nil {
		return nil // the script checks the disk too
	}
	if free := kb << 10; free < need {
		return fmt.Errorf("the machine has %s free in /var/tmp and the bundle needs %s. Free some space and try again", humanBytes(free), humanBytes(need))
	}
	return nil
}

// save brings a file from the machine here. path only appears once it is whole.
func (c *conn) save(ctx context.Context, remote, path string, size int64, sum string, progress func(done, total int64)) error {
	if sum == "" {
		return errors.New("the machine gave no checksum for it")
	}
	f, err := os.CreateTemp(filepath.Dir(path), ".nasnet-backup-*") // 0600: it holds the panel's secrets
	if err != nil {
		return err
	}
	defer func() { _ = os.Remove(f.Name()) }()
	defer func() { _ = f.Close() }()
	h := sha256.New()
	w := &writeCounter{w: io.MultiWriter(f, h), total: size, report: progress}
	if err := c.root(ctx, "cat "+shq(remote), w); err != nil {
		return ctxOr(ctx, err)
	}
	if hex.EncodeToString(h.Sum(nil)) != sum {
		return errors.New("it arrived damaged")
	}
	if err := f.Sync(); err != nil {
		return err
	}
	if err := f.Close(); err != nil {
		return err
	}
	return os.Rename(f.Name(), path)
}

type writeCounter struct {
	w           io.Writer
	done, total int64
	report      func(done, total int64)
	last        time.Time
}

func (c *writeCounter) Write(p []byte) (int, error) {
	n, err := c.w.Write(p)
	c.done += int64(n)
	if time.Since(c.last) > 200*time.Millisecond || c.done == c.total {
		c.last = time.Now()
		c.report(c.done, c.total)
	}
	return n, err
}

func humanBytes(n int64) string {
	switch {
	case n >= 1<<20:
		return fmt.Sprintf("%.1f MB", float64(n)/(1<<20))
	case n >= 1<<10:
		return fmt.Sprintf("%.1f KB", float64(n)/(1<<10))
	}
	return fmt.Sprintf("%d B", n)
}
