package system

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strings"
	"time"

	"github.com/nasnet-community/nasnet-panel-linux/internal/network/domain"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/nft"
)

// snapshotVersion guards against reading a snapshot written by a future build
const snapshotVersion = 1

// cloudInitDropIn disables cloud-init's network config. Written by the takeover,
// removed by a restore that predates it.
const cloudInitDropIn = "99-nasnet.cfg"

// Paths locates everything the network feature owns
type Paths struct {
	NetworkdDir        string
	NetworkdConfDir    string // networkd.conf.d, where we tell it to leave our rules alone
	NetplanDir         string
	NetplanDisabledDir string
	SysctlDir          string
	RTTablesDir        string
	CloudInitDir       string
	RunNetworkdDir     string // holds netplan's generated units.
	StateDir           string
	HostapdDir         string // ours is nasnet-ap.conf inside it
	HostapdDefaults    string // where the packaged unit reads its config path
	DNSMasqConf        string
	IWDDir             string // the station side's saved networks
	IWDDropIn          string // which cards iwd may touch
	DNSDir             string // the DNS page's files
	DNSUnit            string // the forwarder's own service
	NamesDir           string // the resolvers for guests and one-way Wi-Fi networks
	NamesUnit          string
}

func DefaultPaths() Paths {
	return Paths{
		NetworkdDir:        "/etc/systemd/network",
		NetworkdConfDir:    "/etc/systemd/networkd.conf.d",
		NetplanDir:         "/etc/netplan",
		NetplanDisabledDir: "/etc/netplan.disabled",
		HostapdDir:         "/etc/hostapd",
		SysctlDir:          "/etc/sysctl.d",
		RTTablesDir:        "/etc/iproute2/rt_tables.d",
		CloudInitDir:       "/etc/cloud/cloud.cfg.d",
		RunNetworkdDir:     "/run/systemd/network",
		StateDir:           "/var/lib/nasnet",
		HostapdDefaults:    hostapdDefaultsPath,
		DNSMasqConf:        dnsmasqConfPath,
		IWDDir:             iwdNetworkDir,
		IWDDropIn:          iwdDropInPath,
		DNSDir:             dnsDir,
		DNSUnit:            dnsUnitPath,
		NamesDir:           namesDir,
		NamesUnit:          namesUnitPath,
	}
}

