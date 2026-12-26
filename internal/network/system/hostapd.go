package system

import (
	"context"
	"fmt"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"sort"
	"strings"
	"unicode"

	"github.com/nasnet-community/nasnet-panel-linux/internal/agent/netif"
)

// hostapd refuses anything else at startup, so catch it here instead
const (
	wpa2MinPSKLen = 8
	wpa2MaxPSKLen = 63
)

const hostapdConfName = "nasnet-ap.conf"

const hostapdDefaultsPath = "/etc/default/hostapd"

type HostapdConfig struct {
	// IfName is the real kernel device. We never rename, so a rename orphans this.
	IfName string
	// BridgeName is required: an AP that bridges nowhere has no DHCP, no DNS
	// and no route out.
	BridgeName string

	SSID string
	PSK  string
	// CountryCode is APCountry. OldCountry is what an older version saved, for a
	// card that can't send under the new one.
	CountryCode string
	OldCountry  string

	Band    Band
	Channel int
	Hidden  bool

	RequireHT  bool
	RequireVHT bool
	// EnableAX and EnableSAE are only set after probing the binary
	EnableAX  bool
	EnableSAE bool

	// Extra are more networks on the same card and channel.
	Extra []ExtraNetwork
}

// ExtraNetwork is a network next to a card's first one. hostapd makes the
// interface and takes it away again.
type ExtraNetwork struct {
	IfName string
	BSSID  string
	SSID   string
	PSK    string
	Hidden bool
	// Route is written down so a change of it counts as a change.
	Route string
	Guest bool
}

// ExtraPrefix starts the name of every interface hostapd makes for us. They are
// no ports, so netif.List leaves them out.
const ExtraPrefix = netif.ExtraWifiPrefix

// ExtraIfName stays the same for as long as the network exists.
func ExtraIfName(card, network uint) string {
	return fmt.Sprintf("%s%d-%d", ExtraPrefix, card, network)
}

func IsExtra(ifName string) bool { return strings.HasPrefix(ifName, ExtraPrefix) }

// ExtraBSSID is the address of a card's nth extra network, from 1. Empty leaves it
// to hostapd, which wants the card's own address to end in zeros for that.
func ExtraBSSID(caps RadioCaps, n int) string {
	mac, err := net.ParseMAC(caps.MAC)
	if err != nil || len(mac) != 6 || n < 1 {
		return ""
	}
	mask, _ := net.ParseMAC(caps.MACMask)
	if len(mask) != 6 {
		mask = make(net.HardwareAddr, 6)
	}
	free := mask.String() == "00:00:00:00:00:00"
	var all []string
	if free {
		all = slices.Clone(caps.MACs)
	}
	for i := 1; i <= n+len(caps.MACs); i++ {
		m := slices.Clone(mac)
		switch {
		case !free && mask[0] == 0:
			// The card only filters by its last bits
			m[5] ^= byte(i)
		case m[0]&2 == 0:
			m[0] = (m[0] | 2) ^ byte(i-1)<<2
		default:
			m[0] ^= byte(i) << 2
		}
		all = append(all, m.String())
	}
	// A card can list its own address twice, and hostapd refuses that one.
	used := map[string]bool{mac.String(): true}
	for _, m := range all {
		m = strings.ToLower(m)
		if used[m] {
			continue
		}
		used[m] = true
		if n--; n == 0 {
			return m
		}
	}
	return ""
}

