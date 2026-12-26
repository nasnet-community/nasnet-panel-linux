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

	"github.com/nasnet-community/nasnet-panel-linux/pkg/nft"
)

// DNSMasqConfig is everything the LAN resolver needs. Render it and run the daemon.
type DNSMasqConfig struct {
	BridgeName string
	ListenAddr string
	RangeLow   string
	RangeHigh  string
	LeaseHours int
	// Guest is the guest networks, nil without any.
	Guest *GuestDHCP

	// Domestic answers DomesticSuffix, one line per domestic uplink so each
	// ISP's resolver is reached over its own link. Empty means no suffix server.
	Domestic       []DomesticServer
	DomesticSuffix string
	// DomesticOverVPN leaves the domestic names to the foreign servers, while the
	// VPN carries the domestic sites.
	DomesticOverVPN bool

	// Foreign are the default resolvers: one per tunnel, each bound to its
	// link so the query leaves by the same tunnel that answers it.
	Foreign []ForeignServer
	// AskAll asks every server of a name's group at once, so a silent one costs
	// nobody any time. For servers that give the same answers.
	AskAll bool

	// From NftSetSupported(), never a version check. Gates DomainSets.
	NftSetSupported bool
	// DomainSets let dnsmasq write resolved addresses into an nft set, so domain
	// rules reach LAN clients without routing them through xray
	DomainSets []DomainSet

	// Records are the home's own names, already checked.
	Records []LocalName
	// HostsFiles hold names to answer with nothing, the ad list.
	HostsFiles []string
}

// LocalName is one name the home answers itself. Below takes everything under
// the name as well.
type LocalName struct {
	Name    string
	Address string
	Below   bool
}

func (r LocalName) line() string {
	if r.Below {
		return fmt.Sprintf("address=/%s/%s\n", r.Name, r.Address)
	}
	return fmt.Sprintf("host-record=%s,%s\n", r.Name, r.Address)
}

// GuestDHCP is what guests get instead of the home's addresses.
type GuestDHCP struct {
	BridgeName string
	Addr       string
	RangeLow   string
	RangeHigh  string
}

// DomainSet maps a DNS suffix onto the nft sets dnsmasq should populate.
type DomainSet struct {
	Suffix string
	V4Set  string
	V6Set  string
}

// ForeignServer is one tunnel's resolver line.
type ForeignServer struct {
	Server string
	IfName string
}

// DomesticServer is one domestic uplink's resolver line.
type DomesticServer struct {
	Server string
	IfName string
}

// Also how DomesticOverVPN knows which of the two is in the file.
const namesOverVPN = "# No domestic line works, so its names go through the VPN as well."

// RenderDNSMasq builds the config. dnsmasq serves the LAN; the box itself uses
// resolved. Two resolvers, same policy, neither depending on the other.
func RenderDNSMasq(c DNSMasqConfig) string {
	if c.LeaseHours <= 0 {
		c.LeaseHours = 12
	}

	var b strings.Builder
	b.WriteString("# Managed by nasnet. Do not edit — regenerated on every apply.\n\n")

	// bind-interfaces binds only <ListenAddr>:53, leaving resolved's stub alone.
	// DNSStubListener=no is never set: it once left the box with no resolver.
	fmt.Fprintf(&b, "interface=%s\n", c.BridgeName)
	if c.Guest != nil {
		// At boot their bridge comes later, and the home can't wait for it
		fmt.Fprintf(&b, "interface=%s\nbind-dynamic\n", c.Guest.BridgeName)
	} else {
		b.WriteString("bind-interfaces\n")
	}
	b.WriteString("except-interface=lo\n")
	if c.ListenAddr != "" {
		fmt.Fprintf(&b, "listen-address=%s\n", c.ListenAddr)
	}
	b.WriteString("no-hosts\n")
	b.WriteString("domain-needed\n")
	b.WriteString("bogus-priv\n")

	if len(c.Records) > 0 || len(c.HostsFiles) > 0 {
		b.WriteString("\n# Names answered right here.\n")
	}
	for _, r := range c.Records {
		b.WriteString(r.line())
	}
	for _, f := range c.HostsFiles {
		fmt.Fprintf(&b, "addn-hosts=%s\n", f)
	}

	b.WriteString("\n# LAN DHCP\n")
	fmt.Fprintf(&b, "dhcp-range=%s,%s,%dh\n", c.RangeLow, c.RangeHigh, c.LeaseHours)
	// Pinned, not left to the compiled-in default: the device list reads this
	// file, and a distro changing the default would break it silently.
	fmt.Fprintf(&b, "dhcp-leasefile=%s\n", LeasePath)
	if c.ListenAddr != "" {
		fmt.Fprintf(&b, "dhcp-option=option:dns-server,%s\n", c.ListenAddr)
	}
	if g := c.Guest; g != nil {
		fmt.Fprintf(&b, "dhcp-range=set:guest,%s,%s,%dh\n", g.RangeLow, g.RangeHigh, c.LeaseHours)
		fmt.Fprintf(&b, "dhcp-option=tag:guest,option:dns-server,%s\n", g.Addr)
		// Or a guest could take the name of a device at home
		b.WriteString("dhcp-ignore-names=tag:guest\n")
	}
	// IPv4 only: IPv6 is disabled on uplinks, so there is nothing to hand out.
	b.WriteString("dhcp-authoritative\n")

	b.WriteString("\n# Split DNS. @interface binds the query to that link, so it\n")
	b.WriteString("# hits the oif rules at pref 20/21 and leaves by that uplink.\n")
	c.writeUpstream(&b)
	c.writeSets(&b)
	return b.String()
}

