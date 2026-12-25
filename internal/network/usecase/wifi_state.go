package usecase

import (
	"context"
	"slices"
	"time"

	"github.com/nasnet-community/nasnet-panel-linux/internal/network/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/network/system"
)

// WifiLive is what a Wi-Fi card does now, next to what was saved for it.
type WifiLive struct {
	State string `json:"state"`
	// Reason says why it isn't on.
	Reason string `json:"reason"`
	// Network is the name it really sends out, or the network it is really on.
	Network string `json:"network"`
}

const (
	WifiOff      = "off"
	WifiStarting = "starting"
	WifiOn       = "on"
	WifiFailed   = "failed"
	WifiUnknown  = "unknown"

	WifiUnplugged  = "unplugged"
	WifiNotStarted = "not_started"
	WifiOutOfReach = "out_of_reach"
	WifiRefused    = "refused"
	WifiNoHome     = "no_home"
)

const (
	// hostapd runs before it sends: it can look for a free channel first.
	apStartFor = 90 * time.Second
	// iwd scans before it joins.
	stationStartFor = 30 * time.Second
)

func (u *networkUsecase) wifiNow(ctx context.Context) system.WifiNow {
	if u.WifiWatch == nil {
		return system.WifiNow{}
	}
	return u.WifiWatch.Now(ctx)
}

// wifiLive compares the setting of one card with what it does.
func (u *networkUsecase) wifiLive(ctx context.Context, row domain.NetworkInterface, cfg *domain.WifiConfig, now system.WifiNow) WifiLive {
	lan := u.lanConfig(ctx)
	var live WifiLive
	switch {
	case cfg == nil || !cfg.Enabled:
		return WifiLive{State: WifiOff}
	case !row.Present:
		return WifiLive{State: WifiFailed, Reason: WifiUnplugged}
	case wantsAP(row, cfg, lan):
		live = apLive(row.IfName, now)
	case wantsStation(row, cfg):
		live = stationLive(row.IfName, cfg.SSID, now)
	case cfg.Mode == "ap":
		return WifiLive{State: WifiOff, Reason: WifiNoHome}
	default:
		return WifiLive{State: WifiOff}
	}
	if live.State == WifiFailed && u.changing() {
		return WifiLive{State: WifiStarting}
	}
	return live
}

// changing is true while a change is being made, when things are down for a moment.
func (u *networkUsecase) changing() bool {
	m, err := system.ReadMarker(u.Paths)
	return err == nil && m != nil && m.Working
}

func apLive(ifName string, now system.WifiNow) WifiLive {
	name, d := now.Sends[ifName], now.Hostapd
	switch {
	case d.State == system.UnitStopped:
		return WifiLive{State: WifiFailed, Reason: WifiNotStarted}
	case name != "":
		return WifiLive{State: WifiOn, Network: name}
	case d.State == system.UnitStarting:
		return WifiLive{State: WifiStarting}
	case d.State == "" || now.Sends == nil:
		return WifiLive{State: WifiUnknown}
	case d.For < apStartFor:
		return WifiLive{State: WifiStarting}
	}
	return WifiLive{State: WifiFailed, Reason: WifiNotStarted}
}

func stationLive(ifName, ssid string, now system.WifiNow) WifiLive {
	d := now.IWD
	switch {
	case d.State == system.UnitStopped:
		return WifiLive{State: WifiFailed, Reason: WifiNotStarted}
	case d.State == system.UnitStarting:
		return WifiLive{State: WifiStarting}
	case d.State == "" || now.Stations == nil:
		return WifiLive{State: WifiUnknown}
	}
	st, managed := now.Stations[ifName]
	switch {
	case st.State == "connected" || st.State == "roaming":
		return WifiLive{State: WifiOn, Network: st.Network}
	case st.State == "connecting" || d.For < stationStartFor:
		return WifiLive{State: WifiStarting}
	case !managed:
		return WifiLive{State: WifiFailed, Reason: WifiNotStarted}
	case slices.Contains(st.Sees, ssid):
		return WifiLive{State: WifiFailed, Reason: WifiRefused}
	}
	return WifiLive{State: WifiFailed, Reason: WifiOutOfReach}
}

// addLive tells the page what each card does. A card that is unplugged but
// still has a Wi-Fi to make or to join is listed too, or the page would say
// there is none.
func (u *networkUsecase) addLive(ctx context.Context, views []RadioView, rows []domain.NetworkInterface) []RadioView {
	now := u.wifiNow(ctx)
	for i := range views {
		views[i].Live = WifiLive{State: WifiOff}
		for _, r := range rows {
			if r.ID == views[i].InterfaceID {
				views[i].Live = u.wifiLive(ctx, r, views[i].Config, now)
			}
		}
	}
	if u.WifiRepo == nil {
		return views
	}
	for _, r := range rows {
		if r.Present || !isRadio(r) || r.Role == domain.RoleUnassigned {
			continue
		}
		cfg, err := u.WifiRepo.GetByInterface(ctx, r.ID)
		if err != nil || !cfg.Enabled {
			continue
		}
		mode := "ap"
		if r.Role == domain.RoleWAN {
			mode = "station"
		}
		views = append(views, RadioView{IfName: r.IfName, Key: r.Key, InterfaceID: r.ID, Role: string(r.Role), Mode: mode,
			Bands: map[system.Band][]system.Channel{}, Config: cfg, Live: u.wifiLive(ctx, r, cfg, now)})
	}
	return views
}

// homeWifi is the name of the home's own Wi-Fi and how it is. Two cards can
// carry it; one that works is enough for the home to have Wi-Fi.
func (u *networkUsecase) homeWifi(ctx context.Context) (string, WifiLive) {
	best := WifiLive{State: WifiOff}
	if u.WifiRepo == nil || u.IfRepo == nil {
		return "", best
	}
	cfgs, _ := u.WifiRepo.List(ctx)
	rows, _ := u.IfRepo.List(ctx)
	name := ""
	var now system.WifiNow
	rank := []string{WifiOff, WifiFailed, WifiUnknown, WifiStarting, WifiOn}
	for i := range cfgs {
		c := &cfgs[i]
		if !c.Enabled || c.Mode != "ap" {
			continue
		}
		if name == "" {
			name, now = c.SSID, u.wifiNow(ctx)
		}
		if c.SSID != name {
			continue
		}
		for _, r := range rows {
			if r.ID != c.InterfaceID {
				continue
			}
			if live := u.wifiLive(ctx, r, c, now); slices.Index(rank, live.State) > slices.Index(rank, best.State) ||
				best.Reason == "" && best.State == live.State {
				best = live
			}
		}
	}
	return name, best
}

// makesHomeWifi: this card should be sending out the home's Wi-Fi.
func (u *networkUsecase) makesHomeWifi(ctx context.Context, row domain.NetworkInterface) bool {
	if u.WifiRepo == nil || !isRadio(row) {
		return false
	}
	cfg, err := u.WifiRepo.GetByInterface(ctx, row.ID)
	return err == nil && wantsAP(row, cfg, u.lanConfig(ctx))
}