// RenderHostapd refuses every combination hostapd would reject at startup. A
// form error beats a daemon that dies 200 ms after the operator clicks Apply.
func RenderHostapd(c HostapdConfig) (string, error) {
	if c.IfName == "" {
		return "", fmt.Errorf("no interface")
	}
	if c.BridgeName == "" {
		return "", fmt.Errorf("an access point must join a LAN bridge; enable the LAN first")
	}
	for _, n := range append([]ExtraNetwork{{SSID: c.SSID, PSK: c.PSK, Route: c.CountryCode}}, c.Extra...) {
		if err := checkNetwork(n); err != nil {
			return "", err
		}
	}
	if RegDomainIsUnset(c.CountryCode) {
		return "", fmt.Errorf("a country code is required: the default regulatory domain marks " +
			"nearly all 5 GHz as no-initiating-radiation, and hostapd refuses to start")
	}
	if c.Channel <= 0 {
		return "", fmt.Errorf("no channel selected")
	}

	// It takes an op_class, WPA3 alone and required MFP, and none of that is below
	if c.Band == Band6G {
		return "", fmt.Errorf("an access point can't run on 6 GHz; use 2.4 or 5 GHz")
	}

	hwMode := "g"
	if c.Band == Band5G {
		hwMode = "a"
	}

	var b strings.Builder
	b.WriteString("# Managed by nasnet. Do not edit — regenerated on every apply.\n\n")
	fmt.Fprintf(&b, "interface=%s\n", c.IfName)
	// hostapd does the enslaving, not a .network file, so the AP inherits the
	// whole LAN plane and gets no addressing of its own
	fmt.Fprintf(&b, "bridge=%s\n", c.BridgeName)
	b.WriteString("driver=nl80211\n")
	b.WriteString("ctrl_interface=/var/run/hostapd\n")
	b.WriteString("ctrl_interface_group=0\n\n")

	fmt.Fprintf(&b, "ssid=%s\n", c.SSID)
	fmt.Fprintf(&b, "country_code=%s\n", normalizeRegDomain(c.CountryCode))
	// ieee80211d/h make hostapd honour the regdomain instead of assuming the world one
	b.WriteString("ieee80211d=1\n")
	if hwMode == "a" {
		b.WriteString("ieee80211h=1\n")
	}
	fmt.Fprintf(&b, "hw_mode=%s\n", hwMode)
	fmt.Fprintf(&b, "channel=%d\n", c.Channel)
	if c.Hidden {
		b.WriteString("ignore_broadcast_ssid=1\n")
	}
	b.WriteString("\n")

	b.WriteString("ieee80211n=1\n")
	b.WriteString("wmm_enabled=1\n")
	if c.RequireHT {
		b.WriteString("require_ht=1\n")
	}
	if hwMode == "a" {
		b.WriteString("ieee80211ac=1\n")
		if c.RequireVHT {
			b.WriteString("require_vht=1\n")
		}
	}
	if c.EnableAX {
		b.WriteString("ieee80211ax=1\n")
	}
	b.WriteString("\n")

	writeSecurity(&b, c.PSK, c.EnableSAE)
	for _, n := range c.Extra {
		b.WriteString("\n")
		if n.Route != "" {
			fmt.Fprintf(&b, "%s%s\n", routeMark, n.Route)
		}
		fmt.Fprintf(&b, "bss=%s\n", n.IfName)
		if n.BSSID != "" {
			fmt.Fprintf(&b, "bssid=%s\n", n.BSSID)
		}
		if n.Guest {
			fmt.Fprintf(&b, "bridge=%s\n", GuestBridgeName)
			b.WriteString("ap_isolate=1\n") // the bridge never sees what stays on one card
		} else {
			fmt.Fprintf(&b, "bridge=%s\n", c.BridgeName)
		}
		b.WriteString("ctrl_interface=/var/run/hostapd\n")
		b.WriteString("ctrl_interface_group=0\n")
		fmt.Fprintf(&b, "ssid=%s\n", n.SSID)
		if n.Hidden {
			b.WriteString("ignore_broadcast_ssid=1\n")
		}
		b.WriteString("wmm_enabled=1\n")
		writeSecurity(&b, n.PSK, c.EnableSAE)
	}
	return b.String(), nil
}

// routeMark starts a comment that says where the next network's traffic goes.
const routeMark = "# route="

