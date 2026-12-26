package usecase

import (
	"context"
	"encoding/binary"
	"errors"
	"fmt"
	"net/netip"
	"net/url"
	"reflect"
	"regexp"
	"slices"
	"strings"
	"time"

	"github.com/nasnet-community/nasnet-panel-linux/internal/network/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/network/system"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/nasnetapi"
)

// Rules of a setup. The page goes by the field; these are for the log.
const (
	ruleSetupKind    = "setup_kind"
	ruleSetupPort    = "setup_port"
	ruleSetupAddress = "setup_address"
	ruleSetupHome    = "setup_home"
	ruleSetupWifi    = "setup_wifi"
	ruleSetupVPN     = "setup_vpn"
	ruleSetupReach   = "setup_reach"

	// A home port with somebody else's internet on it.
	ruleHomeStarlink = "setup_home_starlink"
	ruleHomeInternet = "setup_home_internet"
)

// setupLine is one internet line as the setup leaves it.
type setupLine struct {
	step domain.SetupStepID
	name string
	was  domain.NetworkInterface
	row  domain.NetworkInterface
	// station is the Wi-Fi it comes in over, nil for a cable.
	station *domain.WifiConfig
	// moved lines drop their routes and ask for an address again.
	moved bool
}

// setupDraft is a request checked against this router: what every part becomes,
// and what is wrong with it. Making one changes nothing.
type setupDraft struct {
	req  domain.SetupRequest
	rows []domain.NetworkInterface

	lines []setupLine
	home  []domain.NetworkInterface
	freed []domain.NetworkInterface
	lan   *domain.LANConfig
	ap    *domain.WifiConfig
	apRow *domain.NetworkInterface
	// apPair is the second card, when the home Wi-Fi runs on both bands.
	apPair *domain.NetworkInterface
	wifi   []domain.WifiConfig
	// addedWifi are the names of the networks next to the home's own
	addedWifi []string
	// found is what the search saw on ports that have no address of their own.
	found map[uint]netip.Prefix

	// vpnKeep leaves the pool alone; vpnID is a stored VPN to turn on; own is a
	// new one to store first.
	vpnKeep bool
	vpnID   uint
	own     *domain.WireGuardConfig
	ownName string
	vpnView *SetupVPNPreview

	// vpnServer is what the VPN server's own job gets, nil to leave it alone.
	vpnServer *domain.VPNServerRequest

	addressStays bool
	panelURLs    []string
	verdicts     []domain.Verdict

	used map[uint]string
	in   domain.ValidationInput
}

// SetupVPNPreview is what a pasted VPN was understood as.
type SetupVPNPreview struct {
	Name   string `json:"name"`
	Server string `json:"server"`
}

type SetupPlanView struct {
	Ops            []string         `json:"ops"`
	Verdicts       []domain.Verdict `json:"verdicts"`
	AddressChanges bool             `json:"address_changes"`
	PanelURLs      []string         `json:"panel_urls"`
	VPN            *SetupVPNPreview `json:"vpn"`
}

func (d *setupDraft) add(level domain.Level, rule, field, format string, args ...any) {
	d.verdicts = append(d.verdicts, domain.Verdict{Rule: rule, Level: level, Field: field,
		Message: fmt.Sprintf(format, args...)})
}

func (d *setupDraft) reject(rule, field, format string, args ...any) {
	d.add(domain.LevelReject, rule, field, format, args...)
}

func (d *setupDraft) warn(rule, field, format string, args ...any) {
	d.add(domain.LevelWarn, rule, field, format, args...)
}

// refused is the first thing that stops an apply, nil when nothing does.
func (d *setupDraft) refused() *domain.Verdict {
	for i, v := range d.verdicts {
		if v.Level == domain.LevelReject || (v.Level == domain.LevelConfirm && !d.req.Confirmed) {
			return &d.verdicts[i]
		}
	}
	return nil
}

func (d *setupDraft) kind() domain.SetupKind { return d.req.Setup }

// homeOnly: with a home network the panel's login opens only from there.
func (d *setupDraft) homeOnly() bool { return d.lan.Enabled }

// draftSetup reads and checks, and writes nothing: the page calls it while
// someone is still typing.
func (u *networkUsecase) draftSetup(ctx context.Context, req domain.SetupRequest) (*setupDraft, error) {
	if u.LANRepo == nil || u.WifiRepo == nil || u.VPNRepo == nil {
		return nil, errors.New("this build has no storage for a router setup")
	}
	in, err := u.validationInput(ctx, domain.ChangeRequest{Caller: req.Caller})
	if err != nil {
		return nil, err
	}
	if u.installed != nil {
		in.HostapdInstalled, in.IWDInstalled = u.installed("hostapd"), u.installed("iwd")
	}
	stored, err := u.LANRepo.Get(ctx)
	if err != nil {
		return nil, err
	}
	d := &setupDraft{req: req, rows: in.Rows, in: in, verdicts: []domain.Verdict{},
		panelURLs: []string{}, used: map[uint]string{}, found: u.foundNets()}
	if d.addedWifi, err = u.addedNames(ctx, 0); err != nil {
		return nil, err
	}
	if d.wifi, err = u.WifiRepo.List(ctx); err != nil {
		return nil, err
	}

	if len(req.RequestID) > 64 {
		d.reject(ruleSetupKind, "request_id", "The request ID is too long.")
	}
	d.takeLines()
	d.takeHome(*stored)
	u.checkHomePorts(ctx, d)
	if err := u.takeSecondRadio(ctx, d); err != nil {
		return nil, err
	}
	if err := u.takeSetupVPN(ctx, d); err != nil {
		return nil, err
	}
	if err := u.takeVPNServer(ctx, d); err != nil {
		return nil, err
	}
	d.checkAddresses()
	d.findFreed()
	u.checkForwards(ctx, d, stored.CIDR)
	d.checkReach()
	d.panelURLs = u.panelURLs(d)
	return d, nil
}