// Snapshot is everything needed to put the box back as it was
type Snapshot struct {
	InterfacesCaptured bool                     `json:"interfaces_captured,omitempty"`
	Interfaces         []domain.InterfaceIntent `json:"interfaces,omitempty"`
	Version            int                      `json:"version"`
	TakenAt            time.Time                `json:"taken_at"`

	NetworkdFiles     map[string][]byte `json:"networkd_files"`
	NetworkdConfFiles map[string][]byte `json:"networkd_conf_files"`
	NetplanFiles      map[string][]byte `json:"netplan_files"`
	SysctlFiles       map[string][]byte `json:"sysctl_files"`
	RTTablesFiles     map[string][]byte `json:"rt_tables_files"`

	// Modes, kept separate so a snapshot written by an older build still loads.
	// netplan refuses to be world-readable, so 0644 everywhere is not safe.
	NetworkdModes     map[string]uint32 `json:"networkd_modes,omitempty"`
	NetworkdConfModes map[string]uint32 `json:"networkd_conf_modes,omitempty"`
	NetplanModes      map[string]uint32 `json:"netplan_modes,omitempty"`
	SysctlModes       map[string]uint32 `json:"sysctl_modes,omitempty"`
	RTTablesModes     map[string]uint32 `json:"rt_tables_modes,omitempty"`

	Rules  []Rule          `json:"rules"`
	Routes map[int][]Route `json:"routes"`
	Addrs  []Addr          `json:"addrs"`
	// Links is each card's packet size and MAC, which no file puts back.
	Links map[string]LinkAttr `json:"links,omitempty"`

	NftRuleset string `json:"nft_ruleset"`
	// NftState is what a rollback restores. Kept alongside the rendered text and
	// omitempty, so an older build's snapshot still loads mid-apply.
	NftState *nft.Ruleset `json:"nft_state,omitempty"`

	MaskedUnits       []string `json:"masked_units"`
	CloudInitDisabled bool     `json:"cloud_init_disabled"`

	// LANConfig lives in the database, which no other field here covers. Without
	// it a reverted LAN change leaves the row disagreeing with the files.
	LANConfig *domain.LANConfig `json:"lan_config,omitempty"`

	// VPNProfiles is the enabled pool, empty for none. VPNPoolCaptured tells
	// that apart from an older snapshot, where empty would read as "tear it
	// all down". Configs ride separately: json:"-" on the model drops them.
	VPNPoolCaptured bool                `json:"vpn_pool_captured,omitempty"`
	VPNProfiles     []domain.VPNProfile `json:"vpn_profiles,omitempty"`
	VPNConfigs      []string            `json:"vpn_configs,omitempty"`

	// HostapdFiles is the hostapd dir, restored exactly, deletions included.
	HostapdFiles map[string][]byte `json:"hostapd_files,omitempty"`
	HostapdModes map[string]uint32 `json:"hostapd_modes,omitempty"`

	// WifiConfigs is the stored wifi intent. WifiCaptured tells an empty set
	// apart from an older snapshot. PSKs ride separately, like VPN configs.
	WifiCaptured bool                `json:"wifi_captured,omitempty"`
	WifiConfigs  []domain.WifiConfig `json:"wifi_configs,omitempty"`
	WifiPSKs     []string            `json:"wifi_psks,omitempty"`
	// WifiNetworks are the networks next to the home's own, kept the same way.
	WifiNetworksCaptured bool                 `json:"wifi_networks_captured,omitempty"`
	WifiNetworks         []domain.WifiNetwork `json:"wifi_networks,omitempty"`
	WifiNetworkPSKs      []string             `json:"wifi_network_psks,omitempty"`

	// DNS is the DNS page's settings. Nil in an older snapshot.
	DNS *domain.DNSSettings `json:"dns,omitempty"`

	Host *HostState `json:"host,omitempty"`

	// The next four are set by a setup, the one apply that changes them.
	// PanelHomeOnly is what was set before. Nil: this apply has no say in it.
	PanelHomeOnly  *bool             `json:"panel_home_only,omitempty"`
	NasNetCaptured bool              `json:"nasnet_captured,omitempty"`
	NasNet         *domain.NasNetVPN `json:"nasnet,omitempty"`
	// DropProfiles are VPNs stored for this apply only.
	DropProfiles []uint `json:"drop_profiles,omitempty"`
}

type Snapshotter struct {
	CaptureInterfaces func(context.Context) ([]domain.InterfaceIntent, error)
	RestoreInterfaces func(context.Context, []domain.InterfaceIntent) error
	Backend           Backend
	Nft               *nft.Manager
	Paths             Paths
	// Restart is swapped in tests. A reload re-reads the files but leaves a link
	// running under the one it was moved to, so a restore that changed a
	// .network file has to restart.
	Restart func(context.Context) error
	// CaptureLAN and RestoreLAN reach the database without this package knowing
	// about repositories. Both nil is fine: older snapshots have no LAN either.
	CaptureLAN func(context.Context) (*domain.LANConfig, error)
	RestoreLAN func(context.Context, *domain.LANConfig) error
	// Same for the pool. RestorePool gets an empty set for "nothing was
	// enabled", which has to tear every device down.
	CapturePool func(context.Context) ([]domain.VPNProfile, error)
	RestorePool func(context.Context, []domain.VPNProfile) error
	// And the wifi rows. Both nil is fine: older snapshots have no wifi either.
	CaptureWifi func(context.Context) ([]domain.WifiConfig, error)
	RestoreWifi func(context.Context, []domain.WifiConfig) error

	CaptureWifiNetworks func(context.Context) ([]domain.WifiNetwork, error)
	RestoreWifiNetworks func(context.Context, []domain.WifiNetwork) error
	// The DNS page's settings, next to the files they were rendered into.
	CaptureDNS func(context.Context) (*domain.DNSSettings, error)
	RestoreDNS func(context.Context, *domain.DNSSettings) error
	// RestorePanelAccess opens or closes the panel's login, as it was before a setup.
	RestorePanelAccess func(context.Context, bool) error
	// What only a setup changes on the VPN side.
	RestoreNasNet func(context.Context, *domain.NasNetVPN) error
	DropProfiles  func(context.Context, []uint) error
	// Host is swapped in tests.
	Host HostTools
	// Links reads and restores the cards. Nil uses the live kernel.
	Links LinkTuner
}

