package system

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"time"
)

// HostState is what an apply changes outside the captured directories. Nil in
// an older snapshot.
type HostState struct {
	// Files are single files by path. A nil entry means there was none.
	Files map[string]*SavedFile `json:"files,omitempty"`
	// IWDFiles are the saved Wi-Fi networks of the station side.
	IWDFiles map[string][]byte `json:"iwd_files,omitempty"`
	IWDModes map[string]uint32 `json:"iwd_modes,omitempty"`
	// Names are the configs of the resolvers beside the home's own. Nil from before them.
	Names      map[string][]byte `json:"names"`
	NamesModes map[string]uint32 `json:"names_modes,omitempty"`
	// Services says which daemons ran.
	Services  map[string]bool   `json:"services,omitempty"`
	RegDomain string            `json:"reg_domain,omitempty"`
	Sysctls   map[string]string `json:"sysctls,omitempty"`
	Links     []string          `json:"links,omitempty"`
}

type SavedFile struct {
	Body []byte `json:"body"`
	Mode uint32 `json:"mode"`
}

// HostTools reach the host. Every nil one uses the real thing.
type HostTools struct {
	UnitActive   func(ctx context.Context, unit string) bool
	Systemctl    func(ctx context.Context, verb, unit string) error
	RegDomain    func(ctx context.Context) (string, error)
	SetRegDomain func(ctx context.Context, code string) error
}

func (h HostTools) withDefaults() HostTools {
	if h.UnitActive == nil {
		h.UnitActive = func(ctx context.Context, unit string) bool {
			return exec.CommandContext(ctx, "systemctl", "is-active", "--quiet", unit).Run() == nil
		}
	}
	if h.Systemctl == nil {
		h.Systemctl = func(ctx context.Context, verb, unit string) error {
			if unit == "" {
				return systemctl(ctx, verb)
			}
			return systemctl(ctx, verb, unit)
		}
	}
	if h.RegDomain == nil {
		h.RegDomain = ReadRegDomain
	}
	if h.SetRegDomain == nil {
		h.SetRegDomain = putRegDomainBack
	}
	return h
}

// The daemons an apply starts, stops or gives a new config.
var hostServices = []string{"hostapd", "iwd", "dnsmasq", DNSForwardUnit}

const lanAddrWait = 10 * time.Second

func (s *Snapshotter) hostFiles() []string {
	var out []string
	for _, f := range []string{s.Paths.DNSMasqConf, s.Paths.HostapdDefaults, s.Paths.IWDDropIn, s.Paths.DNSUnit} {
		if f != "" {
			out = append(out, f)
		}
	}
	if s.Paths.DNSDir != "" {
		out = append(out, DNSForwardConf(s.Paths.DNSDir), DNSDirectConf(s.Paths.DNSDir))
	}
	return out
}

func (s *Snapshotter) captureHost(ctx context.Context) (*HostState, error) {
	tools := s.Host.withDefaults()
	h := &HostState{Files: map[string]*SavedFile{}, Services: map[string]bool{}, Sysctls: map[string]string{}}
	for _, path := range s.hostFiles() {
		f, err := saveFile(path)
		if err != nil {
			return nil, err
		}
		h.Files[path] = f
	}
	all, modes, err := readDirFiles(s.Paths.IWDDir)
	if err != nil {
		return nil, err
	}
	h.IWDFiles, h.IWDModes = map[string][]byte{}, map[string]uint32{}
	for name, body := range all {
		if isIWDNetwork(name) {
			h.IWDFiles[name], h.IWDModes[name] = body, modes[name]
		}
	}
	if s.Paths.NamesDir != "" {
		if h.Names, h.NamesModes, err = readDirFiles(s.Paths.NamesDir); err != nil {
			return nil, err
		}
	}
	for _, unit := range hostServices {
		h.Services[unit] = tools.UnitActive(ctx, unit)
	}
	// Empty on a box without iw, and then there is nothing to put back.
	h.RegDomain, _ = tools.RegDomain(ctx)
	if h.Links, err = s.Backend.Links(ctx); err != nil {
		return nil, fmt.Errorf("list links: %w", err)
	}
	for _, key := range changedSysctls(h.Links) {
		// A key the kernel doesn't have can't be changed either.
		if v, err := s.Backend.SysctlGet(ctx, key); err == nil {
			h.Sysctls[key] = strings.TrimSpace(v)
		}
	}
	return h, nil
}

const ipForward = "net.ipv4.ip_forward"

// changedSysctls is everything a router apply sets, "all" before the links:
// writing "all" overwrites every link.
func changedSysctls(links []string) []string {
	keys := []string{
		ipForward, "net.ipv4.conf.all.rp_filter", "net.ipv4.tcp_fwmark_accept",
		"net.ipv4.fwmark_reflect", "net.ipv4.fib_multipath_hash_policy",
		"net.netfilter.nf_conntrack_acct",
		"net.ipv6.conf.all.disable_ipv6", "net.ipv6.conf.default.disable_ipv6",
	}
	for _, l := range links {
		keys = append(keys, "net.ipv4.conf."+l+".rp_filter", "net.ipv4.conf."+l+".arp_ignore",
			"net.ipv4.conf."+l+".arp_announce", "net.ipv6.conf."+l+".disable_ipv6")
	}
	return keys
}

