package usecase

import (
	"context"
	"fmt"
	"strings"

	"github.com/nasnet-community/nasnet-panel-linux/internal/network/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/network/system"
)

// apPlan is every row that turning the access point on or off changes.
type apPlan struct {
	Rows   []domain.WifiConfig
	Before []domain.WifiConfig
	// Join and Release move the second radio into the home network and out.
	Join     []uint
	Release  []uint
	Verdicts []domain.Verdict
	names    []string
}

func (p apPlan) where() string { return strings.Join(p.names, " and ") }

func radioRow(rows []domain.NetworkInterface, phy string) (domain.NetworkInterface, bool) {
	for _, r := range rows {
		if r.PhyName == phy && isRadio(r) && r.Present {
			return r, true
		}
	}
	return domain.NetworkInterface{}, false
}

// hasBand looks past "no transmitting yet" while the country isn't set: at 00
// nearly all of 5 GHz carries that flag, and setting the country lifts it.
func hasBand(c system.RadioCaps, b system.Band, countrySet bool) bool {
	if countrySet {
		return c.CanBeacon(b)
	}
	return c.SupportsAP && len(c.Bands[b]) > 0
}

// bandFor is the band when nobody chose one, as in the wizard: what the card had
// with its channel, or else 2.4 GHz, which reaches further.
func bandFor(own system.RadioCaps, had domain.WifiConfig, countrySet bool) (string, int) {
	switch {
	case had.Mode == "ap" && hasBand(own, system.Band(had.Band), countrySet):
		return had.Band, had.Channel
	case !hasBand(own, system.Band2G, countrySet) && hasBand(own, system.Band5G, countrySet):
		return string(system.Band5G), 0
	}
	return string(system.Band2G), 0
}

const bothBandsNeed = "Both bands need two free Wi-Fi cards, one for 2.4 GHz and one for 5 GHz."

type radioPair struct {
	Row        domain.NetworkInterface
	Caps       system.RadioCaps
	Own, Other system.Band
}

// bandPartner finds a second radio for the other band. want is the band the
// first radio should keep if it can.
func bandPartner(rows []domain.NetworkInterface, caps []system.RadioCaps, own domain.NetworkInterface,
	ownCaps system.RadioCaps, want system.Band, countrySet bool) (radioPair, bool) {

	splits := [][2]system.Band{{system.Band2G, system.Band5G}, {system.Band5G, system.Band2G}}
	if want == system.Band5G {
		splits[0], splits[1] = splits[1], splits[0]
	}
	for _, c := range caps {
		row, ok := radioRow(rows, c.Phy)
		if !ok || row.ID == own.ID || c.Phy == own.PhyName || radioBusy(rows, c.Phy) {
			continue
		}
		for _, s := range splits {
			if hasBand(ownCaps, s[0], countrySet) && hasBand(c, s[1], countrySet) {
				return radioPair{Row: row, Caps: c, Own: s[0], Other: s[1]}, true
			}
		}
	}
	return radioPair{}, false
}

// radioBusy: a radio that is a line can't be an access point too.
func radioBusy(rows []domain.NetworkInterface, phy string) bool {
	for _, r := range rows {
		if r.PhyName == phy && (r.Role == domain.RoleWAN || r.Role == domain.RoleMgmt) {
			return true
		}
	}
	return false
}

// apNames is what this router's own Wi-Fi is called already.
func apNames(cfgs []domain.WifiConfig) []string {
	var names []string
	for _, c := range cfgs {
		if c.Mode == "ap" && c.SSID != "" {
			names = append(names, c.SSID)
		}
	}
	return names
}

