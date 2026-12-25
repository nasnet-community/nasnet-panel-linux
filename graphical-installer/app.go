package main

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"regexp"
	"sync"
	"time"

	"nasnet-panel-linux-installer/internal/buildinfo"
	"nasnet-panel-linux-installer/internal/linux"

	"github.com/wailsapp/wails/v2/pkg/runtime"
)

type App struct {
	ctx       context.Context
	installer *linux.Installer

	mu      sync.Mutex
	running bool
	cancel  context.CancelFunc
}

func NewApp() *App {
	return &App{installer: linux.New()}
}

func (a *App) startup(ctx context.Context) {
	a.ctx = ctx
}

func (a *App) AppVersion() string {
	return buildinfo.Version
}

func (a *App) SelectKeyFile() (string, error) {
	dir := ""
	if home, err := os.UserHomeDir(); err == nil {
		if info, err := os.Stat(filepath.Join(home, ".ssh")); err == nil && info.IsDir() {
			dir = filepath.Join(home, ".ssh")
		}
	}
	return runtime.OpenFileDialog(a.ctx, runtime.OpenDialogOptions{
		Title:            "Select SSH private key",
		DefaultDirectory: dir,
		ShowHiddenFiles:  true,
	})
}

func (a *App) SelectBundle() (string, error) {
	return runtime.OpenFileDialog(a.ctx, runtime.OpenDialogOptions{
		Title: "Select the offline bundle",
		Filters: []runtime.FileFilter{
			// macOS only knows the last part of .tar.gz
			{DisplayName: "Offline bundle (*.tar.gz)", Pattern: "*.gz"},
		},
	})
}

var notInFileName = regexp.MustCompile(`[^A-Za-z0-9._-]+`)

func (a *App) SelectBackupPath(host string) (string, error) {
	name := "nasnet-backup-" + notInFileName.ReplaceAllString(host, "-") + time.Now().Format("-20060102-1504") + ".tar.gz"
	return runtime.SaveFileDialog(a.ctx, runtime.SaveDialogOptions{
		Title:                "Save the panel's backup",
		DefaultFilename:      name,
		CanCreateDirectories: true,
	})
}

func (*App) Steps(opts linux.Options, action, backupPath string, upload bool) []linux.StepInfo {
	return linux.Steps(opts, action, backupPath, upload)
}

// Check looks at the machine. It counts as a run, so nothing else starts beside it.
func (a *App) Check(opts linux.Options) (linux.Report, error) {
	ctx, release, err := a.claim()
	if err != nil {
		return linux.Report{}, err
	}
	defer release()
	return a.installer.Check(ctx, opts)
}

func (a *App) Start(opts linux.Options, action, backupPath string, upload bool) error {
	ctx, release, err := a.claim()
	if err != nil {
		return err
	}
	go func() {
		err := a.installer.Run(ctx, opts, action, backupPath, upload, a.events())
		release()
		if err != nil {
			runtime.EventsEmit(a.ctx, "install:error", err.Error())
		}
	}()
	return nil
}

// claim takes the single run slot.
func (a *App) claim() (context.Context, func(), error) {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.running {
		return nil, nil, errors.New("an operation is already running")
	}
	ctx, cancel := context.WithCancel(a.ctx)
	a.running, a.cancel = true, cancel
	return ctx, func() {
		a.mu.Lock()
		a.running, a.cancel = false, nil
		a.mu.Unlock()
		cancel()
	}, nil
}

func (a *App) CancelRun() {
	a.mu.Lock()
	cancel := a.cancel
	a.mu.Unlock()
	if cancel != nil {
		cancel()
	}
}

// dropCancel leaves CancelRun nothing to call, for a run that mustn't stop halfway.
func (a *App) dropCancel() {
	a.mu.Lock()
	a.cancel = nil
	a.mu.Unlock()
}

func (a *App) events() linux.Events {
	return linux.Events{
		Step: func(id, status, detail string) {
			runtime.EventsEmit(a.ctx, "install:step", map[string]any{"id": id, "status": status, "detail": detail})
		},
		Log: func(line string) {
			runtime.EventsEmit(a.ctx, "install:log", line)
		},
		Progress: func(id string, percent float64, detail string) {
			runtime.EventsEmit(a.ctx, "install:progress", map[string]any{"id": id, "percent": percent, "detail": detail})
		},
		Cancelable: func(can bool) {
			if !can {
				a.dropCancel()
			}
			runtime.EventsEmit(a.ctx, "install:cancelable", map[string]any{"value": can})
		},
		Done: func(d linux.Done) {
			runtime.EventsEmit(a.ctx, "install:done", map[string]any{
				"action": d.Action, "url": d.URL, "unreachable": d.Unreachable, "note": d.Note,
				"login": d.Login, "fingerprint": d.Fingerprint, "savedTo": d.SavedTo, "keptIn": d.KeptIn,
			})
		},
	}
}

func (a *App) OpenURL(url string) {
	runtime.BrowserOpenURL(a.ctx, url)
}