func checkNetwork(n ExtraNetwork) error {
	if n.SSID == "" {
		return fmt.Errorf("no SSID")
	}
	// A line break would start a setting of its own, like a second open network
	if strings.ContainsFunc(n.SSID+n.PSK+n.Route, unicode.IsControl) {
		return fmt.Errorf("the name, password or country has a control character in it")
	}
	if len(n.PSK) < wpa2MinPSKLen {
		return fmt.Errorf("the passphrase must be at least %d characters", wpa2MinPSKLen)
	}
	if len(n.PSK) > wpa2MaxPSKLen {
		return fmt.Errorf("the passphrase can't be longer than %d characters", wpa2MaxPSKLen)
	}
	return nil
}

func writeSecurity(b *strings.Builder, psk string, sae bool) {
	b.WriteString("auth_algs=1\n")
	b.WriteString("wpa=2\n")
	if sae {
		// Transition mode. ieee80211w=1 is optional MFP, which is what makes the
		// mix legal; =2 would kick every pre-802.11w client off.
		b.WriteString("wpa_key_mgmt=WPA-PSK SAE\n")
		b.WriteString("ieee80211w=1\n")
	} else {
		b.WriteString("wpa_key_mgmt=WPA-PSK\n")
	}
	b.WriteString("rsn_pairwise=CCMP\n")
	// hostapd uses this for SAE too when sae_password is unset
	fmt.Fprintf(b, "wpa_passphrase=%s\n", psk)
}

// hostapdBinaryHas greps for a symbol the build only carries when the matching
// CONFIG_* was set. hostapd has no capability-reporting flag.
func hostapdBinaryHas(ctx context.Context, bin string, symbols ...string) bool {
	if bin == "" {
		bin = "hostapd"
	}
	path, err := exec.LookPath(bin)
	if err != nil {
		return false
	}
	args := []string{"-c"}
	for _, s := range symbols {
		args = append(args, "-e", s)
	}
	out, err := exec.CommandContext(ctx, "grep", append(args, path)...).Output()
	if err != nil {
		return false
	}
	return strings.TrimSpace(string(out)) != "0"
}

func HostapdSupportsAX(ctx context.Context, bin string) bool {
	return hostapdBinaryHas(ctx, bin, "he_oper", "ieee80211ax")
}

func HostapdSupportsSAE(ctx context.Context, bin string) bool {
	return hostapdBinaryHas(ctx, bin, "sae_groups", "sae_pwe")
}

// Allows reports whether an access point may start on this channel right now.
func (c RadioCaps) Allows(b Band, number int) bool {
	return slices.ContainsFunc(c.BeaconableChannels(b), func(ch Channel) bool { return ch.Number == number })
}

// lowest5GHz ends the four channels that are open to indoor use nearly everywhere.
const lowest5GHz = 48

// QuietChannel is PickChannel with ears: among the channels it would take, the
// one with the least noise from the neighbours.
func QuietChannel(caps RadioCaps, b Band, air []AirNetwork) (int, error) {
	best, err := PickChannel(caps, b)
	if err != nil || len(air) == 0 {
		return best, err
	}
	// Channels are 5 MHz apart on 2.4 GHz but a network is 20 wide
	reach := 0
	if b == Band2G {
		reach = 4
	}
	noise := func(ch int) int {
		sum := 0
		for _, n := range air {
			d := channelForFreq(n.FreqMHz) - ch
			if bandForFreq(n.FreqMHz) != b || d > reach || d < -reach {
				continue
			}
			sum += SignalPercent(n.SignalDBm) + 1
		}
		return sum
	}
	least := noise(best)
	for _, ch := range caps.BeaconableChannels(b) {
		if b == Band2G && ch.Number != 1 && ch.Number != 6 && ch.Number != 11 {
			continue
		}
		// Not every phone looks at the upper half of 5 GHz
		if b == Band5G && best <= lowest5GHz && ch.Number > lowest5GHz {
			continue
		}
		if n := noise(ch.Number); n < least {
			best, least = ch.Number, n
		}
	}
	return best, nil
}