// planAP fills in what was left open and works out every row to save. It
// changes nothing but the country, which decides what the radios may do.
func (u *networkUsecase) planAP(ctx context.Context, row domain.NetworkInterface, cfg domain.WifiConfig) (p apPlan, err error) {
	existing, err := u.WifiRepo.List(ctx)
	if err != nil {
		return p, err
	}
	byIface := map[uint]domain.WifiConfig{}
	for _, c := range existing {
		byIface[c.InterfaceID] = c
	}
	stored, err := u.WifiRepo.GetByInterface(ctx, row.ID)
	if err != nil {
		return p, err
	}

	// An empty PSK on an edit keeps the stored one; the UI never holds the secret
	if cfg.PSK == "" {
		cfg.PSK = stored.PSK
	}
	if other, found := otherEnabledAP(existing, row.ID); found && !cfg.BothBands {
		o := byIface[other]
		switch {
		case o.FollowsID == row.ID: // ours; it goes off below
		case o.SSID != cfg.SSID:
			return p, fmt.Errorf("one access point name at a time: another Wi-Fi card already runs %q; "+
				"use the same name or turn it off first", o.SSID)
		case cfg.PSK == "":
			cfg.PSK = o.PSK
		case cfg.PSK != o.PSK:
			return p, fmt.Errorf("both Wi-Fi cards share the name %q, so they need the same password", o.SSID)
		}
	}
	cfg.ID, cfg.InterfaceID, cfg.Mode, cfg.Enabled = stored.ID, row.ID, "ap", true
	cfg.FollowsID = 0
	if cfg.CountryCode == "" {
		cfg.CountryCode = stored.CountryCode
	}
	if system.RegDomainIsUnset(cfg.CountryCode) {
		cfg.CountryCode = u.PickCountry(ctx)
	}
	pickBand := cfg.Band == ""
	if pickBand {
		cfg.Band = string(system.Band2G) // until the cards were asked
	}

	p.Verdicts = domain.ValidateWifiConfig(cfg, apNames(existing)...)
	if p.Verdicts == nil {
		p.Verdicts = []domain.Verdict{}
	}
	if domain.Rejected(p.Verdicts) {
		return p, nil
	}
	reject := func(rule, msg string) {
		p.Verdicts = append(p.Verdicts, domain.Verdict{Rule: rule, Level: domain.LevelReject, Message: msg})
	}

	// The country first: it changes which channels the cards offer
	before, _ := u.air().Country(ctx)
	countrySet := u.air().SetCountry(ctx, cfg.CountryCode) == nil
	defer func() {
		if domain.Rejected(p.Verdicts) && !system.RegDomainIsUnset(before) && before != cfg.CountryCode {
			_ = u.air().SetCountry(context.WithoutCancel(ctx), before)
		}
	}()
	var caps []system.RadioCaps
	if u.RadioProber != nil {
		if caps, err = u.RadioProber.Radios(ctx); err != nil {
			return p, fmt.Errorf("probe radios: %w", err)
		}
	}
	var own system.RadioCaps
	for _, c := range caps {
		if c.Phy == row.PhyName {
			own = c
		}
	}

	rows, err := u.IfRepo.List(ctx)
	if err != nil {
		return p, err
	}
	p.names = append(p.names, row.IfName)
	if pickBand {
		band, channel := bandFor(own, *stored, countrySet)
		cfg.Band = band
		if cfg.Channel == 0 {
			cfg.Channel = channel
		}
	}
	partner := uint(0)
	var second *domain.WifiConfig
	if cfg.BothBands {
		pair, ok := bandPartner(rows, caps, row, own, system.Band(cfg.Band), countrySet)
		if !ok {
			reject("WIFI_bands", bothBandsNeed)
			return p, nil
		}
		if cfg.Band != string(pair.Own) {
			cfg.Band, cfg.Channel = string(pair.Own), 0
		}
		s := cfg
		s.ID, s.InterfaceID, s.Band = byIface[pair.Row.ID].ID, pair.Row.ID, string(pair.Other)
		s.BothBands, s.FollowsID, s.Channel = false, row.ID, 0
		s.Channel = u.PickChannel(ctx, pair.Row, pair.Caps, pair.Other, byIface[pair.Row.ID])
		second, partner = &s, pair.Row.ID
		if pair.Row.Role == domain.RoleUnassigned || pair.Row.Role == "" {
			p.Join = append(p.Join, pair.Row.ID)
		}
		p.names = append(p.names, pair.Row.IfName)
		for _, c := range existing {
			if c.Enabled && c.Mode == "ap" && c.SSID != cfg.SSID && c.FollowsID != row.ID &&
				c.InterfaceID != row.ID && c.InterfaceID != partner {
				return p, fmt.Errorf("one access point name at a time: another Wi-Fi card already runs %q; turn it off first", c.SSID)
			}
		}
	} else if countrySet && own.Phy != "" && !own.CanBeacon(system.Band(cfg.Band)) {
		if !own.CanBeacon(system.Band2G) && !own.CanBeacon(system.Band5G) {
			reject("WIFI_country", fmt.Sprintf("%s can't make a network in this country.", row.IfName))
		} else {
			reject("WIFI_band", fmt.Sprintf("%s can't make a network on this band here; try the other one.", row.IfName))
		}
		return p, nil
	}
	if cfg.Channel != 0 && countrySet && own.Phy != "" && !own.Allows(system.Band(cfg.Band), cfg.Channel) {
		// The one it had stays behind when the country or band changes; nobody chose it for this
		if cfg.Channel != stored.Channel {
			reject("WIFI_channel", fmt.Sprintf("channel %d isn't allowed here; use another one or automatic.", cfg.Channel))
			return p, nil
		}
		cfg.Channel = 0
	}
	if cfg.Channel == 0 {
		cfg.Channel = u.PickChannel(ctx, row, own, system.Band(cfg.Band), *stored)
	}

	p.Rows, p.Before = append(p.Rows, cfg), append(p.Before, *stored)
	if second != nil {
		p.Rows = append(p.Rows, *second)
		was, err := u.WifiRepo.GetByInterface(ctx, partner)
		if err != nil {
			return p, err
		}
		p.Before = append(p.Before, *was)
	}
	// A card that carried the name before and isn't needed now goes quiet
	for _, c := range existing {
		if c.FollowsID == row.ID && c.InterfaceID != partner {
			p.dropFollower(c)
		}
	}
	return p, nil
}