// searchedPorts are the free ports the search for lines works on right now.
func (u *networkUsecase) searchedPorts(rows []domain.NetworkInterface) map[string]bool {
	u.detect.mu.Lock()
	defer u.detect.mu.Unlock()
	out := map[string]bool{}
	if u.detect.session == nil {
		return out
	}
	for _, r := range rows {
		if _, ok := u.detect.session.slots[r.ID]; ok && (r.Role == domain.RoleUnassigned || r.Role == "") {
			out[r.IfName] = true
		}
	}
	return out
}

// foundFor is how long a search counts: cables move.
const foundFor = time.Hour

// foundNets is the network the last search saw on each port.
func (u *networkUsecase) foundNets() map[uint]netip.Prefix {
	u.detect.mu.Lock()
	defer u.detect.mu.Unlock()
	out := map[uint]netip.Prefix{}
	if time.Since(u.detect.lastPoll) > foundFor {
		return out
	}
	for id, c := range u.detect.checks {
		if c.facts.Addr.IsValid() {
			out[id] = c.facts.Addr
		}
	}
	return out
}

// ---------------------------------------------------------------- lines

func (d *setupDraft) takeLines() {
	domestic, starlink := d.req.Domestic, d.req.Starlink
	switch d.req.Setup {
	case domain.SetupTwoLines:
	case domain.SetupStarlinkOnly:
		if domestic != nil {
			d.reject(ruleSetupKind, "domestic", "A home with only Starlink has no home internet line.")
		}
		domestic = nil
	case domain.SetupDomesticOnly:
		if starlink != nil {
			d.reject(ruleSetupKind, "starlink", "A home with only home internet has no Starlink line.")
		}
		starlink = nil
	default:
		d.reject(ruleSetupKind, "setup", "Choose which internet lines this home has.")
		return
	}
	if d.req.Setup != domain.SetupStarlinkOnly {
		d.takeLine(domestic, domain.StepDomestic, "domestic", "Home internet", domain.SlotDomestic)
	}
	if d.req.Setup != domain.SetupDomesticOnly {
		d.takeLine(starlink, domain.StepStarlink, "starlink", "Starlink", domain.SlotSecondary)
	}
}

// port finds a chosen port and checks it can hold the role.
func (d *setupDraft) port(id uint, field, use string, role domain.InterfaceRole) *domain.NetworkInterface {
	var row *domain.NetworkInterface
	for i := range d.rows {
		if d.rows[i].ID == id {
			row = &d.rows[i]
		}
	}
	if id == 0 || row == nil {
		d.reject(ruleSetupPort, field, "Choose a port for %s.", use)
		return nil
	}
	name, source := portName(*row), row.Source
	if row.SourceOverride != "" {
		source = row.SourceOverride
	}
	if other, taken := d.used[id]; taken {
		d.reject(ruleSetupPort, field, "%s is already used for %s.", name, other)
		return nil
	}
	d.used[id] = use
	switch {
	case !row.Present:
		d.reject(ruleSetupPort, field, "%s is not in this router right now.", name)
	case domain.IsOwnBridge(row.IfName) || !domain.SourceAllows(source, role) ||
		(row.Ephemeral && role != domain.RoleWAN) || row.MasterID != nil && !d.known(*row.MasterID):
		d.reject(ruleSetupPort, field, "%s can't be used for %s.", name, use)
	case isRadio(*row) && role == domain.RoleWAN && !(d.in.IWDInstalled && d.in.RadioSupportsSTA[row.Phy()]):
		d.reject(ruleSetupPort, field, "%s can't join a Wi-Fi.", name)
	case isRadio(*row) && role != domain.RoleWAN && !(d.in.HostapdInstalled && d.in.RadioSupportsAP[row.Phy()]):
		d.reject(ruleSetupPort, field, "%s can't make a Wi-Fi of its own.", name)
	default:
		return row
	}
	return nil
}

func (d *setupDraft) known(id uint) bool {
	return slices.ContainsFunc(d.rows, func(r domain.NetworkInterface) bool { return r.ID == id })
}

func portName(r domain.NetworkInterface) string {
	if r.Label != "" {
		return r.Label
	}
	return r.IfName
}

