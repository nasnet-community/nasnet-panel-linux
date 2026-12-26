package usecase

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"

	"github.com/nasnet-community/nasnet-panel-linux/internal/network/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/network/system"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/logger"
)

// RadioView is one radio as the UI sees it: what it can do, what it is doing,
// and what the regulatory domain permits.
type RadioView struct {
	Phy    string `json:"phy"`
	IfName string `json:"if_name"`
	Key    string `json:"key"`
	// InterfaceID is what EnableAP takes, so the UI needs no second lookup
	InterfaceID uint   `json:"interface_id"`
	Role        string `json:"role"`
	Mode        string `json:"mode"` // "ap" | "station" | ""

	SupportsAP  bool `json:"supports_ap"`
	SupportsSTA bool `json:"supports_sta"`

	Bands map[system.Band][]system.Channel `json:"bands"`
	// APBands are the bands it can make a network on.
	APBands []system.Band `json:"ap_bands"`
	// MaxNetworks is how many names it can send at once.
	MaxNetworks int `json:"max_networks"`

	AXSupported  bool `json:"ax_supported"`
	SAESupported bool `json:"sae_supported"`

	// SiblingRole is a role held by another interface on the same radio. When
	// set the other mode is unavailable, and the UI has to say why rather than
	// silently disabling a control.
	SiblingRole string `json:"sibling_role"`

	// CanBothBands means a second radio can carry this one's name on the other band.
	CanBothBands bool `json:"can_both_bands"`

	// Config is the stored intent, PSK elided by the model's json:"-"
	Config *domain.WifiConfig `json:"config,omitempty"`
	// Live is what the card really does, see wifi_state.go
	Live WifiLive `json:"live"`
}

// Radios reports every radio with its probed capability and current role
func (u *networkUsecase) Radios(ctx context.Context) ([]RadioView, error) {
	if u.RadioProber == nil {
		return []RadioView{}, nil
	}
	caps, err := u.RadioProber.Radios(ctx)
	if err != nil {
		return nil, fmt.Errorf("probe radios: %w", err)
	}
	rows, err := u.IfRepo.List(ctx)
	if err != nil {
		return nil, err
	}
	country, _ := u.air().Country(ctx)
	countrySet := cardsSettled(country)
	ax := system.HostapdSupportsAX(ctx, "")
	sae := system.HostapdSupportsSAE(ctx, "")

	byPhy := map[string][]domain.NetworkInterface{}
	for _, r := range rows {
		if r.PhyName != "" {
			byPhy[r.PhyName] = append(byPhy[r.PhyName], r)
		}
	}

	out := make([]RadioView, 0, len(caps))
	for _, c := range caps {
		v := RadioView{
			Phy: c.Phy, SupportsAP: c.SupportsAP, SupportsSTA: c.SupportsSTA,
			Bands: c.Bands, APBands: []system.Band{}, MaxNetworks: c.Networks(),
			AXSupported: ax, SAESupported: sae,
		}
		for _, b := range []system.Band{system.Band2G, system.Band5G} {
			if hasBand(c, b, countrySet) {
				v.APBands = append(v.APBands, b)
			}
		}
		for _, r := range byPhy[c.Phy] {
			if v.IfName == "" {
				v.IfName, v.Key, v.Role, v.InterfaceID = r.IfName, r.Key, string(r.Role), r.ID
				switch r.Role {
				case domain.RoleLAN, domain.RoleLANMember:
					v.Mode = "ap"
				case domain.RoleWAN:
					v.Mode = "station"
				}
				if u.WifiRepo != nil {
					if cfg, cerr := u.WifiRepo.GetByInterface(ctx, r.ID); cerr == nil {
						v.Config = cfg
					}
				}
				continue
			}
			if r.Role != domain.RoleUnassigned {
				v.SiblingRole = string(r.Role)
			}
		}
		if own, ok := radioRow(rows, c.Phy); ok {
			_, v.CanBothBands = bandPartner(rows, caps, own, c, "", countrySet)
		}
		out = append(out, v)
	}
	return u.addLive(ctx, out, rows), nil
}

// wantsLANMemberUnit reports whether renderAll should write a Bridge= unit for a
// LAN member. Radios are enslaved by hostapd, so a unit would fight it.
func wantsLANMemberUnit(in domain.NetworkInterface) bool {
	return !isRadio(in)
}