// writeUpstream says who is asked.
func (c DNSMasqConfig) writeUpstream(b *strings.Builder) {
	// Or dnsmasq falls back to resolv.conf and foreign names leak to the
	// domestic resolver whenever no tunnel is up.
	b.WriteString("no-resolv\n")
	if c.AskAll {
		b.WriteString("all-servers\n")
	}
	if c.DomesticOverVPN {
		b.WriteString(namesOverVPN + "\n")
	} else if c.DomesticSuffix != "" {
		writeServers(b, c.DomesticSuffix, c.domesticServers())
	}
	writeServers(b, "", c.Foreign)
}

func (c DNSMasqConfig) domesticServers() []ForeignServer {
	out := make([]ForeignServer, 0, len(c.Domestic))
	for _, d := range c.Domestic {
		out = append(out, ForeignServer(d))
	}
	return out
}

// writeServers asks these for names under suffix, or for all the rest.
func writeServers(b *strings.Builder, suffix string, servers []ForeignServer) {
	if suffix != "" {
		suffix = "/" + suffix + "/"
	}
	for _, s := range servers {
		if s.Server == "" {
			continue
		}
		line := "server=" + suffix + s.Server
		if s.IfName != "" {
			line += "@" + s.IfName
		}
		b.WriteString(line + "\n")
	}
}

// writeServersFor sends pattern to the servers that name belongs to.
func (c DNSMasqConfig) writeServersFor(b *strings.Builder, pattern, name string) {
	domestic := !c.DomesticOverVPN && slices.ContainsFunc(strings.Split(c.DomesticSuffix, "/"), func(z string) bool {
		return z != "" && (name == z || strings.HasSuffix(name, "."+z))
	})
	if domestic {
		writeServers(b, pattern, c.domesticServers())
	} else {
		writeServers(b, pattern, c.Foreign)
	}
}

// writeSets fills the sets of the split.
func (c DNSMasqConfig) writeSets(b *strings.Builder) {
	// An enrichment, never a replacement: the geoip sets still catch traffic to
	// addresses dnsmasq never resolved.
	if c.NftSetSupported && len(c.DomainSets) > 0 {
		b.WriteString("\n# Domain-based classification. Feature-detected, never\n")
		b.WriteString("# version-sniffed: some builds compile HAVE_NFTSET out.\n")
		for _, ds := range c.DomainSets {
			if ds.Suffix == "" {
				continue
			}
			if ds.V4Set != "" {
				fmt.Fprintf(b, "nftset=/%s/inet#%s#%s\n", ds.Suffix, nft.TableName, ds.V4Set)
			}
			if ds.V6Set != "" {
				fmt.Fprintf(b, "nftset=/%s/6#inet#%s#%s\n", ds.Suffix, nft.TableName, ds.V6Set)
			}
		}
	}
}

// NftSetSupported feature-detects --nftset. Never version-sniff: the specs said
// Ubuntu's 2.90 had it compiled out, the actual target has it in.
func NftSetSupported(ctx context.Context, bin string) bool {
	if bin == "" {
		bin = "dnsmasq"
	}
	return exec.CommandContext(ctx, bin, "--test",
		"--nftset=/example.com/inet#"+nft.TableName+"#probe").Run() == nil
}