func (d *setupDraft) takeLine(l *domain.SetupLine, step domain.SetupStepID, field, name string, slot domain.UplinkSlot) {
	if l == nil {
		d.reject(ruleSetupPort, field+".interface_id", "Choose a port for %s.", name)
		return
	}
	label := strings.TrimSpace(l.Label)
	if label != "" {
		name = label
	}
	if len(label) > 64 {
		d.reject(ruleSetupPort, field+".label", "This name is too long.")
	}
	row := d.port(l.InterfaceID, field+".interface_id", name, domain.RoleWAN)
	if row == nil {
		return
	}
	line := setupLine{step: step, name: name, was: *row, row: *row}

	cfg := lineConfig(*row, l.WAN, slot)
	if cfg.Method != domain.MethodRawIP {
		for _, v := range domain.ValidateWAN(cfg, slot, row.Source) {
			v.Field = field + ".wan." + wanField(v.Rule)
			if v.Rule == "WAN_gateway_on_link" {
				v.Field, v.Message = field+".wan.static_gateway", "The gateway has to be in the same network as the address."
			}
			d.verdicts = append(d.verdicts, v)
		}
	}
	if slot.IsSecondary() && l.WAN != nil && len(l.WAN.DNSServers) > 0 {
		d.warn(ruleSetupAddress, field+".wan.dns_servers", "%s always looks names up through the VPN, so these DNS servers aren't used.", name)
	}
	line.row.Role, line.row.Slot = domain.RoleWAN, slot
	if row.Role != domain.RoleWAN || row.Slot != slot || !reflect.DeepEqual(row.WANConfig(), cfg) {
		line.moved = true
		line.row.SetWAN(cfg)
	}
	if label != "" {
		line.row.Label = label
	}
	line.row.ForceState = ""
	if !d.takeJoin(l, field, &line) {
		return
	}
	d.lines = append(d.lines, line)
}

// lineConfig is the address part of a line. Left out, a line keeps what it has
// and any other port starts with an automatic address.
func lineConfig(row domain.NetworkInterface, asked *domain.WANConfig, slot domain.UplinkSlot) domain.WANConfig {
	cfg := domain.WANConfig{Method: domain.MethodDHCP4}
	if row.Role == domain.RoleWAN {
		cfg = row.WANConfig()
	}
	if asked != nil {
		cfg = *asked
	}
	if cfg.Method == "" {
		cfg.Method = domain.MethodDHCP4
	}
	if strings.HasPrefix(row.Source, "wwan_") {
		cfg.Method = domain.MethodRawIP // nothing else works on a modem
		cfg.MTU, cfg.MAC = row.LinkMTU, row.LinkMAC
	}
	switch {
	case slot.IsSecondary():
		cfg.DNSMode, cfg.DNSServers = "vpn", nil
	case len(cfg.DNSServers) > 0:
		cfg.DNSMode = "custom"
	case cfg.DNSMode != "custom":
		cfg.DNSMode = "default"
	}
	cfg.DNSServers = append([]string{}, cfg.DNSServers...)
	if cfg.Method != domain.MethodStatic {
		cfg.StaticAddress, cfg.StaticGateway, cfg.GatewayOnLink = "", "", false
	}
	return cfg
}

func wanField(rule string) string {
	switch strings.TrimPrefix(rule, "WAN_") {
	case "address":
		return "static_address"
	case "gateway":
		return "static_gateway"
	case "dns":
		return "dns_servers"
	case "mtu", "mac":
		return strings.TrimPrefix(rule, "WAN_")
	}
	return "method"
}

// takeJoin is the Wi-Fi a line comes in over.
func (d *setupDraft) takeJoin(l *domain.SetupLine, field string, line *setupLine) bool {
	if !isRadio(line.row) {
		if l.Join != nil {
			d.reject(ruleSetupPort, field+".join.ssid", "%s is a cable port, so it can't join a Wi-Fi.", portName(line.was))
			return false
		}
		return true
	}
	stored := d.wifiOf(line.row.ID)
	cfg := domain.WifiConfig{InterfaceID: line.row.ID, Band: "2g"}
	if stored != nil {
		cfg = *stored
	}
	known := stored != nil && stored.Mode == "station" && stored.SSID != ""
	switch {
	case l.Join == nil && known:
	case l.Join == nil || strings.TrimSpace(l.Join.SSID) == "":
		d.reject(ruleSetupWifi, field+".join.ssid", "Choose the Wi-Fi that %s comes in over.", line.name)
		return false
	default:
		// Without a password it is either the network we know or an open one.
		if l.Join.PSK != "" || !known || stored.SSID != l.Join.SSID {
			cfg.PSK = l.Join.PSK
		}
		cfg.SSID = l.Join.SSID
	}
	cfg.Mode, cfg.Enabled = "station", true
	ok := true
	for _, v := range domain.ValidateWifiConfig(cfg) {
		ok = false
		if v.Rule == "V39" {
			d.reject(ruleSetupWifi, field+".join.psk", "A Wi-Fi password has 8 to 63 characters.")
		} else {
			d.reject(ruleSetupWifi, field+".join.ssid", "This Wi-Fi name can't be used.")
		}
	}
	line.station = &cfg
	return ok
}

func (d *setupDraft) wifiOf(id uint) *domain.WifiConfig {
	for i := range d.wifi {
		if d.wifi[i].InterfaceID == id {
			return &d.wifi[i]
		}
	}
	return nil
}