// PickChannel prefers the non-overlapping 2.4 GHz channels; on 5 GHz it takes
// the lowest clear one, which avoids DFS without implementing it.
func PickChannel(caps RadioCaps, b Band) (int, error) {
	avail := caps.BeaconableChannels(b)
	if len(avail) == 0 {
		return 0, fmt.Errorf("no usable channel on %s: every channel is radar-required, "+
			"no-initiating-radiation, or disabled by the regulatory domain (%s)", b, caps.Phy)
	}

	sort.Slice(avail, func(i, j int) bool { return avail[i].Number < avail[j].Number })

	if b == Band2G {
		for _, want := range []int{1, 6, 11} {
			for _, ch := range avail {
				if ch.Number == want {
					return want, nil
				}
			}
		}
	}
	return avail[0].Number, nil
}

// Hostapd owns the config file and the daemon
type Hostapd struct {
	ConfPath string
	Bin      string
	// DefaultsPath is /etc/default/hostapd, where the packaged unit reads DAEMON_CONF
	DefaultsPath string
	// Seams for tests; NewHostapd points them at systemctl
	IsRunning func(context.Context) bool
	Restart   func(context.Context) error
	Stopper   func(context.Context) error
	LostCard  func(ifName string) bool
}

func NewHostapd(p Paths) *Hostapd {
	dir := p.HostapdDir
	if dir == "" {
		dir = "/etc/hostapd"
	}
	h := &Hostapd{
		ConfPath:     filepath.Join(dir, hostapdConfName),
		Bin:          "hostapd",
		DefaultsPath: hostapdDefaultsPath,
	}
	h.IsRunning = func(ctx context.Context) bool {
		return exec.CommandContext(ctx, "systemctl", "is-active", "--quiet", "hostapd").Run() == nil
	}
	h.Restart = func(ctx context.Context) error {
		// Debian's package masks its own unit when it finds no config at install
		if err := systemctl(ctx, "unmask", "hostapd"); err != nil {
			return err
		}
		return systemctl(ctx, "restart", "hostapd")
	}
	h.Stopper = func(ctx context.Context) error { return systemctl(ctx, "stop", "hostapd") }
	h.LostCard = lostCard
	return h
}

// rendered runs the whole pre-flight and returns the config text. Shared by
// Start and Ensure so the two cannot disagree about what correct looks like.
func (h *Hostapd) rendered(ctx context.Context, c HostapdConfig, caps RadioCaps) (string, error) {
	if !caps.SupportsAP {
		return "", fmt.Errorf("radio %s does not support AP mode", caps.Phy)
	}
	// The regdomain moves before hostapd ever sees the channel. Guarded on iw
	// being present so tests and dev machines render without shelling out.
	if _, err := exec.LookPath("iw"); err == nil {
		if p, err := NewRadioProber(); err == nil {
			var ok bool
			if c.CountryCode, ok = h.settleCountry(ctx, c, &caps, p); !ok {
				return "", fmt.Errorf("radio %s cannot beacon on %s", caps.Phy, c.Band)
			}
		}
	}
	// A saved channel can be forbidden by now, and hostapd would not start on it
	if c.Channel == 0 || !caps.Allows(c.Band, c.Channel) {
		ch, err := PickChannel(caps, c.Band)
		if err != nil {
			return "", err
		}
		c.Channel = ch
	}

	// The binary decides the security and PHY ceiling, never a knob
	c.EnableAX = c.EnableAX && HostapdSupportsAX(ctx, h.Bin)
	c.EnableSAE = HostapdSupportsSAE(ctx, h.Bin)
	return RenderHostapd(c)
}