func (p *apPlan) dropFollower(c domain.WifiConfig) {
	p.Before = append(p.Before, c)
	c.Enabled, c.FollowsID = false, 0
	p.Rows = append(p.Rows, c)
	p.Release = append(p.Release, c.InterfaceID)
}

// planWifiOff turns a radio off, and with it the one that shares its name.
func (u *networkUsecase) planWifiOff(ctx context.Context, row domain.NetworkInterface, stored domain.WifiConfig) (apPlan, error) {
	p := apPlan{names: []string{row.IfName}, Before: []domain.WifiConfig{stored}}
	existing, err := u.WifiRepo.List(ctx)
	if err != nil {
		return p, err
	}
	lead := row.ID
	if stored.FollowsID != 0 {
		lead = stored.FollowsID
		p.Before = nil
		p.dropFollower(stored)
	} else {
		off := stored
		off.Enabled = false
		p.Rows = append(p.Rows, off)
	}
	for _, c := range existing {
		switch {
		case c.InterfaceID == row.ID:
		case c.FollowsID == lead:
			p.dropFollower(c)
		case c.InterfaceID == lead:
			p.Before = append(p.Before, c)
			c.Enabled = false
			p.Rows = append(p.Rows, c)
		}
	}
	return p, nil
}

func (u *networkUsecase) saveAP(ctx context.Context, p apPlan) error {
	for i := range p.Rows {
		row := p.Rows[i]
		if err := u.WifiRepo.Save(ctx, &row); err != nil {
			return err
		}
	}
	for _, id := range p.Join {
		if err := u.IfRepo.SetRoleTx(ctx, nil, id, domain.RoleLANMember, domain.SlotNone); err != nil {
			return err
		}
	}
	for _, id := range p.Release {
		if err := u.IfRepo.SetRoleTx(ctx, nil, id, domain.RoleUnassigned, domain.SlotNone); err != nil {
			return err
		}
	}
	return nil
}

// WifiPasswordView is what the join code is drawn from.
type WifiPasswordView struct {
	SSID string `json:"ssid"`
	PSK  string `json:"psk"`
}

// WifiPassword reads the home network's password. The caller audits it.
func (u *networkUsecase) WifiPassword(ctx context.Context, key string) (*WifiPasswordView, error) {
	if u.WifiRepo == nil {
		return nil, fmt.Errorf("no wifi storage configured")
	}
	row, err := u.wifiRow(ctx, func(r domain.NetworkInterface) bool { return r.Key == key })
	if err != nil {
		return nil, err
	}
	cfg, err := u.WifiRepo.GetByInterface(ctx, row.ID)
	if err != nil {
		return nil, err
	}
	// A line's password belongs to someone else's network
	if cfg.Mode != "ap" || cfg.SSID == "" || row.Role == domain.RoleWAN {
		return nil, fmt.Errorf("%s has no home network yet", row.IfName)
	}
	return &WifiPasswordView{SSID: cfg.SSID, PSK: cfg.PSK}, nil
}
