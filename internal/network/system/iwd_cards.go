package system

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"time"
)

// Left alone, iwd deletes every Wi-Fi interface when it starts, hostapd's too,
// and makes its own, which go away when it stops (iwd's src/manager.c). The
// cards named with -i it takes as they are, and it never touches the others.

const iwdDropInPath = "/etc/systemd/system/iwd.service.d/10-nasnet.conf"

// iwdNoCard is a name no card has. D-Bus can start iwd at any time, so "none"
// has to be said too.
const iwdNoCard = "nasnet-no-card"

// Debian and Ubuntu keep the iwd daemon out of PATH.
var iwdPaths = []string{"/usr/libexec/iwd", "/usr/lib/iwd/iwd"}

// IWDPath is where the iwd daemon is, empty when it isn't installed.
func IWDPath() string {
	for _, p := range iwdPaths {
		if st, err := os.Stat(p); err == nil && !st.IsDir() {
			return p
		}
	}
	p, _ := exec.LookPath("iwd")
	return p
}

// LimitIWD makes iwd run with exactly these cards, or not at all for none. It
// says whether iwd was started for it.
func LimitIWD(ctx context.Context, p Paths, cards []string) (started bool, err error) {
	cards = slices.Compact(slices.Sorted(slices.Values(cards)))
	had, limited, running := iwdRuns(ctx, p)
	if len(cards) == 0 && !running && IWDPath() == "" {
		return false, nil
	}
	if err := writeIWDDropIn(ctx, p, cards); err != nil {
		return false, err
	}
	if running && limited && slices.Equal(had, cards) {
		return false, nil
	}
	if running {
		names := radioLinks()
		if err := systemctl(ctx, "stop", "iwd"); err != nil {
			return false, err
		}
		if !limited {
			waitRadiosGone(ctx)
			err = RestoreRadios(ctx, names)
		}
	}
	if len(cards) == 0 {
		return false, err
	}
	return true, errors.Join(err, systemctl(ctx, "start", "iwd"))
}

// RestartIWD makes iwd look for its cards again.
func RestartIWD(ctx context.Context) error { return systemctl(ctx, "restart", "iwd") }

// LendToIWD makes sure iwd has these cards. One that runs without a limit has
// every card already, and restarting it would drop what it is joined to.
func LendToIWD(ctx context.Context, p Paths, cards []string) error {
	had, limited, running := iwdRuns(ctx, p)
	if running && (!limited || !slices.ContainsFunc(cards, func(c string) bool { return !slices.Contains(had, c) })) {
		return nil
	}
	_, err := LimitIWD(ctx, p, cards)
	return err
}

// IWDLimited is true when iwd runs with cards the panel gave it.
func IWDLimited(ctx context.Context, p Paths) bool {
	_, limited, running := iwdRuns(ctx, p)
	return running && limited
}

func writeIWDDropIn(ctx context.Context, p Paths, cards []string) error {
	if p.IWDDropIn == "" {
		return nil
	}
	bin := IWDPath()
	if bin == "" {
		return errors.New("iwd is not installed")
	}
	if len(cards) == 0 {
		cards = []string{iwdNoCard}
	}
	body := fmt.Sprintf("# Managed by nasnet. The other Wi-Fi cards are not iwd's.\n[Service]\nExecStart=\nExecStart=%s -i %s\n",
		bin, strings.ReplaceAll(strings.Join(cards, ","), "%", "%%"))
	if old, err := os.ReadFile(p.IWDDropIn); err == nil && string(old) == body {
		return nil
	}
	if err := os.MkdirAll(filepath.Dir(p.IWDDropIn), 0o755); err != nil {
		return fmt.Errorf("limit iwd: %w", err)
	}
	if err := os.WriteFile(p.IWDDropIn, []byte(body), 0o644); err != nil {
		return fmt.Errorf("limit iwd: %w", err)
	}
	return systemctl(ctx, "daemon-reload")
}