func isRadio(in domain.NetworkInterface) bool {
	return strings.HasPrefix(in.Source, "wifi_")
}

// wantsAP reports whether this row should be beaconing. An AP with no bridge
// has no DHCP, no DNS and no route out, so the LAN gates it.
func wantsAP(in domain.NetworkInterface, cfg *domain.WifiConfig, lan *domain.LANConfig) bool {
	if !isRadio(in) || !in.Present || cfg == nil || !cfg.Enabled || cfg.Mode != "ap" {
		return false
	}
	if in.Role != domain.RoleLAN && in.Role != domain.RoleLANMember {
		return false
	}
	return lan != nil && lan.Enabled
}

func wantsStation(in domain.NetworkInterface, cfg *domain.WifiConfig) bool {
	return isRadio(in) && in.Present && cfg != nil && cfg.Enabled &&
		cfg.Mode == "station" && in.Role == domain.RoleWAN
}

func hostapdConfigFor(in domain.NetworkInterface, cfg domain.WifiConfig, bridge string) system.HostapdConfig {
	return system.HostapdConfig{
		IfName: in.IfName, BridgeName: bridge,
		SSID: cfg.SSID, PSK: cfg.PSK, CountryCode: system.APCountry, OldCountry: cfg.CountryCode,
		Band: system.Band(cfg.Band), Channel: cfg.Channel, Hidden: cfg.Hidden,
		// Asked for; HostapdSupportsAX settles it against the binary
		EnableAX: true,
	}
}

// applyWifi makes the daemons match the stored intent. Runs inside Reconcile
// after applyLAN: hostapd needs the bridge up before it can enslave into it.
func (u *networkUsecase) applyWifi(ctx context.Context, lan *domain.LANConfig,
	rows []domain.NetworkInterface) error {

	if u.WifiRepo == nil || u.RadioProber == nil {
		return nil
	}
	byIface, err := u.wifiByCard(ctx)
	if err != nil {
		return err
	}

	added, err := u.addedNetworks(ctx)
	if err != nil {
		return err
	}
	var aps []system.APUnit
	for _, card := range homeCards(rows, byIface, lan) {
		caps, err := u.RadioProber.RadioFor(ctx, card.row.PhyName)
		if err != nil {
			return fmt.Errorf("radio %s: %w", card.row.PhyName, err)
		}
		conf := hostapdConfigFor(card.row, *card.cfg, lan.BridgeName)
		conf.Extra = extraNetworks(card, added, *caps)
		aps = append(aps, system.APUnit{Config: conf, Caps: *caps})
	}

	stations := u.stationCards(rows, byIface, 0)
	// A card that becomes a line has to be free before iwd takes it
	if slices.ContainsFunc(u.hostapd.Cards(), func(c string) bool { return slices.Contains(stations, c) }) {
		if err := u.hostapd.Stop(ctx); err != nil {
			return err
		}
	}
	// iwd first: it lets go of a card that hostapd takes over. What it can't do
	// is no reason to leave the home without its Wi-Fi.
	lineErr := u.settleIWD(ctx, stations)
	if len(aps) == 0 {
		return errors.Join(lineErr, u.hostapd.Stop(ctx))
	}
	if u.hostapd.Lost() {
		if err := u.hostapd.Stop(ctx); err != nil {
			return errors.Join(lineErr, err)
		}
	}
	if err := u.hostapd.EnsureAll(ctx, aps); err != nil {
		return errors.Join(lineErr, fmt.Errorf("access point on %s: %w", aps[0].Config.IfName, err))
	}
	return lineErr
}

// stationCards are the cards that join a network: the lines, the card a search
// tries a network on, and one more if the caller needs it.
func (u *networkUsecase) stationCards(rows []domain.NetworkInterface, byIface map[uint]*domain.WifiConfig, extra uint) []string {
	tried := u.triedCard()
	var out []string
	for _, r := range rows {
		if wantsStation(r, byIface[r.ID]) || (r.Present && (r.ID == tried || r.ID == extra)) {
			out = append(out, r.IfName)
		}
	}
	return out
}

