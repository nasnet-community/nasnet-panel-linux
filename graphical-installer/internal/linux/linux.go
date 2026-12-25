// Package linux installs nasnet-panel-linux on a Linux router over SSH. The
// install itself is nasnet-tool.sh's job: this logs in, puts that script on the
// machine, runs it as root and passes on what it says.
package linux

import (
	"context"
	"crypto/ed25519"
	"errors"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"sync"
	"time"
)

const (
	ActionInstall   = "install"
	ActionUpdate    = "update"
	ActionUninstall = "uninstall"

	SourceAuto   = "auto"   // the machine downloads, unless it can't
	SourceUpload = "upload" // this computer downloads and uploads
	SourceLocal  = "local"  // a bundle file that is here already
)

type Options struct {
	Host          string `json:"host"`
	Port          int    `json:"port"`
	User          string `json:"user"`
	Password      string `json:"password"`
	KeyPath       string `json:"keyPath"`
	KeyPassphrase string `json:"keyPassphrase"`
	SudoPassword  string `json:"sudoPassword"` // empty: the login password is tried
	Postgres      bool   `json:"postgres"`
	Source        string `json:"source"`
	BundlePath    string `json:"bundlePath"`
	TrustHostKey  string `json:"trustHostKey"` // the new fingerprint the person accepted
}

// Report is what a look at the machine found.
type Report struct {
	HostKeyChanged *HostKeyChange `json:"hostKeyChanged"` // when set, nothing else is
	Sudo           string         `json:"sudo"`           // "", or needed, wrong, denied: then nothing below is set
	Check          Check          `json:"check"`
	Version        string         `json:"version"` // what would be installed
	Upload         bool           `json:"upload"`  // the files would go through this computer
}

type HostKeyChange struct {
	Old string `json:"old"`
	New string `json:"new"`
}

// Check is the answer of "nasnet-tool.sh check".
type Check struct {
	API       int       `json:"api"`
	OS        OSInfo    `json:"os"`
	Arch      string    `json:"arch"`
	Container bool      `json:"container"`
	Cloud     string    `json:"cloud"`
	GitHub    bool      `json:"github"`
	Packages  Packages  `json:"packages"`
	FreeMB    int64     `json:"free_mb"`
	Installed Installed `json:"installed"`
	Problems  []Problem `json:"problems"`
}

type OSInfo struct {
	ID      string `json:"id"`
	Version string `json:"version"`
	Name    string `json:"name"`
}

type Packages struct {
	Missing   []string `json:"missing"`
	Reachable bool     `json:"reachable"`
}

type Installed struct {
	State      string `json:"state"` // none, incomplete or complete
	Version    string `json:"version"`
	Role       string `json:"role"`
	Deploy     string `json:"deploy"`
	Database   string `json:"database"`
	SelfUpdate bool   `json:"self_update"`
}

type Problem struct {
	Code    string `json:"code"`
	Message string `json:"message"`
}

type StepInfo struct {
	ID    string `json:"id"`
	Title string `json:"title"`
}

type Login struct {
	Username        string `json:"username"`
	Password        string `json:"password"` // empty when an earlier one was kept
	CredentialsFile string `json:"credentialsFile"`
}

type Done struct {
	Action      string
	URL         string
	Unreachable bool // this computer couldn't open URL
	Note        string
	Version     string
	Login       *Login
	Fingerprint string
	SavedTo     string // the backup, on this computer
	KeptIn      string // the data an uninstall kept, on the machine
}

type Events struct {
	Step     func(id, status, detail string)
	Log      func(line string)
	Progress func(id string, percent float64, detail string)
	// Cancelable(false) is the point of no return: a cancel after it does nothing.
	Cancelable func(bool)
	Done       func(Done)
}

// Installer holds what outlives a single run.
type Installer struct {
	known   *knownHosts
	http    *http.Client
	baseURL string
	keys    []ed25519.PublicKey
	cache   string // unfinished downloads, so a retry carries on

	mu   sync.Mutex
	last *tool // the script the check fetched, for the run after it

	fakeTool func() (*tool, error) // tests: a script no release has yet
}

