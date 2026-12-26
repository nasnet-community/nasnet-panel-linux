package usecase

import (
	"context"
	"fmt"
	"slices"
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

// cardsSettled: the cards list what they will offer once the Wi-Fi is on. Under any
// other country the panel changes it first. A mix, 98 or 99, is as good as it gets.
func cardsSettled(country string) bool {
	return country == system.APCountry || (system.RegDomainIsUnset(country) && !system.RegDomainIsWorld(country))
}

// bandFor is the band when nobody chose one, as in the wizard: what the card had,
// or else 2.4 GHz, which reaches further.
func bandFor(own system.RadioCaps, had domain.WifiConfig, countrySet bool) string {
	switch {
	case had.Mode == "ap" && hasBand(own, system.Band(had.Band), countrySet):
		return had.Band
	case !hasBand(own, system.Band2G, countrySet) && hasBand(own, system.Band5G, countrySet):
		return string(system.Band5G)
	}
	return string(system.Band2G)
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
	newPSK := cfg.PSK != ""
	if !newPSK {
		cfg.PSK = stored.PSK
	}
	if !cfg.BothBands {
		if err := joinsOther(&cfg, row.ID, existing); err != nil {
			return p, err
		}
	}
	taken, err := u.addedNames(ctx, 0)
	if err != nil {
		return p, err
	}
	cfg.ID, cfg.InterfaceID, cfg.Mode, cfg.Enabled = stored.ID, row.ID, "ap", true
	cfg.FollowsID, cfg.Channel, cfg.CountryCode = 0, 0, system.APCountry
	pickBand := cfg.Band == ""
	if pickBand {
		cfg.Band = string(system.Band2G) // until the cards were asked
	}

	p.Verdicts = domain.ValidateWifiConfig(cfg, apNames(existing)...)
	if cfg.BothBands && cfg.SSID5G != "" {
		p.Verdicts = append(p.Verdicts, ssid5GVerdicts(cfg, apNames(existing)...)...)
	}
	if p.Verdicts == nil {
		p.Verdicts = []domain.Verdict{}
	}
	if domain.Rejected(p.Verdicts) {
		return p, nil
	}
	reject := func(rule, msg string) {
		p.Verdicts = append(p.Verdicts, domain.Verdict{Rule: rule, Level: domain.LevelReject, Message: msg})
	}
	if slices.Contains(taken, cfg.SSID) || slices.Contains(taken, cfg.SSID5G) {
		reject("WIFI_taken", "This router already has a Wi-Fi with this name. Choose another one.")
		return p, nil
	}

	// The country first: it changes which channels the cards offer
	before, _ := u.air().Country(ctx)
	_ = u.air().SetCountry(ctx, cfg.CountryCode) // the cards say below what they made of it
	now, _ := u.air().Country(ctx)
	countrySet := !system.RegDomainIsWorld(now)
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
		cfg.Band = bandFor(own, *stored, countrySet)
	}
	partner := uint(0)
	var second *domain.WifiConfig
	if cfg.BothBands {
		pair, ok := bandPartner(rows, caps, row, own, system.Band(cfg.Band), countrySet)
		if !ok {
			reject("WIFI_bands", bothBandsNeed)
			return p, nil
		}
		cfg.Band = string(pair.Own)
		s := cfg
		s.ID, s.InterfaceID, s.Band = byIface[pair.Row.ID].ID, pair.Row.ID, string(pair.Other)
		s.BothBands, s.FollowsID = false, row.ID
		if cfg.SSID5G != "" && cfg.SSID5G != cfg.SSID {
			// Two networks from here on, each with its own row to edit
			cfg.BothBands, s.FollowsID = false, 0
			if pair.Own == system.Band5G {
				cfg.SSID = cfg.SSID5G
			} else {
				s.SSID = cfg.SSID5G
			}
			// A password it was given on its own stays, unless there is a new one
			if o := byIface[pair.Row.ID]; !newPSK && o.Mode == "ap" && o.SSID == s.SSID && o.PSK != "" {
				s.PSK = o.PSK
			}
		}
		s.Channel = u.PickChannel(ctx, pair.Row, pair.Caps, pair.Other, byIface[pair.Row.ID])
		second, partner = &s, pair.Row.ID
		if pair.Row.Role == domain.RoleUnassigned || pair.Row.Role == "" {
			p.Join = append(p.Join, pair.Row.ID)
		}
		p.names = append(p.names, pair.Row.IfName)
	} else if countrySet && own.Phy != "" && !own.CanBeacon(system.Band(cfg.Band)) {
		if !own.CanBeacon(system.Band2G) && !own.CanBeacon(system.Band5G) {
			reject("WIFI_card", fmt.Sprintf("%s can't make a network.", row.IfName))
		} else {
			reject("WIFI_band", fmt.Sprintf("%s can't make a network on this band here; try the other one.", row.IfName))
		}
		return p, nil
	}
	cfg.Channel = u.PickChannel(ctx, row, own, system.Band(cfg.Band), *stored)
	if n := othersOn(existing, row.ID, partner); n+len(p.names) > 2 {
		reject("WIFI_cards", "This router runs its Wi-Fi on two cards at most. Turn one of them off first.")
		return p, nil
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
	for _, c := range existing {
		switch {
		// A card that carried the name before and isn't needed now goes quiet
		case c.FollowsID == row.ID && c.InterfaceID != partner:
			p.dropFollower(c)
		// This one has settings of its own now, so the other stands alone too
		case stored.FollowsID != 0 && c.InterfaceID == stored.FollowsID && c.InterfaceID != partner:
			p.Before = append(p.Before, c)
			c.BothBands = false
			p.Rows = append(p.Rows, c)
		}
	}
	return p, nil
}

// joinsOther: two cards with one name are one network to a phone, so they need the
// same password too.
func joinsOther(cfg *domain.WifiConfig, own uint, existing []domain.WifiConfig) error {
	for _, o := range existing {
		if !o.Enabled || o.Mode != "ap" || o.InterfaceID == own || o.FollowsID == own || o.SSID != cfg.SSID {
			continue
		}
		if cfg.PSK == "" {
			cfg.PSK = o.PSK
		} else if cfg.PSK != o.PSK {
			return fmt.Errorf("both Wi-Fi cards share the name %q, so they need the same password", o.SSID)
		}
	}
	return nil
}

// othersOn counts the cards that stay on beside these two.
func othersOn(existing []domain.WifiConfig, own, partner uint) int {
	n := 0
	for _, c := range existing {
		if c.Enabled && c.Mode == "ap" && c.InterfaceID != own && c.InterfaceID != partner && c.FollowsID != own {
			n++
		}
	}
	return n
}

// ssid5GVerdicts are what is wrong with the second name.
func ssid5GVerdicts(cfg domain.WifiConfig, have ...string) []domain.Verdict {
	cfg.SSID = cfg.SSID5G
	return domain.ValidateWifiConfig(cfg, have...)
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

// planHomeOff turns every card off that makes a Wi-Fi: with a name for each band
// there are two that don't know of each other.
func (u *networkUsecase) planHomeOff(ctx context.Context) (p apPlan, err error) {
	cfgs, err := u.WifiRepo.List(ctx)
	if err != nil {
		return p, err
	}
	rows, err := u.IfRepo.List(ctx)
	if err != nil {
		return p, err
	}
	for _, c := range cfgs {
		i := slices.IndexFunc(rows, func(r domain.NetworkInterface) bool { return r.ID == c.InterfaceID })
		if i < 0 || !c.Enabled || c.Mode != "ap" || c.FollowsID != 0 {
			continue
		}
		one, err := u.planWifiOff(ctx, rows[i], c)
		if err != nil {
			return p, err
		}
		p.names = append(p.names, one.names...)
		p.Rows, p.Before, p.Release = append(p.Rows, one.Rows...), append(p.Before, one.Before...), append(p.Release, one.Release...)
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