func (s *Snapshotter) links() LinkTuner {
	if s.Links != nil {
		return s.Links
	}
	return NewLinkTuner()
}

// Capture reads current state
func (s *Snapshotter) Capture(ctx context.Context, tables []int) (*Snapshot, error) {
	snap := &Snapshot{
		Version: snapshotVersion,
		TakenAt: time.Now(),
		Routes:  map[int][]Route{},
	}

	var err error
	if snap.NetworkdFiles, snap.NetworkdModes, err = readDirFiles(s.Paths.NetworkdDir); err != nil {
		return nil, fmt.Errorf("snapshot networkd: %w", err)
	}
	if snap.NetworkdConfFiles, snap.NetworkdConfModes, err = readDirFiles(s.Paths.NetworkdConfDir); err != nil {
		return nil, fmt.Errorf("snapshot networkd.conf.d: %w", err)
	}
	if snap.NetplanFiles, snap.NetplanModes, err = readDirFiles(s.Paths.NetplanDir); err != nil {
		return nil, fmt.Errorf("snapshot netplan: %w", err)
	}
	if snap.SysctlFiles, snap.SysctlModes, err = readDirFiles(s.Paths.SysctlDir); err != nil {
		return nil, fmt.Errorf("snapshot sysctl.d: %w", err)
	}
	if snap.RTTablesFiles, snap.RTTablesModes, err = readDirFiles(s.Paths.RTTablesDir); err != nil {
		return nil, fmt.Errorf("snapshot rt_tables.d: %w", err)
	}
	if snap.HostapdFiles, snap.HostapdModes, err = readDirFiles(s.Paths.HostapdDir); err != nil {
		return nil, fmt.Errorf("snapshot hostapd: %w", err)
	}

	if snap.Rules, err = s.Backend.RuleList(ctx); err != nil {
		return nil, fmt.Errorf("snapshot rules: %w", err)
	}
	for _, t := range tables {
		rs, err := s.Backend.RouteList(ctx, t)
		if err != nil {
			return nil, fmt.Errorf("snapshot routes table %d: %w", t, err)
		}
		snap.Routes[t] = rs
	}
	if snap.Addrs, err = s.Backend.Addrs(ctx); err != nil {
		return nil, fmt.Errorf("snapshot addrs: %w", err)
	}
	if snap.Links, err = s.links().LinkAttrs(ctx); err != nil {
		return nil, fmt.Errorf("snapshot the cards: %w", err)
	}

	if s.Nft != nil {
		rs := s.Nft.Snapshot()
		snap.NftRuleset = rs.Render()
		snap.NftState = &rs
	}
	if s.CaptureInterfaces != nil {
		rows, err := s.CaptureInterfaces(ctx)
		if err != nil {
			return nil, fmt.Errorf("capture interface intent: %w", err)
		}
		snap.Interfaces, snap.InterfacesCaptured = rows, true
	}
	// Fail rather than look like an older snapshot: a rollback trusts this.
	if s.CaptureLAN != nil {
		cfg, err := s.CaptureLAN(ctx)
		if err != nil {
			return nil, fmt.Errorf("capture the LAN row: %w", err)
		}
		snap.LANConfig = cfg
	}
	if s.CaptureDNS != nil {
		if snap.DNS, err = s.CaptureDNS(ctx); err != nil {
			return nil, fmt.Errorf("capture the DNS settings: %w", err)
		}
	}
	if s.CapturePool != nil {
		rows, err := s.CapturePool(ctx)
		if err != nil {
			return nil, fmt.Errorf("capture the VPN pool: %w", err)
		}
		snap.VPNProfiles, snap.VPNPoolCaptured = rows, true
		for i := range rows {
			snap.VPNConfigs = append(snap.VPNConfigs, rows[i].Config)
		}
	}
	if s.CaptureWifi != nil {
		rows, err := s.CaptureWifi(ctx)
		if err != nil {
			return nil, fmt.Errorf("capture the wifi rows: %w", err)
		}
		snap.WifiConfigs, snap.WifiCaptured = rows, true
		for i := range rows {
			snap.WifiPSKs = append(snap.WifiPSKs, rows[i].PSK)
		}
	}
	if s.CaptureWifiNetworks != nil {
		rows, err := s.CaptureWifiNetworks(ctx)
		if err != nil {
			return nil, fmt.Errorf("capture the added wifi networks: %w", err)
		}
		snap.WifiNetworks, snap.WifiNetworksCaptured = rows, true
		for i := range rows {
			snap.WifiNetworkPSKs = append(snap.WifiNetworkPSKs, rows[i].PSK)
		}
	}
	if snap.Host, err = s.captureHost(ctx); err != nil {
		return nil, fmt.Errorf("snapshot the services: %w", err)
	}
	// Debian masks hostapd until it has a config, and starting the Wi-Fi takes that away.
	snap.MaskedUnits = maskedUnits("NetworkManager.service", "NetworkManager-wait-online.service", "hostapd.service")
	if _, err := os.Stat(s.cloudInitPath()); err == nil {
		snap.CloudInitDisabled = true
	}

	return snap, nil
}