// settleCountry sets the country and looks at what the card offers then. A card
// that keeps a country of its own takes no notice, so only its channels count.
func (h *Hostapd) settleCountry(ctx context.Context, c HostapdConfig, caps *RadioCaps, p RadioProber) (string, bool) {
	for _, code := range []string{c.CountryCode, c.OldCountry} {
		if RegDomainIsUnset(code) {
			continue
		}
		if SetRegDomain(ctx, code) == nil {
			_ = waitRegDomain(ctx, code)
		}
		// Re-probe: the channel list is what just moved
		fresh, err := p.RadioFor(ctx, caps.Phy)
		if err != nil {
			return c.CountryCode, true
		}
		if fresh.CanBeacon(c.Band) {
			*caps = *fresh
			return code, true
		}
	}
	return "", false
}

// Served is a network hostapd was told to make.
type Served struct {
	IfName, Route string
	Guest         bool
}

// Serves reads them from its files, so a new panel knows them too.
func (h *Hostapd) Serves() []Served {
	var out []Served
	for _, path := range []string{h.ConfPath, h.secondConf()} {
		b, _ := os.ReadFile(path)
		route := ""
		for line := range strings.Lines(string(b)) {
			line = strings.TrimSpace(line)
			if r, ok := strings.CutPrefix(line, routeMark); ok {
				route = r
				continue
			}
			name, ok := strings.CutPrefix(line, "interface=")
			if !ok {
				name, ok = strings.CutPrefix(line, "bss=")
			}
			if ok {
				out = append(out, Served{IfName: name, Route: route})
				route = ""
			} else if line == "bridge="+GuestBridgeName && len(out) > 0 {
				out[len(out)-1].Guest = true
			}
		}
	}
	return out
}

func servesRouted(p Paths) bool {
	return p.HostapdDir != "" && slices.ContainsFunc(NewHostapd(p).Serves(), func(s Served) bool { return s.Route != "" || s.Guest })
}

// APUnit is one radio's access point.
type APUnit struct {
	Config HostapdConfig
	Caps   RadioCaps
}

const hostapdManaged = "# Managed by nasnet."

func (h *Hostapd) secondConf() string {
	return strings.TrimSuffix(h.ConfPath, ".conf") + "-2.conf"
}

// stockConf is the file Ubuntu's unit insists on before it starts at all.
func (h *Hostapd) stockConf() string {
	return filepath.Join(filepath.Dir(h.ConfPath), "hostapd.conf")
}

// defaults names the config files for the unit. It quotes DAEMON_CONF but
// splits DAEMON_OPTS, so the second file goes there.
func (h *Hostapd) defaults(two bool) string {
	body := fmt.Sprintf("%s\nDAEMON_CONF=\"%s\"\n", hostapdManaged, h.ConfPath)
	if two {
		body += fmt.Sprintf("DAEMON_OPTS=\"%s\"\n", h.secondConf())
	}
	return body
}

func (h *Hostapd) writeStock() error {
	if b, err := os.ReadFile(h.stockConf()); err == nil && len(b) > 0 {
		return nil
	}
	body := hostapdManaged + " The settings are in " + filepath.Base(h.ConfPath) + ".\n"
	return os.WriteFile(h.stockConf(), []byte(body), 0o644)
}

func (h *Hostapd) write(confs []string) error {
	if err := os.MkdirAll(filepath.Dir(h.ConfPath), 0o755); err != nil {
		return fmt.Errorf("hostapd conf dir: %w", err)
	}
	// 0600: they hold the passphrase
	if err := os.WriteFile(h.ConfPath, []byte(confs[0]), 0o600); err != nil {
		return fmt.Errorf("write hostapd conf: %w", err)
	}
	if len(confs) > 1 {
		if err := os.WriteFile(h.secondConf(), []byte(confs[1]), 0o600); err != nil {
			return fmt.Errorf("write hostapd conf: %w", err)
		}
	} else if err := os.Remove(h.secondConf()); err != nil && !os.IsNotExist(err) {
		return fmt.Errorf("remove hostapd conf: %w", err)
	}
	if err := os.WriteFile(h.DefaultsPath, []byte(h.defaults(len(confs) > 1)), 0o644); err != nil {
		return fmt.Errorf("write %s: %w", h.DefaultsPath, err)
	}
	if err := h.writeStock(); err != nil {
		return fmt.Errorf("write %s: %w", h.stockConf(), err)
	}
	return nil
}

