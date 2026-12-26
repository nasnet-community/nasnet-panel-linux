package system

import (
	"context"
	"errors"
	"fmt"
	"net/netip"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
)

// Both under /run: hostapd never starts by itself at boot either, and an uninstall
// has nothing to look for after a restart.
const (
	namesDir      = "/run/nasnet-names"
	namesUnitPath = "/run/systemd/system/" + namesUnit + "@.service"
	namesUnit     = "nasnet-names"
)

// NamesView is one more dnsmasq, for devices the home's own must not answer: guests,
// and Wi-Fi networks with only one way out.
type NamesView struct {
	Name       string
	BridgeName string
	Port       int
	Servers    DNSMasqConfig
	// Hidden are the home's own names, which don't exist for guests.
	Hidden []LocalName
	// Home is the resolver that knows the devices, empty for guests.
	Home     string
	HomeCIDR string
}

func RenderNames(v NamesView) string {
	c := v.Servers
	var b strings.Builder
	b.WriteString("# Managed by nasnet. Do not edit — regenerated on every apply.\n\n")
	// bind-dynamic: the bridge of the guests comes and goes with their Wi-Fi
	fmt.Fprintf(&b, "port=%d\ninterface=%s\nexcept-interface=lo\nbind-dynamic\npid-file=\n", v.Port, v.BridgeName)
	b.WriteString("no-hosts\nno-ident\nbogus-priv\n")
	if v.Home == "" {
		b.WriteString("\n# Nothing about the home: no single words, none of its own names, and no\n")
		b.WriteString("# answer from outside that points into a private network.\n")
		b.WriteString("local=//\nstop-dns-rebind\n")
		for _, r := range v.Hidden {
			fmt.Fprintf(&b, "address=/%s/\n", r.Name)
			if !r.Below { // what lies under it is the internet's
				c.writeServersFor(&b, "*."+r.Name, r.Name)
			}
		}
	} else {
		b.WriteString("\n# The home's resolver knows the devices.\n")
		fmt.Fprintf(&b, "server=//%s\n", v.Home)
		if p, err := netip.ParsePrefix(v.HomeCIDR); err == nil {
			fmt.Fprintf(&b, "rev-server=%s,%s\n", p.Masked(), v.Home)
		}
		for _, r := range c.Records {
			b.WriteString(r.line())
		}
	}
	for _, f := range c.HostsFiles {
		fmt.Fprintf(&b, "addn-hosts=%s\n", f)
	}
	b.WriteString("\n")
	c.writeUpstream(&b)
	c.writeSets(&b)
	return b.String()
}

// Names runs those resolvers, each only while there is a network for it.
type Names struct {
	Dir      string
	UnitPath string
	Bin      string
}

func NewNames(p Paths) *Names { return &Names{Dir: p.NamesDir, UnitPath: p.NamesUnit, Bin: "dnsmasq"} }

func namesConf(dir, name string) string { return filepath.Join(dir, name+".conf") }

// NamesDirect is a view's config without the forwarder. An uninstall puts it in place.
func NamesDirect(dir, name string) string { return filepath.Join(dir, name+".direct") }

func namesService(name string) string { return namesUnit + "@" + name + ".service" }

func renderNamesUnit(dir string) string {
	return fmt.Sprintf(`# Managed by nasnet. Names for guests and for Wi-Fi networks with one way out.
[Unit]
Description=nasnet names for %%i
StartLimitIntervalSec=0

[Service]
ExecStart=/usr/sbin/dnsmasq --keep-in-foreground --conf-file=%s/%%i.conf
Restart=always
RestartSec=1
`, dir)
}

// Apply runs exactly these. direct are the same ones without the forwarder, nil when
// it isn't used. What didn't change only forgets: the servers behind it may have.
func (n *Names) Apply(ctx context.Context, views, direct []NamesView) error {
	if n.Dir == "" {
		return nil
	}
	var errs []error
	names := map[string]bool{}
	for _, v := range views {
		names[v.Name] = true
	}
	for _, name := range viewsIn(n.Dir) {
		if !names[name] {
			errs = append(errs, n.stop(ctx, name))
		}
	}
	if len(views) == 0 {
		return errors.Join(errs...)
	}
	if err := os.MkdirAll(n.Dir, 0o755); err != nil {
		return err
	}
	newUnit, err := replaceFile(n.UnitPath, []byte(renderNamesUnit(n.Dir)))
	if err != nil {
		return err
	}
	_, noSystemd := exec.LookPath("systemctl")
	if newUnit && noSystemd == nil {
		errs = append(errs, systemctl(ctx, "daemon-reload"))
	}
	for _, v := range views {
		conf := namesConf(n.Dir, v.Name)
		changed, err := n.replace(ctx, conf, RenderNames(v))
		if err != nil {
			errs = append(errs, fmt.Errorf("names for %s: %w", v.Name, err))
			continue
		}
		i := slices.IndexFunc(direct, func(d NamesView) bool { return d.Name == v.Name })
		if i >= 0 {
			_, err = replaceFile(NamesDirect(n.Dir, v.Name), []byte(RenderNames(direct[i])))
		} else if err = os.Remove(NamesDirect(n.Dir, v.Name)); errors.Is(err, os.ErrNotExist) {
			err = nil
		}
		errs = append(errs, err)
		if noSystemd != nil {
			continue
		}
		if changed || newUnit || exec.CommandContext(ctx, "systemctl", "is-active", "--quiet", namesService(v.Name)).Run() != nil {
			errs = append(errs, systemctl(ctx, "restart", namesService(v.Name)))
		} else {
			errs = append(errs, forgetNames(ctx, v.Name))
		}
	}
	return errors.Join(errs...)
}