// settleIWD gives iwd its cards. iwd knows networks by itself, so running is all
// it needs to join them.
func (u *networkUsecase) settleIWD(ctx context.Context, cards []string) error {
	started, err := system.LimitIWD(ctx, u.Paths, cards)
	if err != nil || started || u.Station == nil {
		return err
	}
	// A stick that was plugged in again can have had another name when iwd saw it
	for _, card := range cards {
		if u.waitForStation(ctx, card) != nil {
			return system.RestartIWD(ctx)
		}
	}
	return nil
}

func (u *networkUsecase) waitForStation(ctx context.Context, card string) error {
	for deadline := time.Now().Add(stationWait); ; {
		_, err := u.Station.State(ctx, card)
		if err == nil || time.Now().After(deadline) {
			return err
		}
		if err := pause(ctx, settleStep); err != nil {
			return err
		}
	}
}

// lendCard makes iwd take one more card and waits until it has it. It returns
// the card's name: an iwd that isn't the panel's own may give it a new one.
func (u *networkUsecase) lendCard(ctx context.Context, id uint) (string, error) {
	rows, err := u.IfRepo.List(ctx)
	if err != nil {
		return "", err
	}
	byIface, err := u.wifiByCard(ctx)
	if err != nil {
		return "", err
	}
	if err := system.LendToIWD(ctx, u.Paths, u.stationCards(rows, byIface, id)); err != nil {
		return "", err
	}
	deadline := time.Now().Add(stationWait)
	for {
		if err := u.refreshInterfaces(ctx); err != nil {
			return "", err
		}
		row, err := u.wifiRow(ctx, func(r domain.NetworkInterface) bool { return r.ID == id })
		if err == nil {
			if _, err = u.Station.State(ctx, row.IfName); err == nil {
				return row.IfName, nil
			}
		}
		if time.Now().After(deadline) {
			return "", fmt.Errorf("the Wi-Fi service didn't take the card: %w", err)
		}
		if err := pause(ctx, settleStep); err != nil {
			return "", err
		}
	}
}

func (u *networkUsecase) wifiByCard(ctx context.Context) (map[uint]*domain.WifiConfig, error) {
	out := map[uint]*domain.WifiConfig{}
	if u.WifiRepo == nil {
		return out, nil
	}
	cfgs, err := u.WifiRepo.List(ctx)
	if err != nil {
		return nil, err
	}
	for i := range cfgs {
		out[cfgs[i].InterfaceID] = &cfgs[i]
	}
	return out, nil
}

// lostAP is true when hostapd runs on without its card, as after a stick that
// was out for a second. One that doesn't run at all is systemd's to start again:
// a try here restarts the home's DNS too, so they also get rarer.
func (u *networkUsecase) lostAP(ctx context.Context) bool {
	if u.hostapd == nil || time.Now().Before(u.lostAPNext) {
		return false
	}
	if !u.hostapd.Lost() || !u.hostapd.IsRunning(ctx) {
		u.lostAPTries = 0
		return false
	}
	u.lostAPNext = time.Now().Add(min(ownWifiAgain<<min(u.lostAPTries, 10), startEvery))
	u.lostAPTries++
	return true
}

// Between two tries to bring a line back to its own network.
const (
	ownWifiLook  = 10 * time.Second
	ownWifiAgain = time.Minute
)

// ownWifi brings a line back to its own network: iwd joins any network it
// knows on any card, so two lines over Wi-Fi can end up on the same one.
func (u *networkUsecase) ownWifi(ctx context.Context) {
	if u.Station == nil || time.Now().Before(u.ownWifiNext) {
		return
	}
	rows, err := u.IfRepo.List(ctx)
	if err != nil {
		return
	}
	byIface, err := u.wifiByCard(ctx)
	if err != nil {
		return
	}
	rows = slices.DeleteFunc(rows, func(r domain.NetworkInterface) bool { return !wantsStation(r, byIface[r.ID]) })
	if len(rows) < 2 {
		return
	}
	for _, r := range rows {
		cfg := byIface[r.ID]
		nets, err := u.Station.Networks(ctx, r.IfName)
		if err != nil || !slices.ContainsFunc(nets, func(n system.WifiNetwork) bool { return n.Connected && n.SSID != cfg.SSID }) {
			continue
		}
		if !slices.ContainsFunc(nets, func(n system.WifiNetwork) bool { return n.SSID == cfg.SSID }) {
			u.ownWifiNext = time.Now().Add(ownWifiLook)
			_ = u.Station.Scan(ctx, r.IfName) // the next look sees what it found
			continue
		}
		if err := u.Station.Connect(ctx, r.IfName, cfg.SSID, cfg.PSK); err != nil {
			u.ownWifiNext = time.Now().Add(ownWifiAgain)
			logger.GetLogger().WithError(err).Warn("[Network] a line is on the Wi-Fi of another one")
		}
	}
}