// ---------------------------------------------------------------- home

func (d *setupDraft) takeHome(stored domain.LANConfig) {
	wifiID := uint(0)
	if d.req.Wifi != nil {
		wifiID = d.req.Wifi.InterfaceID
	}
	var ports []domain.NetworkInterface
	for _, id := range d.req.Home.InterfaceIDs {
		if id == wifiID && wifiID != 0 {
			continue // the card comes with the Wi-Fi below
		}
		row := d.port(id, "home.interface_ids", "the home network", domain.RoleLANMember)
		if row == nil {
			continue
		}
		if isRadio(*row) {
			d.reject(ruleSetupPort, "home.interface_ids", "%s is a Wi-Fi card. Give the home Wi-Fi a name to use it.", portName(*row))
			continue
		}
		ports = append(ports, *row)
	}
	d.takeWifi()
	if d.apRow != nil {
		ports = append(ports, *d.apRow)
	}
	// The port that leads the home network stays the leader when it can.
	lead := max(0, slices.IndexFunc(ports, func(r domain.NetworkInterface) bool { return r.Role == domain.RoleLAN }))
	for i := range ports {
		ports[i].Role, ports[i].Slot = domain.RoleLANMember, domain.SlotNone
		if i == lead {
			ports[i].Role = domain.RoleLAN
		}
	}
	d.home = ports

	lan := stored
	lan.Enabled = len(d.req.Home.InterfaceIDs) > 0 || d.req.Wifi != nil
	if lan.BridgeName == "" {
		lan.BridgeName = system.LANBridgeName
	}
	if lan.LeaseHours == 0 {
		lan.LeaseHours = 12
	}
	d.lan = &lan
	if lan.Enabled {
		d.takeHomeAddress(&lan)
		return
	}
	d.add(domain.LevelConfirm, ruleSetupHome, "home.interface_ids",
		"This router gets no home network, so the panel only opens over an internet line. Type CONFIRM to continue.")
}

// checkHomePorts looks at what is plugged into the home ports. A dish there
// gives devices its own addresses, IPv6 too, and they pass this router by.
func (u *networkUsecase) checkHomePorts(ctx context.Context, d *setupDraft) {
	for _, row := range d.home {
		if isRadio(row) {
			continue
		}
		now, err := u.lines().Link(ctx, row.IfName)
		if err != nil || !now.Carrier {
			continue
		}
		switch u.pluggedInto(d.before(row.ID), now) {
		case guessStarlink:
			d.reject(ruleHomeStarlink, "home.interface_ids", "Starlink is plugged into %s. Devices at home would use it directly, without the VPN. Unplug it first, or choose another port.", row.IfName)
		case guessDomestic:
			d.warn(ruleHomeInternet, "home.interface_ids", "%s is plugged into another router with internet. Devices at home may use that one and pass this router by. Unplug it first.", row.IfName)
		}
	}
}

// pluggedInto is the line on a port: what the last search found there if the
// cable hasn't moved since, or else the line it works as today.
func (u *networkUsecase) pluggedInto(row domain.NetworkInterface, now system.LinkState) string {
	u.detect.mu.Lock()
	c, looked := u.detect.checks[row.ID]
	looked = looked && c.checked && time.Since(u.detect.lastPoll) <= foundFor
	u.detect.mu.Unlock()
	if looked {
		if c.changes != now.Changes {
			return ""
		}
		guess, _ := guessLine(c.facts)
		return guess
	}
	u.healthMu.Lock()
	defer u.healthMu.Unlock()
	switch {
	case row.Role != domain.RoleWAN || !u.lastEffective[row.IfName]:
		return ""
	case row.Slot.IsDomestic():
		return guessDomestic
	}
	return guessStarlink
}

// before is a port as it is today: the plan already gave it another job.
func (d *setupDraft) before(id uint) domain.NetworkInterface {
	i := slices.IndexFunc(d.rows, func(r domain.NetworkInterface) bool { return r.ID == id })
	if i < 0 {
		return domain.NetworkInterface{ID: id}
	}
	return d.rows[i]
}

var defaultHomeCIDR = "10.77.0.1/24"