// DNSMasq owns the daemon's config file and lifecycle.
type DNSMasq struct {
	ConfPath string
	Bin      string
}

const dnsmasqConfPath = "/etc/dnsmasq.d/nasnet-lan.conf"

func NewDNSMasq() *DNSMasq {
	return &DNSMasq{ConfPath: dnsmasqConfPath, Bin: "dnsmasq"}
}

func (d *DNSMasq) Write(cfg DNSMasqConfig) error {
	if err := os.MkdirAll(filepath.Dir(d.ConfPath), 0o755); err != nil {
		return fmt.Errorf("dnsmasq conf dir: %w", err)
	}
	return os.WriteFile(d.ConfPath, []byte(RenderDNSMasq(cfg)), 0o644)
}

// DomesticOverVPN is what the file says now. ok is false without a file.
func (d *DNSMasq) DomesticOverVPN() (over, ok bool) {
	b, err := os.ReadFile(d.ConfPath)
	return strings.Contains(string(b), namesOverVPN), err == nil
}

// Replace is Write and Restart. After a failure the old file is back, so the
// next look at it sees that the change is still to be made.
func (d *DNSMasq) Replace(ctx context.Context, cfg DNSMasqConfig) error {
	old, err := os.ReadFile(d.ConfPath)
	if err != nil {
		return err
	}
	if err = d.Write(cfg); err == nil {
		err = d.Restart(ctx)
	}
	if err != nil {
		return errors.Join(err, os.WriteFile(d.ConfPath, old, 0o644))
	}
	return nil
}

// DNSMasqStatus separates "no unit to start" from "the unit died", because the
// operator's next move differs: install a package, or look at why it crashed.
type DNSMasqStatus struct {
	Installed bool
	Running   bool
}

func (d *DNSMasq) Status(ctx context.Context) DNSMasqStatus {
	st := DNSMasqStatus{Installed: d.ServiceInstalled(ctx)}
	if !st.Installed {
		return st
	}
	if _, err := exec.LookPath("systemctl"); err != nil {
		st.Running = true // not systemd; nothing to report
		return st
	}
	out, _ := exec.CommandContext(ctx, "systemctl", "is-active", "dnsmasq").Output()
	st.Running = strings.TrimSpace(string(out)) == "active"
	return st
}

// ServiceInstalled reports whether there is a unit to start. dnsmasq-base ships
// the binary without one, so every other probe passes on a box that cannot serve.
func (d *DNSMasq) ServiceInstalled(ctx context.Context) bool {
	if _, err := exec.LookPath("systemctl"); err != nil {
		return true // not systemd (tests, containers); nothing to check
	}
	out, err := exec.CommandContext(ctx, "systemctl", "list-unit-files", "dnsmasq.service").Output()
	return err == nil && strings.Contains(string(out), "dnsmasq.service")
}

// Restart validates first: a bad render must not leave the LAN without DHCP.
func (d *DNSMasq) Restart(ctx context.Context) error {
	bin := d.Bin
	if bin == "" {
		bin = "dnsmasq"
	}
	if _, err := exec.LookPath(bin); err != nil {
		return nil // no dnsmasq here (tests, containers)
	}
	out, err := exec.CommandContext(ctx, bin, "--test", "--conf-file="+d.ConfPath).CombinedOutput()
	if err != nil {
		return fmt.Errorf("dnsmasq config is invalid: %w (output: %s)",
			err, strings.TrimSpace(string(out)))
	}
	if !d.ServiceInstalled(ctx) {
		return fmt.Errorf("the dnsmasq service is not installed, so the LAN would have " +
			"no DHCP and no resolver — install the dnsmasq package (dnsmasq-base alone " +
			"provides the binary but no service)")
	}
	return systemctl(ctx, "restart", "dnsmasq")
}

// A no-op when we never wrote a config, so we do not stop somebody else's.
func (d *DNSMasq) Stop(ctx context.Context) error {
	if err := os.Remove(d.ConfPath); err != nil {
		if os.IsNotExist(err) {
			return nil
		}
		return fmt.Errorf("remove dnsmasq conf: %w", err)
	}
	if !d.ServiceInstalled(ctx) {
		return nil // nothing to stop
	}
	return systemctl(ctx, "stop", "dnsmasq")
}
