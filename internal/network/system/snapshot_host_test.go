package system

import (
	"context"
	"net/netip"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/nasnet-community/nasnet-panel-linux/pkg/nft"
)

// fakeHost is systemd and the Wi-Fi country, in a map.
type fakeHost struct {
	on      map[string]bool
	country string
	did     []string
}

func (f *fakeHost) tools() HostTools {
	return HostTools{
		UnitActive: func(_ context.Context, unit string) bool { return f.on[unit] },
		Systemctl: func(_ context.Context, verb, unit string) error {
			f.did = append(f.did, verb+" "+unit)
			f.on[unit] = verb != "stop"
			return nil
		},
		RegDomain:    func(context.Context) (string, error) { return f.country, nil },
		SetRegDomain: func(_ context.Context, code string) error { f.country = code; return nil },
	}
}

func put(t *testing.T, path, body string, mode os.FileMode) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(body), mode); err != nil {
		t.Fatal(err)
	}
}

func hostSnapshotter(t *testing.T) (*Snapshotter, *FakeBackend, *fakeHost, Paths) {
	t.Helper()
	s, be, p := newSnapshotter(t)
	root := filepath.Dir(p.StateDir)
	p.DNSMasqConf = filepath.Join(root, "dnsmasq.d", "nasnet-lan.conf")
	p.HostapdDefaults = filepath.Join(root, "default", "hostapd")
	p.IWDDir = filepath.Join(root, "iwd")
	host := &fakeHost{on: map[string]bool{}, country: "00"}
	s.Paths, s.Host = p, host.tools()
	s.Restart = func(context.Context) error { host.did = append(host.did, "networkd"); return nil }
	return s, be, host, p
}

// A box that had none of it goes back to having none of it.
func TestRestore_TakesAwayWhatAFirstSetupBrought(t *testing.T) {
	ctx := context.Background()
	s, be, host, p := hostSnapshotter(t)
	be.LinkNames = []string{"eth0"}
	be.Sysctls = map[string]string{"net.ipv4.ip_forward": "0", "net.ipv6.conf.eth0.disable_ipv6": "0"}
	put(t, filepath.Join(p.IWDDir, "main.conf"), "[General]\n", 0o644)
	snap, err := s.Capture(ctx, nil)
	if err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(t.TempDir(), "snap.json")
	if err := s.Save(snap, path); err != nil {
		t.Fatal(err)
	}

	put(t, p.DNSMasqConf, "interface=lan0\n", 0o644)
	put(t, p.HostapdDefaults, "DAEMON_CONF=x\n", 0o644)
	put(t, filepath.Join(p.IWDDir, "STARLINK.psk"), "[Security]\nPassphrase=secret99\n", 0o600)
	host.on, host.country = map[string]bool{"hostapd": true, "iwd": true, "dnsmasq": true}, "DE"
	be.LinkNames = []string{"eth0", LANBridgeName}
	be.Sysctls = map[string]string{"net.ipv4.ip_forward": "1", "net.ipv6.conf.eth0.disable_ipv6": "1"}

	// The timer only has the file.
	back, err := LoadSnapshot(path)
	if err != nil {
		t.Fatal(err)
	}
	if err := s.Restore(ctx, back); err != nil {
		t.Fatal(err)
	}
	for _, gone := range []string{p.DNSMasqConf, p.HostapdDefaults, filepath.Join(p.IWDDir, "STARLINK.psk")} {
		if _, err := os.Stat(gone); !os.IsNotExist(err) {
			t.Errorf("%s is still there", gone)
		}
	}
	if _, err := os.Stat(filepath.Join(p.IWDDir, "main.conf")); err != nil {
		t.Error("a file that is not a saved network was touched")
	}
	for unit, on := range host.on {
		if on {
			t.Errorf("%s still runs", unit)
		}
	}
	if host.country != "00" || slices.Contains(be.LinkNames, LANBridgeName) {
		t.Errorf("country %q links %v", host.country, be.LinkNames)
	}
	if be.Sysctls["net.ipv4.ip_forward"] != "0" || be.Sysctls["net.ipv6.conf.eth0.disable_ipv6"] != "0" {
		t.Errorf("sysctls = %v", be.Sysctls)
	}
}