// restoreHostFirst runs before networkd restarts: the files, then what must be
// off, then the kernel settings the links come up with.
func (s *Snapshotter) restoreHostFirst(ctx context.Context, h *HostState) (iwdChanged bool, errs []error) {
	tools := s.Host.withDefaults()
	limit, _ := os.ReadFile(s.Paths.IWDDropIn)
	dnsUnit, _ := os.ReadFile(s.Paths.DNSUnit)
	// Before its unit file goes, or systemd has nothing left to stop.
	if ran, known := h.Services[DNSForwardUnit]; known && !ran && tools.UnitActive(ctx, DNSForwardUnit) {
		errs = append(errs, tools.Systemctl(ctx, "stop", DNSForwardUnit))
	}
	for path, f := range h.Files {
		if err := putFileBack(path, f); err != nil {
			errs = append(errs, err)
		}
	}
	if now, _ := os.ReadFile(s.Paths.IWDDropIn); string(now) != string(limit) {
		iwdChanged = true
		errs = append(errs, tools.Systemctl(ctx, "daemon-reload", ""))
	}
	if now, _ := os.ReadFile(s.Paths.DNSUnit); string(now) != string(dnsUnit) {
		errs = append(errs, tools.Systemctl(ctx, "daemon-reload", ""))
	}
	if s.Paths.IWDDir != "" {
		if _, err := os.Stat(s.Paths.IWDDir); err == nil || len(h.IWDFiles) > 0 {
			changed, err := writeDirMatching(s.Paths.IWDDir, h.IWDFiles, h.IWDModes, isIWDNetwork)
			if err != nil {
				errs = append(errs, fmt.Errorf("saved Wi-Fi networks: %w", err))
			}
			iwdChanged = iwdChanged || changed
		}
	}
	for _, unit := range hostServices {
		// A snapshot from before this service knows nothing about it.
		if ran, known := h.Services[unit]; known && !ran && tools.UnitActive(ctx, unit) {
			if err := tools.Systemctl(ctx, "stop", unit); err != nil {
				errs = append(errs, err)
			}
		}
	}
	if h.RegDomain != "" {
		if now, err := tools.RegDomain(ctx); err == nil && now != h.RegDomain {
			if err := tools.SetRegDomain(ctx, h.RegDomain); err != nil {
				errs = append(errs, err)
			}
		}
	}
	for _, key := range changedSysctls(h.Links) {
		want, ok := h.Sysctls[key]
		if !ok || (key == ipForward && want != "0") {
			continue // turned on again once its filter is back
		}
		if now, err := s.Backend.SysctlGet(ctx, key); err != nil || strings.TrimSpace(now) == want {
			continue // the link is gone, or nothing changed
		}
		if err := s.Backend.SysctlSet(ctx, key, want); err != nil {
			errs = append(errs, fmt.Errorf("sysctl %s: %w", key, err))
		}
	}
	return iwdChanged, errs
}

// restoreHostLast starts the daemons again, once their links are back.
func (s *Snapshotter) restoreHostLast(ctx context.Context, snap *Snapshot, iwdChanged bool) []error {
	h, tools := snap.Host, s.Host.withDefaults()
	var errs []error
	for _, bridge := range []string{LANBridgeName, GuestBridgeName} {
		if slices.Contains(h.Links, bridge) {
			continue
		}
		if now, err := s.Backend.Links(ctx); err == nil && slices.Contains(now, bridge) {
			if err := s.Backend.LinkDel(ctx, bridge); err != nil {
				errs = append(errs, fmt.Errorf("remove %s: %w", bridge, err))
			}
		}
	}
	if h.Services["iwd"] && (iwdChanged || !tools.UnitActive(ctx, "iwd")) {
		errs = append(errs, tools.Systemctl(ctx, "restart", "iwd"))
	}
	if h.Services["hostapd"] {
		errs = append(errs, tools.Systemctl(ctx, "restart", "hostapd"))
	}
	if h.Services[DNSForwardUnit] {
		errs = append(errs, tools.Systemctl(ctx, "restart", DNSForwardUnit))
	}
	if h.Services["dnsmasq"] {
		// It can't bind an address that isn't there yet.
		if snap.LANConfig != nil && snap.LANConfig.Enabled {
			s.waitForAddr(ctx, snap.LANConfig.CIDR, lanAddrWait)
		}
		errs = append(errs, tools.Systemctl(ctx, "restart", "dnsmasq"))
	}
	return append(errs, s.restoreNames(ctx, h)...)
}

func (s *Snapshotter) waitForAddr(ctx context.Context, cidr string, limit time.Duration) {
	for deadline := time.Now().Add(limit); time.Now().Before(deadline); {
		addrs, err := s.Backend.Addrs(ctx)
		if err != nil || HasAddr(addrs, "", cidr) {
			return
		}
		select {
		case <-ctx.Done():
			return
		case <-time.After(250 * time.Millisecond):
		}
	}
}

func isIWDNetwork(name string) bool {
	switch filepath.Ext(name) {
	case ".psk", ".open", ".8021x":
		return true
	}
	return false
}

func saveFile(path string) (*SavedFile, error) {
	info, err := os.Stat(path)
	if errors.Is(err, os.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	body, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	return &SavedFile{Body: body, Mode: uint32(info.Mode().Perm())}, nil
}

func putFileBack(path string, f *SavedFile) error {
	if f == nil {
		if err := os.Remove(path); err != nil && !errors.Is(err, os.ErrNotExist) {
			return err
		}
		return nil
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return err
	}
	if err := os.WriteFile(path, f.Body, os.FileMode(f.Mode)); err != nil {
		return err
	}
	return os.Chmod(path, os.FileMode(f.Mode))
}

var savedRegRe = regexp.MustCompile(`^([A-Z]{2}|00)$`)

// putRegDomainBack also takes "00", the world default SetRegDomain refuses.
func putRegDomainBack(ctx context.Context, code string) error {
	if !savedRegRe.MatchString(code) {
		return nil
	}
	if out, err := exec.CommandContext(ctx, "iw", "reg", "set", code).CombinedOutput(); err != nil {
		return fmt.Errorf("iw reg set %s: %w (output: %s)", code, err, strings.TrimSpace(string(out)))
	}
	return nil
}