func (s *Snapshotter) cloudInitPath() string {
	return filepath.Join(s.Paths.CloudInitDir, cloudInitDropIn)
}

func (s *Snapshotter) Save(snap *Snapshot, path string) error {
	b, err := json.MarshalIndent(snap, "", "  ")
	if err != nil {
		return fmt.Errorf("marshal snapshot: %w", err)
	}
	// A truncated snapshot is worse than none, because the dead-man would restore
	// it.
	if err := WriteDurable(path, b); err != nil {
		return fmt.Errorf("write snapshot: %w", err)
	}
	return nil
}

func LoadSnapshot(path string) (*Snapshot, error) {
	b, err := os.ReadFile(path)
	if err != nil {
		return nil, fmt.Errorf("read snapshot: %w", err)
	}
	var snap Snapshot
	if err := json.Unmarshal(b, &snap); err != nil {
		return nil, fmt.Errorf("parse snapshot: %w", err)
	}
	// Put the configs back where the model's json:"-" dropped them.
	for i := range snap.VPNProfiles {
		if i < len(snap.VPNConfigs) {
			snap.VPNProfiles[i].Config = snap.VPNConfigs[i]
		}
	}
	for i := range snap.WifiConfigs {
		if i < len(snap.WifiPSKs) {
			snap.WifiConfigs[i].PSK = snap.WifiPSKs[i]
		}
	}
	for i := range snap.WifiNetworks {
		if i < len(snap.WifiNetworkPSKs) {
			snap.WifiNetworks[i].PSK = snap.WifiNetworkPSKs[i]
		}
	}
	if snap.Version != snapshotVersion {
		return nil, fmt.Errorf("snapshot version %d, this build understands %d",
			snap.Version, snapshotVersion)
	}
	return &snap, nil
}