// current reports whether the files already say exactly this.
func (h *Hostapd) current(confs []string) bool {
	paths := []string{h.ConfPath, h.secondConf()}
	for i, p := range paths {
		b, err := os.ReadFile(p)
		if i >= len(confs) {
			if err == nil {
				return false
			}
			continue
		}
		if err != nil || string(b) != confs[i] {
			return false
		}
	}
	b, err := os.ReadFile(h.DefaultsPath)
	return err == nil && string(b) == h.defaults(len(confs) > 1)
}

func (h *Hostapd) Start(ctx context.Context, c HostapdConfig, caps RadioCaps) error {
	conf, err := h.rendered(ctx, c, caps)
	if err != nil {
		return err
	}
	if err := h.write([]string{conf}); err != nil {
		return err
	}
	return h.Restart(ctx)
}

// Ensure is EnsureAll for one radio.
func (h *Hostapd) Ensure(ctx context.Context, c HostapdConfig, caps RadioCaps) error {
	return h.EnsureAll(ctx, []APUnit{{Config: c, Caps: caps}})
}

// EnsureAll runs one access point per radio, two at most. It restarts only when
// a config changed or the unit is down: a restart throws everyone off.
func (h *Hostapd) EnsureAll(ctx context.Context, units []APUnit) error {
	if len(units) == 0 || len(units) > 2 {
		return fmt.Errorf("hostapd runs one or two access points, not %d", len(units))
	}
	confs := make([]string, 0, len(units))
	for _, un := range units {
		conf, err := h.rendered(ctx, un.Config, un.Caps)
		if err != nil {
			return err
		}
		confs = append(confs, conf)
	}
	if h.current(confs) && h.IsRunning(ctx) {
		return nil
	}
	if err := h.write(confs); err != nil {
		return err
	}
	return h.Restart(ctx)
}

// Stop is idempotent: Reconcile calls it on every pass with no AP configured
func (h *Hostapd) Stop(ctx context.Context) error {
	if err := h.Stopper(ctx); err != nil {
		return err
	}
	gone := []string{h.ConfPath, h.secondConf()}
	if b, err := os.ReadFile(h.stockConf()); err == nil && strings.HasPrefix(string(b), hostapdManaged) {
		gone = append(gone, h.stockConf())
	}
	for _, p := range gone {
		if err := os.Remove(p); err != nil && !os.IsNotExist(err) {
			return fmt.Errorf("remove hostapd conf: %w", err)
		}
	}
	return nil
}

// SyncHostapdDefaults points the unit at the files that are there. A rollback
// puts the config folder back but not /etc/default.
func SyncHostapdDefaults(p Paths) {
	if p.HostapdDir != DefaultPaths().HostapdDir {
		return
	}
	h := NewHostapd(p)
	old, err := os.ReadFile(h.DefaultsPath)
	if err != nil || !strings.HasPrefix(string(old), hostapdManaged) {
		return
	}
	_, err = os.Stat(h.secondConf())
	if body := h.defaults(err == nil); body != string(old) {
		_ = os.WriteFile(h.DefaultsPath, []byte(body), 0o644)
	}
}

// EnsureUnitActive converges a unit without a needless restart
func EnsureUnitActive(ctx context.Context, unit string, want bool) error {
	active := exec.CommandContext(ctx, "systemctl", "is-active", "--quiet", unit).Run() == nil
	switch {
	case want && !active:
		return systemctl(ctx, "start", unit)
	case !want && active:
		return systemctl(ctx, "stop", unit)
	}
	return nil
}