func TestRestore_PutsTheOldServicesBackInOrder(t *testing.T) {
	ctx := context.Background()
	s, be, host, p := hostSnapshotter(t)
	be.LinkNames = []string{"eth0", LANBridgeName}
	host.on, host.country = map[string]bool{"hostapd": true, "iwd": true, "dnsmasq": true}, "DE"
	put(t, p.DNSMasqConf, "old\n", 0o640)
	put(t, filepath.Join(p.IWDDir, "Old dish.psk"), "old\n", 0o600)
	snap, err := s.Capture(ctx, nil)
	if err != nil {
		t.Fatal(err)
	}

	put(t, p.DNSMasqConf, "new\n", 0o644)
	put(t, filepath.Join(p.NetworkdDir, "20-nasnet-new.network"), "[Match]\n", 0o644)
	if err := os.Remove(filepath.Join(p.IWDDir, "Old dish.psk")); err != nil {
		t.Fatal(err)
	}
	host.on["iwd"], host.country = false, "US"
	host.did = nil
	if err := s.Restore(ctx, snap); err != nil {
		t.Fatal(err)
	}
	if got := strings.Join(host.did, ", "); got != "networkd, restart iwd, restart hostapd, restart dnsmasq" {
		t.Errorf("order = %s", got)
	}
	body, _ := os.ReadFile(p.DNSMasqConf)
	info, err := os.Stat(p.DNSMasqConf)
	if string(body) != "old\n" || err != nil || info.Mode().Perm() != 0o640 {
		t.Errorf("dnsmasq conf = %q %v", body, info.Mode())
	}
	if _, err := os.Stat(filepath.Join(p.IWDDir, "Old dish.psk")); err != nil {
		t.Error("the old saved Wi-Fi is gone")
	}
	if host.country != "DE" || !slices.Contains(be.LinkNames, LANBridgeName) {
		t.Errorf("country %q links %v", host.country, be.LinkNames)
	}
}

// A snapshot from before this existed must not stop or delete anything.
// forwardNft notes whether the box forwarded while its table was written.
type forwardNft struct {
	nft.FakeApplier
	be   *FakeBackend
	open bool
}

func (f *forwardNft) Apply(ctx context.Context, ruleset string) error {
	if v, _ := f.be.SysctlGet(ctx, "net.ipv4.ip_forward"); v == "1" {
		f.open = true
	}
	return f.FakeApplier.Apply(ctx, ruleset)
}

// Undoing "home network off" turns forwarding on again, and that waits for the filter.
func TestRestore_ForwardsOnlyBehindItsFilter(t *testing.T) {
	ctx := context.Background()
	s, be, _, _ := hostSnapshotter(t)
	table := &forwardNft{be: be}
	s.Nft = nft.NewManager(table)
	be.LinkNames = []string{"eth0", LANBridgeName}
	be.Sysctls = map[string]string{"net.ipv4.ip_forward": "0"}
	if err := s.Nft.Update(ctx, func(rs *nft.Ruleset) { rs.FilterForward = &nft.FilterForward{BridgeName: LANBridgeName} }); err != nil {
		t.Fatal(err)
	}
	be.Sysctls["net.ipv4.ip_forward"] = "1"
	snap, err := s.Capture(ctx, nil)
	if err != nil {
		t.Fatal(err)
	}
	be.Sysctls["net.ipv4.ip_forward"] = "0"
	if err := s.Restore(ctx, snap); err != nil {
		t.Fatal(err)
	}
	if table.open || be.Sysctls["net.ipv4.ip_forward"] != "1" {
		t.Errorf("open before the filter: %v, forwarding %s", table.open, be.Sysctls["net.ipv4.ip_forward"])
	}
}

// Undoing the first guest Wi-Fi takes its bridge away, undoing the last one's end
// brings it back, but never without its rules.
func TestRestore_GuestBridge(t *testing.T) {
	ctx := context.Background()
	guest := &nft.GuestNet{BridgeName: GuestBridgeName, Addr: netip.MustParsePrefix("10.79.0.1/24")}
	for _, had := range []bool{false, true} {
		s, be, host, _ := hostSnapshotter(t)
		host.on["hostapd"] = true
		table := &nft.FakeApplier{}
		s.Nft = nft.NewManager(table)
		be.LinkNames = []string{"eth0", LANBridgeName}
		set := func(on bool) {
			g := guest
			if !on {
				g = nil
			}
			if err := s.Nft.Update(ctx, func(rs *nft.Ruleset) { rs.Connmark, rs.Guest = true, g }); err != nil {
				t.Fatal(err)
			}
			if on {
				_ = be.BridgeUp(ctx, g.BridgeName, g.CIDR())
			} else {
				_ = be.LinkDel(ctx, GuestBridgeName)
			}
		}
		set(had)
		snap, err := s.Capture(ctx, nil)
		if err != nil {
			t.Fatal(err)
		}
		set(!had)
		if err := s.Restore(ctx, snap); err != nil {
			t.Fatal(err)
		}
		if slices.Contains(be.LinkNames, GuestBridgeName) != had || (s.Nft.Snapshot().Guest != nil) != had || HasAddr(be.AddrList, GuestBridgeName, "10.79.0.1/24") != had && had {
			t.Errorf("had %v: links %v, addresses %v", had, be.LinkNames, be.AddrList)
		}
	}
}

func TestRestore_AnOlderSnapshotLeavesTheHostAlone(t *testing.T) {
	ctx := context.Background()
	s, _, host, p := hostSnapshotter(t)
	snap, err := s.Capture(ctx, nil)
	if err != nil {
		t.Fatal(err)
	}
	snap.Host = nil
	put(t, p.DNSMasqConf, "new\n", 0o644)
	host.on["dnsmasq"], host.did = true, nil
	if err := s.Restore(ctx, snap); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(p.DNSMasqConf); err != nil || !host.on["dnsmasq"] {
		t.Error("an older snapshot took dnsmasq down")
	}
}