// Restore is the exact inverse of an apply
func (s *Snapshotter) Restore(ctx context.Context, snap *Snapshot) error {
	var errs []string
	// linkFilesChanged tracks the dirs that decide which .network governs a
	// link. Reloading is enough to break that binding but not to restore it.
	var linkFilesChanged bool
	restoreDir := func(dir string, want map[string][]byte, modes map[string]uint32) {
		changed, err := writeDirExactly(dir, want, modes)
		if err != nil {
			errs = append(errs, fmt.Sprintf("%s: %v", dir, err))
		}
		if changed {
			linkFilesChanged = true
		}
	}
	restoreDir(s.Paths.NetworkdDir, snap.NetworkdFiles, snap.NetworkdModes)
	restoreDir(s.Paths.NetworkdConfDir, snap.NetworkdConfFiles, snap.NetworkdConfModes)
	restoreDir(s.Paths.NetplanDir, snap.NetplanFiles, snap.NetplanModes)
	restoreDir(s.Paths.SysctlDir, snap.SysctlFiles, snap.SysctlModes)
	restoreDir(s.Paths.RTTablesDir, snap.RTTablesFiles, snap.RTTablesModes)
	// A Wi-Fi network may only be on the air while the rules that keep it on its own
	// way out are there, and those go back first. hostapd starts again at the end.
	if snap.Host != nil && servesRouted(s.Paths) {
		if err := s.Host.withDefaults().Systemctl(ctx, "stop", "hostapd"); err != nil {
			errs = append(errs, fmt.Sprintf("stop the wifi: %v", err))
		}
	}
	restoreDir(s.Paths.HostapdDir, snap.HostapdFiles, snap.HostapdModes)

	// The takeover deleted netplan's generated units; putting the YAML back does
	// not recreate them, and networkd would come up owning nothing at all.
	if len(snap.NetplanFiles) > 0 {
		if err := netplanGenerate(ctx); err != nil {
			errs = append(errs, fmt.Sprintf("netplan generate: %v", err))
		}
	}

	if snap.InterfacesCaptured {
		if s.RestoreInterfaces == nil {
			errs = append(errs, "interface intent restore is unavailable")
		} else if err := s.RestoreInterfaces(ctx, snap.Interfaces); err != nil {
			errs = append(errs, fmt.Sprintf("restore interface intent: %v", err))
		}
	}
	if snap.LANConfig != nil && s.RestoreLAN != nil {
		if err := s.RestoreLAN(ctx, snap.LANConfig); err != nil {
			errs = append(errs, fmt.Sprintf("restore the LAN row: %v", err))
		}
	}
	if snap.DNS != nil && s.RestoreDNS != nil {
		if err := s.RestoreDNS(ctx, snap.DNS); err != nil {
			errs = append(errs, fmt.Sprintf("restore the DNS settings: %v", err))
		}
	}
	if snap.PanelHomeOnly != nil && s.RestorePanelAccess != nil {
		if err := s.RestorePanelAccess(ctx, *snap.PanelHomeOnly); err != nil {
			errs = append(errs, fmt.Sprintf("restore who the panel opens for: %v", err))
		}
	}

	if snap.WifiCaptured && s.RestoreWifi != nil {
		if err := s.RestoreWifi(ctx, snap.WifiConfigs); err != nil {
			errs = append(errs, fmt.Sprintf("restore the wifi rows: %v", err))
		}
	}
	if snap.WifiNetworksCaptured && s.RestoreWifiNetworks != nil {
		if err := s.RestoreWifiNetworks(ctx, snap.WifiNetworks); err != nil {
			errs = append(errs, fmt.Sprintf("restore the added wifi networks: %v", err))
		}
	}
	var iwdChanged bool
	if snap.Host != nil {
		var hostErrs []error
		iwdChanged, hostErrs = s.restoreHostFirst(ctx, snap.Host)
		if err := errors.Join(hostErrs...); err != nil {
			errs = append(errs, fmt.Sprintf("restore the services: %v", err))
		}
	} else if s.Paths.HostapdDir != "" {
		// An older snapshot: the captured dir says whether hostapd should run.
		if len(snap.HostapdFiles) == 0 {
			_ = systemctl(ctx, "stop", "hostapd")
		} else {
			SyncHostapdDefaults(s.Paths)
			_ = systemctl(ctx, "restart", "hostapd")
		}
	}

	// Empty is a real value here, so only act when the snapshot recorded it.
	if snap.VPNPoolCaptured && s.RestorePool != nil {
		if err := s.RestorePool(ctx, snap.VPNProfiles); err != nil {
			errs = append(errs, fmt.Sprintf("restore the VPN pool: %v", err))
		}
	}

	// Before networkd asks for addresses again, or it asks with the wrong MAC
	if err := ConvergeLinkAttrs(ctx, s.links(), snap.Links); err != nil {
		errs = append(errs, fmt.Sprintf("restore the cards: %v", err))
	}

	// A reload re-reads the files but leaves a link running under the one it was
	// moved to, and never recreates a .netdev. Only a restart puts both back.
	if linkFilesChanged {
		restart := s.Restart
		if restart == nil {
			restart = RestartNetworkd
		}
		if err := restart(ctx); err != nil {
			errs = append(errs, fmt.Sprintf("restart networkd: %v", err))
		}
	}

	// Put the table back as it was. Tear it down only when there was nothing
	// there: before the takeover, or a snapshot that never recorded the state.
	filtered := true
	if s.Nft != nil {
		switch {
		case snap.NftState != nil && !snap.NftState.IsZero():
			if err := s.Nft.Replace(ctx, *snap.NftState); err != nil {
				filtered = false
				errs = append(errs, fmt.Sprintf("nft restore: %v", err))
			}
		default:
			if err := s.Nft.Teardown(ctx); err != nil {
				errs = append(errs, fmt.Sprintf("nft teardown: %v", err))
			}
		}
	}
	if st := snap.NftState; filtered && st != nil && st.Guest != nil {
		if err := s.Backend.BridgeUp(ctx, st.Guest.BridgeName, st.Guest.CIDR()); err != nil {
			errs = append(errs, fmt.Sprintf("restore the guest network: %v", err))
		}
	}
	if h := snap.Host; h != nil && filtered && h.Sysctls[ipForward] != "" && h.Sysctls[ipForward] != "0" {
		if err := s.Backend.SysctlSet(ctx, ipForward, h.Sysctls[ipForward]); err != nil {
			errs = append(errs, fmt.Sprintf("sysctl %s: %v", ipForward, err))
		}
	}

	current, err := s.Backend.RuleList(ctx)
	if err != nil {
		errs = append(errs, fmt.Sprintf("rule list: %v", err))
	}
	for _, r := range current {
		if r.Pref == 0 || r.Pref >= 32766 {
			continue // stock local/main/default rules
		}
		if containsRule(snap.Rules, r) {
			continue
		}
		if err := s.Backend.RuleDel(ctx, r); err != nil {
			errs = append(errs, fmt.Sprintf("rule del pref %d: %v", r.Pref, err))
		}
	}
	for _, r := range snap.Rules {
		if r.Pref == 0 || r.Pref >= 32766 {
			continue
		}
		if err := s.Backend.RuleAdd(ctx, r); err != nil {
			errs = append(errs, fmt.Sprintf("rule add pref %d: %v", r.Pref, err))
		}
	}

	for table, want := range snap.Routes {
		have, err := s.Backend.RouteList(ctx, table)
		if err != nil {
			errs = append(errs, fmt.Sprintf("route list %d: %v", table, err))
			continue
		}
		for _, r := range have {
			if err := s.Backend.RouteDel(ctx, r); err != nil {
				errs = append(errs, fmt.Sprintf("route del %d %s: %v", table, r.Dest, err))
			}
		}
		for _, r := range restoreOrder(want) {
			if err := s.Backend.RouteReplace(ctx, r); err != nil {
				errs = append(errs, fmt.Sprintf("route replace %d %s: %v", table, r.Dest, err))
			}
		}
	}

	if snap.Host != nil {
		if err := errors.Join(s.restoreHostLast(ctx, snap, iwdChanged)...); err != nil {
			errs = append(errs, fmt.Sprintf("start the services again: %v", err))
		}
	}
	if snap.NasNetCaptured && s.RestoreNasNet != nil {
		if err := s.RestoreNasNet(ctx, snap.NasNet); err != nil {
			errs = append(errs, fmt.Sprintf("restore the NasNet VPN: %v", err))
		}
	}
	if len(snap.DropProfiles) > 0 && s.DropProfiles != nil {
		if err := s.DropProfiles(ctx, snap.DropProfiles); err != nil {
			errs = append(errs, fmt.Sprintf("remove the new VPN: %v", err))
		}
	}

	for _, unit := range snap.MaskedUnits {
		_ = exec.CommandContext(ctx, "systemctl", "mask", unit).Run()
	}
	nowMasked := maskedUnits("NetworkManager.service", "NetworkManager-wait-online.service")
	for _, unit := range unitsToUnmask(nowMasked, snap.MaskedUnits) {
		_ = exec.CommandContext(ctx, "systemctl", "unmask", unit).Run()
	}
	if !snap.CloudInitDisabled {
		_ = os.Remove(s.cloudInitPath())
	}

	if len(errs) > 0 {
		return fmt.Errorf("restore completed with errors: %s", strings.Join(errs, "; "))
	}
	return nil
}