func (d *setupDraft) takeHomeAddress(lan *domain.LANConfig) {
	lan.CIDR = "" // nothing else is checked against a bad address
	text := strings.TrimSpace(d.req.Home.CIDR)
	if text != "" && !strings.Contains(text, "/") {
		text += "/24"
	}
	p, err := netip.ParsePrefix(text)
	switch {
	case err != nil || !p.Addr().Is4():
		d.reject(ruleSetupHome, "home.cidr", "Enter this router's home address, such as 10.77.0.1.")
		return
	case p.Bits() < 8 || p.Bits() > 29:
		d.reject(ruleSetupHome, "home.cidr", "This network size can't be used. Use /24.")
		return
	case p.Addr() == p.Masked().Addr() || p.Addr() == lastOf(p):
		d.reject(ruleSetupHome, "home.cidr", "This is not an address a device can have. Use one such as %s.", p.Masked().Addr().Next())
		return
	case !p.Addr().IsPrivate():
		d.reject(ruleSetupHome, "home.cidr", "Use a private address, such as 10.77.0.1.")
		return
	}
	lan.CIDR = p.String()
	lan.DHCPRangeLow, lan.DHCPRangeHigh = "", ""
	if vs := domain.ValidateLANConfig(*lan, nil, d.in.MgmtCIDR); domain.Rejected(vs) {
		d.reject(ruleSetupHome, "home.cidr", "%s can't be used here, this router needs it for something else.", netName(p))
		lan.CIDR = ""
		return
	}

	low, high := dhcpRangeFor(p)
	if s := strings.TrimSpace(d.req.Home.DHCPLow); s != "" {
		low = d.homeAddr(p, s, "home.dhcp_low")
	}
	if s := strings.TrimSpace(d.req.Home.DHCPHigh); s != "" {
		high = d.homeAddr(p, s, "home.dhcp_high")
	}
	if !low.IsValid() || !high.IsValid() {
		return
	}
	switch {
	case high.Less(low):
		d.reject(ruleSetupHome, "home.dhcp_high", "The last address has to come after the first one.")
	case !p.Addr().Less(low) && !high.Less(p.Addr()):
		d.reject(ruleSetupHome, "home.dhcp_low", "This range includes the router's own address %s.", p.Addr())
	}
	lan.DHCPRangeLow, lan.DHCPRangeHigh = low.String(), high.String()
}

func (d *setupDraft) homeAddr(p netip.Prefix, s, field string) netip.Addr {
	a, err := netip.ParseAddr(s)
	if err != nil || !p.Contains(a) || a == p.Masked().Addr() || a == lastOf(p) {
		d.reject(ruleSetupHome, field, "Use an address between %s and %s.", p.Masked().Addr().Next(), lastOf(p).Prev())
		return netip.Addr{}
	}
	return a
}

// dhcpRangeFor is .100 to .200 where the network has room for it, and never
// includes the router.
func dhcpRangeFor(p netip.Prefix) (low, high netip.Addr) {
	base, last := addrNum(p.Masked().Addr()), addrNum(lastOf(p))
	lo, hi, self := base+100, base+200, addrNum(p.Addr())
	if hi >= last {
		lo, hi = base+1, last-1
	}
	if self >= lo && self <= hi {
		if self-lo > hi-self {
			hi = self - 1
		} else {
			lo = self + 1
		}
	}
	return numAddr(lo), numAddr(hi)
}

func addrNum(a netip.Addr) uint32 { b := a.As4(); return binary.BigEndian.Uint32(b[:]) }

func numAddr(n uint32) netip.Addr {
	var b [4]byte
	binary.BigEndian.PutUint32(b[:], n)
	return netip.AddrFrom4(b)
}

func lastOf(p netip.Prefix) netip.Addr {
	return numAddr(addrNum(p.Masked().Addr()) | uint32(uint64(1)<<(32-p.Bits())-1))
}

// netName is a network the way people say it: 192.168.1.x.
func netName(p netip.Prefix) string {
	if p.Bits() != 24 {
		return p.Masked().String()
	}
	s := p.Masked().Addr().String()
	return s[:strings.LastIndex(s, ".")] + ".x"
}

var countryCode = regexp.MustCompile("^[A-Z]{2}$")

func (d *setupDraft) takeWifi() {
	w := d.req.Wifi
	if w == nil {
		return
	}
	for _, l := range d.lines {
		row := l.row
		same := row.ID == w.InterfaceID
		for _, r := range d.rows {
			same = same || (r.ID == w.InterfaceID && r.Phy() != "" && r.Phy() == row.Phy())
		}
		if same && isRadio(row) {
			d.reject(ruleSetupWifi, "wifi.interface_id", "This card joins the Wi-Fi of %s, so it can't make the home Wi-Fi too.", l.name)
			return
		}
	}
	row := d.port(w.InterfaceID, "wifi.interface_id", "the home Wi-Fi", domain.RoleLANMember)
	if row == nil {
		return
	}
	if !isRadio(*row) {
		d.reject(ruleSetupWifi, "wifi.interface_id", "%s is not a Wi-Fi card.", portName(*row))
		return
	}

	cfg := domain.WifiConfig{InterfaceID: row.ID, BothBands: w.BothBands}
	psk := ""
	for i := range d.wifi {
		if s := d.wifi[i]; s.Mode == "ap" && s.PSK != "" && (s.InterfaceID == row.ID || (psk == "" && s.Enabled)) {
			psk = s.PSK
		}
	}
	if s := d.wifiOf(row.ID); s != nil {
		cfg = *s
		if s.Mode != "ap" {
			cfg.Hidden = false
		}
		cfg.BothBands = w.BothBands
	}
	cfg.Band = "" // the wizard doesn't ask, so the apply takes what the card can do
	if w.PSK != "" {
		psk = w.PSK
	}
	cfg.Mode, cfg.SSID, cfg.PSK, cfg.Enabled = "ap", strings.TrimSpace(w.SSID), psk, true
	if w.BothBands {
		cfg.SSID5G = strings.TrimSpace(w.SSID5G)
	}

	check := cfg
	check.CountryCode, check.Band = system.APCountry, "2g" // the band is picked later
	if slices.Contains(d.addedWifi, cfg.SSID) || slices.Contains(d.addedWifi, cfg.SSID5G) {
		d.reject(ruleSetupWifi, "wifi.ssid", "This router already has a Wi-Fi with this name. Choose another one.")
	}
	if cfg.SSID5G != "" {
		for _, v := range ssid5GVerdicts(check, apNames(d.wifi)...) {
			switch v.Rule {
			case "V38":
				d.reject(ruleSetupWifi, "wifi.ssid", "This name is too long.")
			case "WIFI_name":
				v.Field = "wifi.ssid"
				d.verdicts = append(d.verdicts, v)
			}
		}
	}
	for _, v := range domain.ValidateWifiConfig(check, apNames(d.wifi)...) {
		switch {
		case v.Rule == "V38" && cfg.SSID == "":
			d.reject(ruleSetupWifi, "wifi.ssid", "Give the home Wi-Fi a name.")
		case v.Rule == "V38":
			d.reject(ruleSetupWifi, "wifi.ssid", "This name is too long.")
		case v.Rule == "WIFI_name":
			v.Field = "wifi.ssid"
			d.verdicts = append(d.verdicts, v)
		case v.Rule == "V39" && psk == "":
			d.reject(ruleSetupWifi, "wifi.psk", "Choose a password with 8 to 63 characters.")
		case v.Rule == "V39":
			d.reject(ruleSetupWifi, "wifi.psk", "A Wi-Fi password has 8 to 63 characters.")
		default:
			d.reject(ruleSetupWifi, "wifi.interface_id", "%s can't make this Wi-Fi.", portName(*row))
		}
	}
	d.ap, d.apRow = &cfg, row
}

