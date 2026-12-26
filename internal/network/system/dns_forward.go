package system

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"github.com/nasnet-community/nasnet-panel-linux/pkg/dnsforward"
)

const (
	dnsDir        = "/var/lib/nasnet-dns"
	dnsUnitPath   = "/etc/systemd/system/" + DNSForwardUnit + ".service"
	dnsRuntimeDir = "/run/" + DNSForwardUnit

	// DNSForwardUnit runs apart from the panel, so a restart of the panel
	// doesn't take the home's names down.
	DNSForwardUnit = "nasnet-dns"

	// Loopback addresses of our own: dnsmasq's way to each group. No port to
	// clash with, and nothing outside this box can reach them.
	DNSForeignListen  = "127.53.0.1"
	DNSDomesticListen = "127.53.0.2"
	// For Wi-Fi networks that may never use the VPN
	DNSHomeLineListen = "127.53.0.3"
)

// DNSForward owns the service that asks the chosen servers.
type DNSForward struct {
	Dir      string // its settings; readable for dnsmasq too, for the ad list
	UnitPath string
	Socket   string
	Bin      string
	// Wait is how long it may take to listen. Tests set less.
	Wait time.Duration
}

func NewDNSForward(p Paths) *DNSForward {
	bin, _ := os.Executable()
	return &DNSForward{Dir: p.DNSDir, UnitPath: p.DNSUnit, Socket: dnsRuntimeDir + "/status.sock",
		Bin: bin, Wait: 10 * time.Second}
}

func (f *DNSForward) ConfPath() string   { return DNSForwardConf(f.Dir) }
func (f *DNSForward) AdListPath() string { return filepath.Join(f.Dir, "ads.hosts") }
func DNSForwardConf(dir string) string   { return filepath.Join(dir, "forward.json") }
func DNSDirectConf(dir string) string    { return filepath.Join(dir, "direct.conf") }
func DNSForwardNames(conf string) string { return filepath.Join(filepath.Dir(conf), "names.json") }
func (f *DNSForward) configured() bool   { return f != nil && f.Dir != "" && f.UnitPath != "" }
func systemdQuote(s string) string       { return `"` + unitEscaper.Replace(s) + `"` }