// replace keeps the old file when dnsmasq can't read the new one.
func (n *Names) replace(ctx context.Context, path, body string) (bool, error) {
	if old, err := os.ReadFile(path); err == nil && string(old) == body {
		return false, nil
	}
	next := path + ".new"
	if err := os.WriteFile(next, []byte(body), 0o644); err != nil {
		return false, err
	}
	defer os.Remove(next)
	if bin, err := exec.LookPath(n.Bin); err == nil {
		if out, err := exec.CommandContext(ctx, bin, "--test", "--conf-file="+next).CombinedOutput(); err != nil {
			return false, fmt.Errorf("dnsmasq config is invalid: %w (output: %s)", err, strings.TrimSpace(string(out)))
		}
	}
	return true, os.Rename(next, path)
}

func (n *Names) stop(ctx context.Context, name string) error {
	var err error
	if _, noSystemd := exec.LookPath("systemctl"); noSystemd == nil {
		err = systemctl(ctx, "stop", namesService(name))
	}
	for _, p := range []string{namesConf(n.Dir, name), NamesDirect(n.Dir, name)} {
		if rmErr := os.Remove(p); rmErr != nil && !errors.Is(rmErr, os.ErrNotExist) {
			err = errors.Join(err, rmErr)
		}
	}
	return err
}

// Running says whether one of them answers. Without systemd nobody can tell.
func (n *Names) Running(ctx context.Context, name string) bool {
	if _, err := exec.LookPath("systemctl"); err != nil {
		return true
	}
	return exec.CommandContext(ctx, "systemctl", "is-active", "--quiet", namesService(name)).Run() == nil
}

// Forget empties their memory and has them read the ad list again.
func (n *Names) Forget(ctx context.Context) error {
	if _, err := exec.LookPath("systemctl"); err != nil {
		return nil
	}
	var errs []error
	for _, name := range viewsIn(n.Dir) {
		errs = append(errs, forgetNames(ctx, name))
	}
	return errors.Join(errs...)
}

func forgetNames(ctx context.Context, name string) error {
	return systemctl(ctx, "kill", "--signal=HUP", namesService(name))
}

// viewsIn names the resolvers that have a config in dir.
func viewsIn(dir string) []string {
	var out []string
	files, _ := filepath.Glob(filepath.Join(dir, "*.conf"))
	for _, f := range files {
		out = append(out, strings.TrimSuffix(filepath.Base(f), ".conf"))
	}
	return out
}

// restoreNames is for the undo: the files of then, and exactly those running.
func (s *Snapshotter) restoreNames(ctx context.Context, h *HostState) []error {
	if s.Paths.NamesDir == "" || h.Names == nil {
		return nil // from before there were any
	}
	tools := s.Host.withDefaults()
	var errs []error
	for _, name := range viewsIn(s.Paths.NamesDir) {
		if _, had := h.Names[name+".conf"]; !had {
			errs = append(errs, tools.Systemctl(ctx, "stop", namesService(name)))
		}
	}
	if len(h.Names) > 0 {
		if err := os.MkdirAll(s.Paths.NamesDir, 0o755); err != nil {
			return append(errs, err)
		}
		// After a restart of the router /run is empty
		if changed, err := replaceFile(s.Paths.NamesUnit, []byte(renderNamesUnit(s.Paths.NamesDir))); err != nil {
			return append(errs, err)
		} else if changed {
			errs = append(errs, systemctl(ctx, "daemon-reload"))
		}
	}
	if _, err := os.Stat(s.Paths.NamesDir); err == nil {
		if _, err := writeDirExactly(s.Paths.NamesDir, h.Names, h.NamesModes); err != nil {
			errs = append(errs, err)
		}
	}
	for file := range h.Names {
		if name, ok := strings.CutSuffix(file, ".conf"); ok {
			errs = append(errs, tools.Systemctl(ctx, "restart", namesService(name)))
		}
	}
	return errs
}