// readDirFiles returns basename -> content for every regular file in dir.
// An unset path means the caller does not manage that directory.
func readDirFiles(dir string) (map[string][]byte, map[string]uint32, error) {
	out, modes := map[string][]byte{}, map[string]uint32{}
	if dir == "" {
		return out, modes, nil
	}
	entries, err := os.ReadDir(dir)
	if err != nil {
		if os.IsNotExist(err) {
			return out, modes, nil
		}
		return nil, nil, err
	}
	for _, e := range entries {
		if e.IsDir() {
			continue
		}
		b, err := os.ReadFile(filepath.Join(dir, e.Name()))
		if err != nil {
			return nil, nil, err
		}
		out[e.Name()] = b
		if info, err := e.Info(); err == nil {
			modes[e.Name()] = uint32(info.Mode().Perm())
		}
	}
	return out, modes, nil
}

// writeDirExactly makes dir's contents equal want.
func writeDirExactly(dir string, want map[string][]byte, modes map[string]uint32) (bool, error) {
	return writeDirMatching(dir, want, modes, func(string) bool { return true })
}

// writeDirMatching leaves the files alone that match says aren't ours.
func writeDirMatching(dir string, want map[string][]byte, modes map[string]uint32,
	match func(string) bool) (bool, error) {
	if dir == "" {
		return false, nil
	}
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return false, err
	}
	entries, err := os.ReadDir(dir)
	if err != nil {
		return false, err
	}
	changed := false
	for _, e := range entries {
		if e.IsDir() || !match(e.Name()) {
			continue
		}
		if _, keep := want[e.Name()]; !keep {
			if err := os.Remove(filepath.Join(dir, e.Name())); err != nil {
				return false, err
			}
			changed = true
		}
	}
	for name, content := range want {
		mode := os.FileMode(0o644)
		if m, ok := modes[name]; ok {
			mode = os.FileMode(m)
		}
		path := filepath.Join(dir, name)
		if old, err := os.ReadFile(path); err != nil || !bytes.Equal(old, content) {
			changed = true
		}
		if err := os.WriteFile(path, content, mode); err != nil {
			return false, err
		}
		// WriteFile only applies the mode when it creates the file.
		if err := os.Chmod(path, mode); err != nil {
			return false, err
		}
	}
	return changed, nil
}