// missingAP names a card that should make the home Wi-Fi and isn't there. At a
// start that is no error, but whoever turns the Wi-Fi on has to hear it.
func (u *networkUsecase) missingAP(ctx context.Context) error {
	rows, err := u.IfRepo.List(ctx)
	if err != nil {
		return err
	}
	byIface, err := u.wifiByCard(ctx)
	if err != nil {
		return err
	}
	for _, r := range rows {
		if cfg := byIface[r.ID]; !r.Present && cfg != nil && cfg.Enabled && cfg.Mode == "ap" &&
			(r.Role == domain.RoleLAN || r.Role == domain.RoleLANMember) {
			return fmt.Errorf("%s is not in this router right now.", r.IfName) //nolint:staticcheck // shown as it is
		}
	}
	return nil
}

// forgetWifi forgets a network no line uses any more, or iwd would join it again
// after the next start.
func (u *networkUsecase) forgetWifi(ctx context.Context, was domain.WifiConfig, ifName string) {
	if u.Station == nil || was.Mode != "station" || was.SSID == "" || u.lineUsesSSID(ctx, was.SSID) {
		return
	}
	if err := u.Station.Forget(ctx, ifName, was.SSID); err != nil {
		logger.GetLogger().WithError(err).Warn("[Network] an old Wi-Fi is still saved")
	}
}

// describeWifiRoleError explains why an operation does not apply to a radio in
// its current role. A radio is a station or an access point, never both.
func describeWifiRoleError(ifName, role string) string {
	switch role {
	case string(domain.RoleLAN), string(domain.RoleLANMember):
		return fmt.Sprintf("%s is an access point, so it cannot scan for networks. "+
			"A radio is a station or an access point, never both — getting both needs "+
			"a second radio or a USB adapter.", ifName)
	case string(domain.RoleWAN):
		return fmt.Sprintf("%s is a station uplink, so it cannot beacon.", ifName)
	}
	return fmt.Sprintf("%s holds no Wi-Fi role; assign one on the Ports tab first", ifName)
}

// wifiRow finds the interface a wifi call targets and rejects non-radios
func (u *networkUsecase) wifiRow(ctx context.Context,
	match func(domain.NetworkInterface) bool) (*domain.NetworkInterface, error) {

	rows, err := u.IfRepo.List(ctx)
	if err != nil {
		return nil, err
	}
	for i := range rows {
		if !match(rows[i]) {
			continue
		}
		if !isRadio(rows[i]) {
			return nil, fmt.Errorf("%s is not a radio", rows[i].IfName)
		}
		return &rows[i], nil
	}
	return nil, fmt.Errorf("no such interface")
}