// takeSecondRadio finds the card for the other band. The apply looks again: the
// country can still take a band away.
func (u *networkUsecase) takeSecondRadio(ctx context.Context, d *setupDraft) error {
	if d.ap == nil || !d.ap.BothBands {
		return nil
	}
	var caps []system.RadioCaps
	if u.RadioProber != nil {
		var err error
		if caps, err = u.RadioProber.Radios(ctx); err != nil {
			return fmt.Errorf("read the Wi-Fi cards: %w", err)
		}
	}
	var own system.RadioCaps
	for _, c := range caps {
		if c.Phy == d.apRow.PhyName {
			own = c
		}
	}
	countrySet := cardsSettled(d.in.CountryCode)
	var had domain.WifiConfig
	if s := d.wifiOf(d.apRow.ID); s != nil {
		had = *s
	}
	band := bandFor(own, had, countrySet) // as the apply will, or it could take another card
	pair, ok := bandPartner(d.rowsAfter(), caps, *d.apRow, own, system.Band(band), countrySet)
	if !ok {
		d.reject(ruleSetupWifi, "wifi.both_bands", bothBandsNeed)
		return nil
	}
	d.apPair = &pair.Row
	d.used[pair.Row.ID] = "the home Wi-Fi"
	return nil
}

// rowsAfter is the ports with the jobs this setup gives them.
func (d *setupDraft) rowsAfter() []domain.NetworkInterface {
	jobs := map[uint]domain.NetworkInterface{}
	for _, l := range d.lines {
		jobs[l.row.ID] = l.row
	}
	for _, r := range d.home {
		jobs[r.ID] = r
	}
	rows := slices.Clone(d.rows)
	for i, r := range rows {
		if job, ok := jobs[r.ID]; ok {
			rows[i] = job
		} else if _, used := d.used[r.ID]; used || r.Role != domain.RoleMgmt {
			rows[i].Role, rows[i].Slot = domain.RoleUnassigned, domain.SlotNone
		}
	}
	return rows
}

// ---------------------------------------------------------------- the VPN