// restoreOrder puts connected routes first: a default's gateway must be on-link
// or the kernel answers EINVAL, and snapshots list defaults first. Stable.
func restoreOrder(routes []Route) []Route {
	out := append([]Route(nil), routes...)
	sort.SliceStable(out, func(i, j int) bool {
		return out[i].Gateway == "" && out[j].Gateway != ""
	})
	return out
}

// unitsToUnmask lists what the takeover masked and the snapshot did not, so a
// revert leaves NetworkManager exactly as it found it. Without this it stays
// masked and nothing owns the links.
func unitsToUnmask(nowMasked, before []string) []string {
	was := map[string]bool{}
	for _, u := range before {
		was[u] = true
	}
	var out []string
	for _, u := range nowMasked {
		if !was[u] {
			out = append(out, u)
		}
	}
	return out
}

// netplanGenerate rebuilds /run/systemd/network from the restored YAML.
func netplanGenerate(ctx context.Context) error {
	err := exec.CommandContext(ctx, "netplan", "generate").Run()
	if errors.Is(err, exec.ErrNotFound) {
		return nil // not a netplan box
	}
	return err
}

func containsRule(rs []Rule, r Rule) bool {
	for _, x := range rs {
		if x.Equal(r) {
			return true
		}
	}
	return false
}

// maskedUnits returns which of the named units are currently masked.
func maskedUnits(units ...string) []string {
	var out []string
	for _, u := range units {
		b, _ := exec.Command("systemctl", "is-enabled", u).Output()
		if unitIsMasked(string(b)) {
			out = append(out, u)
		}
	}
	return out
}

// unitIsMasked reads `systemctl is-enabled` output
func unitIsMasked(state string) bool {
	switch strings.TrimSpace(state) {
	case "masked", "masked-runtime":
		return true
	}
	return false
}