// EnableAP saves the intent and applies. Reconcile starts hostapd; the
// dead-man's snapshot, files and rows both, is the undo.
func (u *networkUsecase) EnableAP(ctx context.Context, cfg domain.WifiConfig) ([]domain.Verdict, *ApplyView, error) {
	if u.WifiRepo == nil {
		return nil, nil, fmt.Errorf("no wifi storage configured")
	}
	row, err := u.wifiRow(ctx, func(r domain.NetworkInterface) bool { return r.ID == cfg.InterfaceID })
	if err != nil {
		return nil, nil, err
	}
	if row.Role != domain.RoleLAN && row.Role != domain.RoleLANMember {
		return nil, nil, fmt.Errorf("%s", describeWifiRoleError(row.IfName, string(row.Role)))
	}

	country, countryErr := u.air().Country(ctx)
	ap, err := u.planAP(ctx, *row, cfg)
	if err != nil {
		return nil, nil, err
	}
	verdicts := ap.Verdicts
	if domain.Rejected(verdicts) {
		return verdicts, nil, nil
	}

	plan := system.Plan{Snapshot: func(_ context.Context, snap *system.Snapshot) error {
		// The country is set by now, so an undo has to be told the old one
		if countryErr == nil && snap.Host != nil {
			snap.Host.RegDomain = country
		}
		return nil
	}}
	if !system.TakeoverDone(u.Paths) {
		plan.Ops = append(plan.Ops, system.TakeoverOps(u.Paths)...)
	}
	started := false
	plan.Ops = append(plan.Ops,
		system.Op{
			Desc: fmt.Sprintf("enable the access point %q on %s", cfg.SSID, ap.where()),
			Do: func(ctx context.Context) error {
				// Another change could have saved these rows since this one was asked for
				now, err := u.WifiRepo.List(ctx)
				if err != nil {
					return err
				}
				for _, row := range now {
					if i := slices.IndexFunc(ap.Before, func(b domain.WifiConfig) bool { return b.ID == row.ID }); i >= 0 {
						ap.Before[i] = row
					}
				}
				started = true
				return u.saveAP(ctx, ap)
			},
		},
		system.Op{
			Desc: "render networkd units, rt_tables and the sysctl drop-in",
			Do:   func(ctx context.Context) error { return u.renderAll(ctx) },
		},
		system.Op{
			Desc: "set the regulatory domain, start hostapd bridged into the LAN",
			Do: func(ctx context.Context) error {
				if err := u.Reconcile(ctx); err != nil {
					return err
				}
				return u.missingAP(ctx)
			},
		},
	)

	rec, err := u.send(ctx, plan, !system.TakeoverDone(u.Paths))
	if err != nil && started {
		// Put the rows back too, or the next reconcile resurrects the AP.
		for i := range ap.Before {
			if saveErr := u.WifiRepo.Save(ctx, &ap.Before[i]); saveErr != nil {
				return verdicts, nil, fmt.Errorf("%w (and the wifi row still says enabled: %v)", err, saveErr)
			}
		}
	}
	if err != nil {
		return verdicts, nil, err
	}
	return verdicts, applyViewOf(rec), nil
}

// DisableWifi turns the radio's intent off; Reconcile stops the daemon
func (u *networkUsecase) DisableWifi(ctx context.Context, key string) (*ApplyView, error) {
	if u.WifiRepo == nil {
		return nil, fmt.Errorf("no wifi storage configured")
	}
	row, err := u.wifiRow(ctx, func(r domain.NetworkInterface) bool { return r.Key == key })
	if err != nil {
		return nil, err
	}
	stored, err := u.WifiRepo.GetByInterface(ctx, row.ID)
	if err != nil {
		return nil, err
	}
	off, err := u.planWifiOff(ctx, *row, *stored)
	if err != nil {
		return nil, err
	}

	plan := system.Plan{Ops: []system.Op{
		{
			Desc: fmt.Sprintf("disable wifi on %s", off.where()),
			Do: func(ctx context.Context) error {
				if err := u.saveAP(ctx, off); err != nil {
					return err
				}
				if u.Station != nil && stored.Mode == "station" {
					_ = u.Station.Disconnect(ctx, row.IfName) // not on it is fine too
				}
				u.forgetWifi(ctx, *stored, row.IfName)
				return nil
			},
		},
		{
			Desc: "stop the daemon and settle routing",
			Do:   func(ctx context.Context) error { return u.Reconcile(ctx) },
		},
	}}
	rec, err := u.send(ctx, plan, false)
	if err != nil {
		return nil, err
	}
	return applyViewOf(rec), nil
}

// DisableHomeWifi turns the home Wi-Fi off on every card, in one change.
func (u *networkUsecase) DisableHomeWifi(ctx context.Context) (*ApplyView, error) {
	if u.WifiRepo == nil {
		return nil, fmt.Errorf("no wifi storage configured")
	}
	off, err := u.planHomeOff(ctx)
	if err != nil {
		return nil, err
	}
	if len(off.Rows) == 0 {
		return nil, fmt.Errorf("the home Wi-Fi is off already")
	}
	rec, err := u.send(ctx, system.Plan{Ops: []system.Op{
		{Desc: fmt.Sprintf("disable wifi on %s", off.where()), Do: func(ctx context.Context) error { return u.saveAP(ctx, off) }},
		{Desc: "stop the daemon and settle routing", Do: func(ctx context.Context) error { return u.Reconcile(ctx) }},
	}}, false)
	if err != nil {
		return nil, err
	}
	return applyViewOf(rec), nil
}