func New() *Installer {
	in := &Installer{
		http:    &http.Client{Transport: transport()},
		baseURL: "https://github.com/nasnet-community/nasnet-panel-linux/releases",
		keys:    releaseKeys,
	}
	in.known = &knownHosts{path: filepath.Join(appDir(os.UserConfigDir), "known_hosts.json")}
	in.cache = filepath.Join(appDir(os.UserCacheDir), "downloads")
	return in
}

func appDir(base func() (string, error)) string {
	dir, err := base()
	if err != nil {
		dir = os.TempDir()
	}
	return filepath.Join(dir, "nasnet-panel-linux-installer")
}

// Steps lists what a run goes through. The ids after the app's own are the script's.
func Steps(o Options, action, backupPath string, upload bool) []StepInfo {
	steps := []StepInfo{{"connect", "Connect to the machine"}}
	add := func(id, title string) { steps = append(steps, StepInfo{id, title}) }
	upload = upload || o.uploads()
	if upload && action != ActionUninstall {
		if o.Source != SourceLocal {
			add("bundle-download", "Download the bundle")
		}
		add("bundle-upload", "Upload to the machine")
	}
	switch action {
	case ActionUpdate:
		add("update", "Update the panel")
		add("verify", "Check the panel")
	case ActionUninstall:
		if backupPath != "" {
			add("backup", "Back up the panel")
			add("save", "Save the backup here")
		}
		add("stop", "Stop the panel")
		add("data", "Keep its data on the machine")
		add("remove", "Remove its files")
	default:
		if upload {
			add("bundle", "Unpack the bundle")
		}
		add("packages", "Install system packages")
		if !upload {
			add("download", "Download the panel")
		}
		add("files", "Set up files")
		if o.Postgres {
			add("database", "Set up PostgreSQL")
		}
		add("start", "Start the panel")
		add("verify", "Check the panel")
	}
	return steps
}

func (o Options) uploads() bool { return o.Source == SourceUpload || o.Source == SourceLocal }

// Check logs in and has the script look at the machine. It changes nothing there.
func (in *Installer) Check(ctx context.Context, o Options) (Report, error) {
	rep, err := in.check(ctx, o)
	return rep, o.friendly(err)
}

func (in *Installer) check(ctx context.Context, o Options) (Report, error) {
	var rep Report
	c, err := in.connect(ctx, o)
	var changed *HostKeyError
	if errors.As(err, &changed) {
		rep.HostKeyChanged = &HostKeyChange{Old: changed.Old, New: changed.New}
		return rep, nil
	}
	if err != nil {
		return rep, err
	}
	defer c.close()
	if rep.Sudo, err = c.sudo(ctx); err != nil || rep.Sudo != "" {
		return rep, err
	}
	t, err := in.tool(ctx, o, nil)
	if err != nil {
		return rep, err
	}
	dir, err := c.workDir(ctx)
	if err != nil {
		return rep, err
	}
	defer c.cleanUp(ctx, dir)
	if err := c.put(ctx, dir+"/"+toolName, t.script); err != nil {
		return rep, err
	}
	cctx, cancel := context.WithTimeout(ctx, checkTimeout)
	defer cancel()
	out, err := c.rootOutput(cctx, "bash "+shq(dir+"/"+toolName)+" check </dev/null")
	if err != nil {
		if ctx.Err() != nil {
			return rep, ctx.Err()
		}
		return rep, fmt.Errorf("checking the machine failed: %w", err)
	}
	if rep.Check, err = parseCheck(out); err != nil {
		return rep, err
	}
	if t.arch != "" && rep.Check.Arch != "" && t.arch != rep.Check.Arch {
		return rep, wrongArch(t.arch, rep.Check.Arch)
	}
	rep.Version = t.version
	rep.Upload = o.uploads() || needsUpload(rep.Check)
	return rep, nil
}

func wrongArch(bundle, machine string) error {
	return fmt.Errorf("this bundle is for %s machines, and this one is %s. Pick the %s bundle", bundle, machine, machine)
}

// needsUpload: the machine can't get what it needs by itself.
func needsUpload(c Check) bool {
	if !c.GitHub {
		return true
	}
	return c.Installed.State != "complete" && len(c.Packages.Missing) > 0 && !c.Packages.Reachable
}

const (
	toolName     = "nasnet-tool.sh"
	checkTimeout = 90 * time.Second
)