func (u *networkUsecase) takeSetupVPN(ctx context.Context, d *setupDraft) error {
	rows, err := u.VPNRepo.List(ctx)
	if err != nil {
		return err
	}
	source := d.req.VPN.Source
	if source != domain.VPNSourceNasNet && source != domain.VPNSourceOwn {
		d.reject(ruleSetupVPN, "vpn.source", "Choose which VPN this home uses.")
		return nil
	}
	name := strings.TrimSpace(d.req.VPN.Name)
	if len(name) > 64 {
		d.reject(ruleSetupVPN, "vpn.name", "This name is too long.")
	}

	if source == domain.VPNSourceOwn && strings.TrimSpace(d.req.VPN.Text) != "" {
		cfg, err := domain.ParseWireGuardConfig(d.req.VPN.Text)
		if err == nil {
			err = domain.ValidateWireGuardConfig(&cfg)
		}
		if err != nil {
			d.reject(ruleSetupVPN, "vpn.text", "%s", vpnTextProblem(err))
			return nil
		}
		if !domain.CoversDefaultRoute(cfg.Peer.AllowedIPs) {
			d.reject(ruleSetupVPN, "vpn.text", "This VPN only carries some addresses. It has to carry everything (0.0.0.0/0).")
			return nil
		}
		d.ownName = name
		if d.ownName == "" {
			d.ownName = strings.TrimSpace(cfg.SuggestedName)
		}
		if d.ownName == "" {
			d.ownName = "My VPN"
		}
		cfg.SuggestedName = ""
		d.own, d.vpnView = &cfg, &SetupVPNPreview{Name: d.ownName, Server: hostOfEndpoint(cfg.Peer.Endpoint)}
	}

	// Without new text, or with text we already have, a stored VPN does it.
	var stored *domain.VPNProfile
	for i := range rows {
		p := &rows[i]
		if sourceOf(p) != source {
			continue
		}
		cfg, err := decodeWGConfig(p)
		if err != nil {
			continue
		}
		if d.own != nil && (cfg.PrivateKey != d.own.PrivateKey || cfg.Peer.PublicKey != d.own.Peer.PublicKey ||
			cfg.Peer.Endpoint != d.own.Peer.Endpoint || cfg.Address != d.own.Address) {
			continue
		}
		if stored == nil || (p.Enabled && !stored.Enabled) || (p.Enabled == stored.Enabled && p.ID > stored.ID) {
			stored = p
		}
	}
	if stored != nil {
		d.own, d.vpnID, d.vpnKeep = nil, stored.ID, stored.Enabled
		if cfg, err := decodeWGConfig(stored); err == nil {
			d.vpnView = &SetupVPNPreview{Name: stored.Name, Server: hostOfEndpoint(cfg.Peer.Endpoint)}
			if p, err := netip.ParsePrefix(cfg.Address); err == nil && source == domain.VPNSourceOwn {
				d.checkHomeAgainst(p, "your VPN")
			}
		}
		return nil
	}
	if d.own != nil {
		if p, err := netip.ParsePrefix(d.own.Address); err == nil {
			d.checkHomeAgainst(p, "your VPN")
		}
		return nil
	}
	if source == domain.VPNSourceOwn {
		d.reject(ruleSetupVPN, "vpn.text", "Paste your VPN link or file.")
		return nil
	}
	if u.NasNetRepo == nil {
		d.warn(ruleSetupVPN, "vpn.source", "%s", nasnetReason(nasnetapi.ErrNoSecret))
	} else if _, err := u.nasnetDeviceID(); err != nil {
		d.warn(ruleSetupVPN, "vpn.source", "%s", nasnetReason(err))
	}
	return nil
}

// vpnTextProblem never repeats the text: it holds a private key.
func vpnTextProblem(err error) string {
	switch {
	case errors.Is(err, domain.ErrReservedParam):
		return "This VPN needs a special app, so this router can't run it."
	case errors.Is(err, domain.ErrScriptKey):
		return "This file runs commands of its own. Remove the PostUp and PreUp lines."
	case errors.Is(err, domain.ErrMultiplePeers):
		return "This file has more than one server. Use one with a single server."
	case errors.Is(err, domain.ErrNoIPv4Address):
		return "This VPN has no IPv4 address."
	case errors.Is(err, domain.ErrBadKey):
		return "A key in this VPN is missing or broken. Copy it again."
	case errors.Is(err, domain.ErrBadEndpoint):
		return "The server address in this VPN is broken. Copy it again."
	case errors.Is(err, domain.ErrNotWireGuard):
		return "This is not a WireGuard link or file."
	}
	return "This VPN can't be used. Check the text and paste it again."
}

// ---------------------------------------------------------------- the whole

func (d *setupDraft) homePrefix() (netip.Prefix, bool) {
	if d.lan == nil || !d.lan.Enabled {
		return netip.Prefix{}, false
	}
	p, err := netip.ParsePrefix(d.lan.CIDR)
	return p, err == nil
}

func (d *setupDraft) checkHomeAgainst(p netip.Prefix, who string) {
	if home, ok := d.homePrefix(); ok && home.Overlaps(p) {
		d.reject(ruleSetupHome, "home.cidr", "%s can't be used here, %s already has it.", netName(home), who)
	}
}

// netsOf is the networks on a line: what was typed, what it has right now, or
// what the search got there.
func (d *setupDraft) netsOf(l setupLine) []netip.Prefix {
	addrs := d.in.LiveAddresses[l.row.IfName]
	if l.row.Method == domain.MethodStatic {
		addrs = []string{l.row.StaticAddress}
	} else if p, ok := d.found[l.row.ID]; ok && len(addrs) == 0 {
		addrs = []string{p.String()}
	}
	var out []netip.Prefix
	for _, a := range addrs {
		if p, err := netip.ParsePrefix(a); err == nil && p.Addr().Is4() {
			out = append(out, p)
		}
	}
	return out
}

// hasNow is whether the line is on this network already.
func (d *setupDraft) hasNow(l setupLine, p netip.Prefix) bool {
	return slices.ContainsFunc(d.in.LiveAddresses[l.row.IfName], func(a string) bool {
		live, err := netip.ParsePrefix(a)
		return err == nil && live.Masked() == p.Masked()
	})
}