// ScanWifi is read-only and does not ride the apply. iwd has to have the card
// to scan with it.
func (u *networkUsecase) ScanWifi(ctx context.Context, key string) ([]system.WifiNetwork, error) {
	if u.Station == nil {
		return nil, fmt.Errorf("no station support on this platform")
	}
	row, err := u.wifiRow(ctx, func(r domain.NetworkInterface) bool { return r.Key == key })
	if err != nil {
		return nil, err
	}
	if row.Role != domain.RoleWAN {
		return nil, fmt.Errorf("%s", describeWifiRoleError(row.IfName, string(row.Role)))
	}
	name, err := u.lendCard(ctx, row.ID)
	if err != nil {
		return nil, err
	}
	if err := u.Station.Scan(ctx, name); err != nil {
		return nil, err
	}
	// iwd scans asynchronously. A stale-but-instant list beats a spinner that
	// never resolves, so wait once and read what it has.
	select {
	case <-ctx.Done():
		return nil, ctx.Err()
	case <-time.After(scanSettle):
	}
	return u.Station.Networks(ctx, name)
}

// scanSettle is one wait, not a poll: iwd keeps its last results either way
const scanSettle = 3 * time.Second

// ConnectWifi saves the station intent and applies. Association rides the
// dead-man, so joining a network that breaks reachability gets disconnected.
func (u *networkUsecase) ConnectWifi(ctx context.Context, key, ssid, psk string) (*ApplyView, error) {
	if u.Station == nil {
		return nil, fmt.Errorf("no station support on this platform")
	}
	if u.WifiRepo == nil {
		return nil, fmt.Errorf("no wifi storage configured")
	}
	row, err := u.wifiRow(ctx, func(r domain.NetworkInterface) bool { return r.Key == key })
	if err != nil {
		return nil, err
	}
	if row.Role != domain.RoleWAN {
		return nil, fmt.Errorf("%s", describeWifiRoleError(row.IfName, string(row.Role)))
	}

	stored, err := u.WifiRepo.GetByInterface(ctx, row.ID)
	if err != nil {
		return nil, err
	}
	cfg := *stored
	cfg.Mode, cfg.SSID, cfg.PSK, cfg.Enabled = "station", ssid, psk, true
	if vs := domain.ValidateWifiConfig(cfg); domain.Rejected(vs) {
		return nil, fmt.Errorf("%s", vs[0].Message)
	}

	ifName := row.IfName
	plan := system.Plan{Ops: []system.Op{
		{
			Desc: fmt.Sprintf("save the uplink network %q for %s", ssid, ifName),
			Do:   func(ctx context.Context) error { return u.WifiRepo.Save(ctx, &cfg) },
		},
		{
			Desc: fmt.Sprintf("connect %s to %q", ifName, ssid),
			Do: func(ctx context.Context) error {
				name, err := u.lendCard(ctx, row.ID)
				if err != nil {
					return err
				}
				if err := u.Station.Connect(ctx, name, ssid, psk); err != nil {
					return err
				}
				u.forgetWifi(ctx, *stored, name)
				return nil
			},
		},
		{
			Desc: "settle addressing and routing on the new uplink",
			Do:   func(ctx context.Context) error { return u.Reconcile(ctx) },
		},
	}}
	rec, err := u.send(ctx, plan, false)
	if err != nil {
		return nil, err
	}
	return applyViewOf(rec), nil
}

// applyViewOf is the tail every apply-riding method shares
func applyViewOf(rec *domain.ApplyRecord) *ApplyView {
	ops := rec.Ops
	if ops == nil {
		ops = []string{}
	}
	view := &ApplyView{PlanID: rec.ID, Ops: ops}
	if rec.Deadline != nil {
		view.ConfirmDeadlineUnix, view.ConfirmSecondsLeft = rec.Deadline.Unix(), int64(rec.Window/time.Second)
	}
	return view
}