var unitEscaper = strings.NewReplacer(`\`, `\\`, `"`, `\"`, "%", "%%", "$", "$$")

// RenderDNSForwardUnit names the build, so an update restarts the service with
// the new program.
func RenderDNSForwardUnit(bin, conf, socket, build string) string {
	return fmt.Sprintf(`# Managed by nasnet. Written while the home has DNS servers of its own choice.
# Build %s
[Unit]
Description=nasnet DNS forwarder
Documentation=https://github.com/nasnet-community/nasnet-panel-linux
StartLimitIntervalSec=0

[Service]
Type=simple
# An older panel put back in place has no such service: don't try forever.
ExecCondition=%s dns-forward --config %s --check
ExecStart=%s dns-forward --config %s --socket %s
Restart=always
RestartSec=1
RuntimeDirectory=%s
Environment=GOMEMLIMIT=64MiB
# Marks its sockets, listens on port 53, and reads its program wherever it is.
CapabilityBoundingSet=CAP_NET_ADMIN CAP_NET_RAW CAP_NET_BIND_SERVICE CAP_DAC_READ_SEARCH
NoNewPrivileges=yes
ProtectSystem=strict
ReadWritePaths=%s
PrivateTmp=yes
PrivateDevices=yes
ProtectKernelTunables=yes
ProtectKernelModules=yes
ProtectControlGroups=yes
RestrictAddressFamilies=AF_INET AF_UNIX AF_NETLINK
SyslogIdentifier=%s
`, build, systemdQuote(bin), systemdQuote(conf), systemdQuote(bin), systemdQuote(conf), systemdQuote(socket), DNSForwardUnit,
		filepath.Dir(conf), DNSForwardUnit)
}

func buildOf(bin string) string {
	st, err := os.Stat(bin)
	if err != nil {
		return "unknown"
	}
	return fmt.Sprintf("%d-%d", st.Size(), st.ModTime().Unix())
}

// Apply runs the service with cfg. Nothing changed and it runs: it is left alone.
func (f *DNSForward) Apply(ctx context.Context, cfg dnsforward.Config) error {
	if !f.configured() {
		return errors.New("this system can't run the DNS forwarder")
	}
	body, err := json.MarshalIndent(cfg, "", "  ")
	if err != nil {
		return err
	}
	if err := os.MkdirAll(f.Dir, 0o755); err != nil {
		return err
	}
	newConf, err := replaceFile(f.ConfPath(), body)
	if err != nil {
		return err
	}
	newUnit, err := replaceFile(f.UnitPath, []byte(RenderDNSForwardUnit(f.Bin, f.ConfPath(), f.Socket, buildOf(f.Bin))))
	if err != nil {
		return err
	}
	if _, err := exec.LookPath("systemctl"); err != nil {
		return nil // not systemd (tests, containers)
	}
	if newUnit {
		if err := systemctl(ctx, "daemon-reload"); err != nil {
			return err
		}
	}
	if newConf || newUnit || !f.Running(ctx) {
		if err := systemctl(ctx, "restart", DNSForwardUnit); err != nil {
			return err
		}
	}
	return f.waitReady(ctx)
}

// KeepDirect writes what dnsmasq needs to do without the service. An uninstall
// puts it in place (nasnet-tool.sh).
func (f *DNSForward) KeepDirect(cfg DNSMasqConfig) error {
	_, err := replaceFile(DNSDirectConf(f.Dir), []byte(RenderDNSMasq(cfg)))
	return err
}

// waitReady: dnsmasq must not be sent to an address nobody answers at yet.
func (f *DNSForward) waitReady(ctx context.Context) error {
	deadline := time.Now().Add(f.Wait)
	for {
		c, err := net.DialTimeout("unix", f.Socket, time.Second)
		if err == nil {
			return c.Close()
		}
		if time.Now().After(deadline) {
			return fmt.Errorf("the DNS forwarder didn't start; check `journalctl -u %s`", DNSForwardUnit)
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(100 * time.Millisecond):
		}
	}
}

// Serves says whether the service was set up to answer for a group.
func (f *DNSForward) Serves(group string) bool {
	var cfg dnsforward.Config
	body, err := os.ReadFile(f.ConfPath())
	if err != nil || json.Unmarshal(body, &cfg) != nil {
		return false
	}
	return slices.ContainsFunc(cfg.Groups, func(g dnsforward.Group) bool { return g.Name == group })
}

func (f *DNSForward) Running(ctx context.Context) bool {
	return exec.CommandContext(ctx, "systemctl", "is-active", "--quiet", DNSForwardUnit).Run() == nil
}

// Stop takes the service away. The addresses it learned stay for the next time.
func (f *DNSForward) Stop(ctx context.Context) error {
	if !f.configured() {
		return nil
	}
	if _, err := os.Stat(f.UnitPath); errors.Is(err, os.ErrNotExist) {
		return nil
	}
	err := systemctl(ctx, "stop", DNSForwardUnit)
	for _, p := range []string{f.UnitPath, f.ConfPath(), DNSDirectConf(f.Dir)} {
		if rmErr := os.Remove(p); rmErr != nil && !errors.Is(rmErr, os.ErrNotExist) {
			err = errors.Join(err, rmErr)
		}
	}
	return errors.Join(err, systemctl(ctx, "daemon-reload"))
}

// replaceFile says whether the content is new.
func replaceFile(path string, body []byte) (bool, error) {
	if old, err := os.ReadFile(path); err == nil && bytes.Equal(old, body) {
		return false, nil
	}
	if err := WriteDurable(path, body); err != nil {
		return false, err
	}
	return true, os.Chmod(path, 0o644)
}