func (d *setupDraft) checkAddresses() {
	for i, l := range d.lines {
		for _, p := range d.netsOf(l) {
			// A home port that becomes a line still has its old address now.
			if l.was.Role == domain.RoleLAN || l.was.Role == domain.RoleLANMember {
				if l.row.Method != domain.MethodStatic {
					continue
				}
			}
			d.checkHomeAgainst(p, l.name)
			for j, other := range d.lines {
				if i == j || l.row.Method != domain.MethodStatic {
					continue
				}
				for _, q := range d.netsOf(other) {
					field := string(l.step) + ".wan.static_address"
					if p.Addr() == q.Addr() {
						d.reject(ruleSetupAddress, field, "%s is already the address of %s.", p.Addr(), other.name)
						break
					}
					// Two boxes often use the same network, and each line has its own
					// routes. It can still be a typo, unless the line has it already.
					if p.Overlaps(q) && !d.hasNow(l, p) {
						d.warn(ruleSetupAddress, field, "%s is on %s too. That's fine if your provider gave you this address.", other.name, netName(p))
						break
					}
				}
			}
		}
	}
}

// findFreed lists the ports that lose their job. The recovery port keeps its own.
func (d *setupDraft) findFreed() {
	for _, r := range d.rows {
		if _, used := d.used[r.ID]; used {
			continue
		}
		job := ""
		switch r.Role {
		case domain.RoleWAN:
			job = "an internet line"
		case domain.RoleLAN, domain.RoleLANMember:
			job = "part of the home network"
		default:
			continue
		}
		d.freed = append(d.freed, r)
		if r.Present {
			d.warn(ruleSetupPort, "", "%s stops being %s.", portName(r), job)
		}
	}
}

// checkForwards names what a new home address breaks.
func (u *networkUsecase) checkForwards(ctx context.Context, d *setupDraft, oldCIDR string) {
	home, ok := d.homePrefix()
	old, err := netip.ParsePrefix(oldCIDR)
	if !ok || err != nil || u.PFRepo == nil || home.Masked() == old.Masked() {
		return
	}
	rows, err := u.PFRepo.List(ctx)
	if err != nil {
		return
	}
	for _, pf := range rows {
		if a, err := netip.ParseAddr(pf.ToAddr); err == nil && pf.Enabled && old.Contains(a) && !home.Contains(a) {
			d.warn(ruleSetupHome, "home.cidr", "Your port forwards still point at %s addresses. Change them after this.", netName(old))
			return
		}
	}
}

// comesFrom is the way the browser gets in, as this setup leaves it.
func (d *setupDraft) comesFrom() (home, outside bool) {
	peer := d.in.PeerIfName
	if peer == "" {
		return false, false
	}
	is := func(r domain.NetworkInterface) bool { return r.IfName == peer }
	line := slices.ContainsFunc(d.lines, func(l setupLine) bool { return is(l.row) })
	return slices.ContainsFunc(d.home, is), line || system.IsWGLink(peer)
}

// checkReach works out whether the address in the browser survives.
func (d *setupDraft) checkReach() {
	fromHome, outside := d.comesFrom()
	local, err := netip.ParseAddr(d.req.Caller.Local)
	if err != nil {
		return
	}
	local = local.Unmap()
	if local.IsLoopback() {
		d.addressStays = true // a proxy on this router stands in front
		return
	}
	home, hasHome := d.homePrefix()
	if hasHome && home.Addr() == local && !outside {
		d.addressStays = true
	}
	owner := ""
	for name, addrs := range d.in.LiveAddresses {
		for _, a := range addrs {
			if p, err := netip.ParsePrefix(a); err == nil && p.Addr() == local {
				owner = name
			}
		}
	}
	for _, r := range d.rows {
		if _, used := d.used[r.ID]; !used && r.IfName == owner && r.Role == domain.RoleMgmt {
			d.addressStays = true
		}
	}
	for _, l := range d.lines {
		// A line's address still works from home, and from outside only without one.
		if l.row.IfName != owner || (d.homeOnly() && !fromHome) {
			continue
		}
		if l.row.Method != domain.MethodStatic {
			d.addressStays = d.addressStays || l.was.Role != domain.RoleWAN || l.was.Method != domain.MethodStatic
		} else if p, err := netip.ParsePrefix(l.row.StaticAddress); err == nil && p.Addr() == local {
			d.addressStays = true
		}
	}

	peer := d.in.PeerIfName
	if d.addressStays || peer == "" || !hasHome {
		return
	}
	for _, r := range d.rows {
		if _, used := d.used[r.ID]; r.IfName == peer && !used {
			d.warn(ruleSetupReach, "home.interface_ids",
				"Your browser comes in over %s, which gets no job here. Plug it into a home port to open the panel again.", portName(r))
		}
	}
}

// panelURLs is where the panel answers afterwards, the home address first.
func (u *networkUsecase) panelURLs(d *setupDraft) []string {
	out := []string{}
	if u.PanelURL == nil {
		return out
	}
	add := func(s string) {
		if s != "" && !slices.Contains(out, s) {
			out = append(out, s)
		}
	}
	if home, ok := d.homePrefix(); ok {
		add(u.PanelURL(home.Addr().String()))
	}
	if d.addressStays && d.req.Caller.Host != "" {
		if at, err := url.Parse(u.PanelURL("router")); err == nil {
			at.Host = d.req.Caller.Host
			add(at.String())
		}
	}
	for _, l := range d.lines {
		if p, err := netip.ParsePrefix(l.row.StaticAddress); err == nil && len(out) == 0 && l.row.Method == domain.MethodStatic {
			add(u.PanelURL(p.Addr().String()))
		}
	}
	return out
}