// iwdRuns says which cards the running iwd was given. Without a limit it took
// them all.
func iwdRuns(ctx context.Context, p Paths) (cards []string, limited, running bool) {
	if exec.CommandContext(ctx, "systemctl", "is-active", "--quiet", "iwd").Run() != nil {
		return nil, false, false
	}
	args := iwdArgs(ctx)
	if args == nil {
		body, _ := os.ReadFile(p.IWDDropIn)
		args = strings.Fields(strings.ReplaceAll(string(body), "%%", "%"))
	}
	i := slices.Index(args, "-i")
	if i < 0 || i+1 >= len(args) {
		return nil, false, true
	}
	return strings.Split(args[i+1], ","), true, true
}

// iwdArgs asks the process itself: the file can be newer than it.
func iwdArgs(ctx context.Context) []string {
	out, err := exec.CommandContext(ctx, "systemctl", "show", "-p", "MainPID", "--value", "iwd").Output()
	pid := strings.TrimSpace(string(out))
	if err != nil || pid == "" || pid == "0" {
		return nil
	}
	b, err := os.ReadFile(filepath.Join("/proc", pid, "cmdline"))
	if err != nil || len(b) == 0 {
		return nil
	}
	return strings.Split(strings.TrimRight(string(b), "\x00"), "\x00")
}

var sysClass = "/sys/class"

// radioLinks maps each radio to its interface, "" for one that has none.
func radioLinks() map[string]string {
	out := map[string]string{}
	phys, _ := filepath.Glob(filepath.Join(sysClass, "ieee80211", "*"))
	for _, p := range phys {
		out[filepath.Base(p)] = ""
	}
	links, _ := filepath.Glob(filepath.Join(sysClass, "net", "*", "phy80211", "name"))
	for _, l := range links {
		name := filepath.Base(filepath.Dir(filepath.Dir(l)))
		if b, err := os.ReadFile(l); err == nil && !IsExtra(name) {
			out[strings.TrimSpace(string(b))] = name
		}
	}
	return out
}

func lostRadios() []string {
	var out []string
	for phy, link := range radioLinks() {
		if link == "" {
			out = append(out, phy)
		}
	}
	slices.Sort(out)
	return out
}

const radioStep = 100 * time.Millisecond

// waitRadiosGone waits for the kernel to clear up after an iwd without a limit.
// A driver that didn't let iwd make its own interfaces keeps them.
func waitRadiosGone(ctx context.Context) {
	for range 20 {
		if len(lostRadios()) == len(radioLinks()) || ctx.Err() != nil {
			return
		}
		time.Sleep(radioStep)
	}
}

// RestoreRadios gives every radio without an interface one again, under its old
// name if that is known.
func RestoreRadios(ctx context.Context, names map[string]string) error {
	lost := lostRadios()
	if len(lost) > 0 && names == nil {
		// One that is just coming up gets its own in a moment
		time.Sleep(10 * radioStep)
		lost = lostRadios()
	}
	var errs []error
	for _, phy := range lost {
		name := names[phy]
		if name == "" {
			name = "wlan%d"
		}
		out, err := exec.CommandContext(ctx, "iw", "phy", phy, "interface", "add", name, "type", "managed").CombinedOutput()
		if err != nil {
			errs = append(errs, fmt.Errorf("bring back the interface of %s: %w (%s)", phy, err, strings.TrimSpace(string(out))))
		}
	}
	return errors.Join(errs...)
}

// Cards are the interfaces hostapd was given.
func (h *Hostapd) Cards() []string {
	var out []string
	for _, path := range []string{h.ConfPath, h.secondConf()} {
		b, _ := os.ReadFile(path)
		for line := range strings.Lines(string(b)) {
			if name, ok := strings.CutPrefix(strings.TrimSpace(line), "interface="); ok {
				out = append(out, name)
			}
		}
	}
	return out
}

// Lost is true when hostapd's card was deleted and made again. hostapd runs on,
// but does nothing useful with the new one.
func (h *Hostapd) Lost() bool { return slices.ContainsFunc(h.Cards(), h.LostCard) }

// lostCard: hostapd puts its card in the home bridge, and a new one isn't.
func lostCard(ifName string) bool {
	dir := filepath.Join(sysClass, "net", ifName)
	if _, err := os.Stat(dir); err != nil {
		return false
	}
	_, err := os.Lstat(filepath.Join(dir, "master"))
	return err != nil
}
