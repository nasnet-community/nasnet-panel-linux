package usecase

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"

	"github.com/nasnet-community/nasnet-panel-linux/internal/network/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/network/system"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/netmark"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/nft"
)

// homeCard is a card that sends the home Wi-Fi out now.
type homeCard struct {
	row domain.NetworkInterface
	cfg *domain.WifiConfig
}

// homeCards are those cards, one per radio and two at most: hostapd gets one file
// for each.
func homeCards(rows []domain.NetworkInterface, byIface map[uint]*domain.WifiConfig, lan *domain.LANConfig) []homeCard {
	var out []homeCard
	served := map[string]bool{}
	for _, r := range rows {
		cfg := byIface[r.ID]
		if !wantsAP(r, cfg, lan) || served[r.PhyName] || len(out) == 2 {
			continue
		}
		served[r.PhyName] = true
		out = append(out, homeCard{row: r, cfg: cfg})
	}
	return out
}

func (u *networkUsecase) addedNetworks(ctx context.Context) ([]domain.WifiNetwork, error) {
	if u.WifiNetworks == nil {
		return nil, nil
	}
	return u.WifiNetworks.List(ctx)
}

// addedNames are the names of the added networks, without this one.
func (u *networkUsecase) addedNames(ctx context.Context, except uint) ([]string, error) {
	nets, err := u.addedNetworks(ctx)
	var names []string
	for _, n := range nets {
		if n.ID != except {
			names = append(names, n.SSID)
		}
	}
	return names, err
}

// extraNetworks are the added networks this card sends. What doesn't fit on it is
// left out, and the page says so.
func extraNetworks(card homeCard, nets []domain.WifiNetwork, caps system.RadioCaps) []system.ExtraNetwork {
	var out []system.ExtraNetwork
	for _, n := range nets {
		if !n.Enabled || !n.On(card.cfg.Band) || len(out)+1 >= caps.Networks() {
			continue
		}
		e := system.ExtraNetwork{IfName: system.ExtraIfName(card.row.ID, n.ID), SSID: n.SSID, PSK: n.PSK, Hidden: n.Hidden, Guest: n.Guest,
			BSSID: system.ExtraBSSID(caps, len(out)+1)}
		if n.Route != domain.WifiSplit {
			e.Route = n.Route
		}
		out = append(out, e)
	}
	return out
}

// wifiRoutes names the networks that don't go where the rest of the home goes.
// Also one that may not fit on its card: too many rules do no harm.
func (u *networkUsecase) wifiRoutes(ctx context.Context, lan *domain.LANConfig, rows []domain.NetworkInterface) (*nft.WifiRoutes, error) {
	nets, err := u.addedNetworks(ctx)
	if err != nil || len(nets) == 0 || lan == nil || !lan.Enabled {
		return nil, err
	}
	byIface, err := u.wifiByCard(ctx)
	if err != nil {
		return nil, err
	}
	out := &nft.WifiRoutes{BridgeName: lan.BridgeName}
	if out.BridgeName == "" {
		out.BridgeName = system.LANBridgeName
	}
	for _, card := range homeCards(rows, byIface, lan) {
		for _, n := range nets {
			if !n.Enabled || !n.On(card.cfg.Band) {
				continue
			}
			name := system.ExtraIfName(card.row.ID, n.ID)
			switch routeGroup(n.Route) {
			case netmark.GroupHomeLine:
				out.DomesticPorts = append(out.DomesticPorts, name)
			case netmark.GroupForeign:
				out.VPNPorts = append(out.VPNPorts, name)
			}
		}
	}
	if len(out.VPNPorts)+len(out.DomesticPorts) == 0 {
		return nil, nil
	}
	for _, r := range rows {
		if r.Role == domain.RoleWAN && r.Slot.IsDomestic() {
			out.DomesticLines = append(out.DomesticLines, r.IfName)
		}
	}
	return out, nil
}

// quietRouted stops the Wi-Fi when a network on the air is about to lose the rules
// that keep it on its own way out, or away from the home. It starts again with the
// new ones.
func (u *networkUsecase) quietRouted(ctx context.Context, next *nft.WifiRoutes, guest *nft.GuestNet) error {
	if u.hostapd == nil {
		return nil
	}
	for _, s := range u.hostapd.Serves() {
		var kept bool
		switch s.Route {
		case "":
			kept = true
		case domain.WifiDomestic:
			kept = next != nil && slices.Contains(next.DomesticPorts, s.IfName)
		default:
			kept = next != nil && slices.Contains(next.VPNPorts, s.IfName)
		}
		if !kept || (s.Guest && guest == nil) {
			return u.hostapd.Stopper(ctx)
		}
	}
	return nil
}

// WifiNetworkView is an added network and what it does now.
type WifiNetworkView struct {
	domain.WifiNetwork
	Live WifiLive `json:"live"`
	// OnAir are the bands it is really sent on.
	OnAir []string `json:"on_air"`
}

const WifiNoRoom = "no_room"

func (u *networkUsecase) ListWifiNetworks(ctx context.Context) ([]WifiNetworkView, error) {
	out := []WifiNetworkView{}
	nets, err := u.addedNetworks(ctx)
	if err != nil || len(nets) == 0 {
		return out, err
	}
	rows, err := u.IfRepo.List(ctx)
	if err != nil {
		return nil, err
	}
	byIface, err := u.wifiByCard(ctx)
	if err != nil {
		return nil, err
	}
	cards, now := homeCards(rows, byIface, u.lanConfig(ctx)), u.wifiNow(ctx)
	fits := map[string]bool{}
	for _, card := range cards {
		if u.RadioProber == nil {
			continue
		}
		if caps, err := u.RadioProber.RadioFor(ctx, card.row.PhyName); err == nil {
			for _, e := range extraNetworks(card, nets, *caps) {
				fits[e.IfName] = true
			}
		}
	}
	for _, n := range nets {
		v := WifiNetworkView{WifiNetwork: n, Live: WifiLive{State: WifiOff}, OnAir: []string{}}
		for _, card := range cards {
			if !n.Enabled || !n.On(card.cfg.Band) {
				continue
			}
			name := system.ExtraIfName(card.row.ID, n.ID)
			live := apLive(name, now)
			switch {
			case !fits[name]:
				live = WifiLive{State: WifiFailed, Reason: WifiNoRoom}
			case live.State == WifiFailed && u.changing():
				live = WifiLive{State: WifiStarting}
			case live.State == WifiOn:
				v.OnAir = append(v.OnAir, card.cfg.Band)
			}
			v.Live = better(v.Live, live)
		}
		if n.Enabled && v.Live.State == WifiOff {
			v.Live.Reason = WifiNoHome
		}
		out = append(out, v)
	}
	return out, nil
}

// better is the state to show for a network on two cards: one that works is enough.
func better(a, b WifiLive) WifiLive {
	rank := []string{WifiOff, WifiFailed, WifiUnknown, WifiStarting, WifiOn}
	if slices.Index(rank, b.State) > slices.Index(rank, a.State) || (a.State == b.State && a.Reason == "") {
		return b
	}
	return a
}

// SaveWifiNetwork adds a network, or changes the one with this number.
func (u *networkUsecase) SaveWifiNetwork(ctx context.Context, n domain.WifiNetwork) ([]domain.Verdict, *ApplyView, error) {
	if u.WifiNetworks == nil || u.WifiRepo == nil {
		return nil, nil, errors.New("no wifi storage configured")
	}
	nets, err := u.WifiNetworks.List(ctx)
	if err != nil {
		return nil, nil, err
	}
	was := domain.WifiNetwork{}
	if n.ID != 0 {
		i := slices.IndexFunc(nets, func(o domain.WifiNetwork) bool { return o.ID == n.ID })
		if i < 0 {
			return nil, nil, errNoWifiNetwork
		}
		was = nets[i]
		if n.PSK == "" { // the page never holds the password
			n.PSK = was.PSK
		}
	}
	verdicts, err := u.checkWifiNetwork(ctx, n, was, nets)
	if err != nil || domain.Rejected(verdicts) {
		return verdicts, nil, err
	}

	desc := fmt.Sprintf("add the Wi-Fi %q", n.SSID)
	if n.ID != 0 {
		desc = fmt.Sprintf("change the Wi-Fi %q", n.SSID)
	}
	view, err := u.applyWifiNetworks(ctx, desc, func(ctx context.Context) error { return u.WifiNetworks.Save(ctx, &n) })
	return verdicts, view, err
}

var errNoWifiNetwork = errors.New("this Wi-Fi network isn't there any more")

func (u *networkUsecase) checkWifiNetwork(ctx context.Context, n, was domain.WifiNetwork, nets []domain.WifiNetwork) ([]domain.Verdict, error) {
	cfgs, err := u.WifiRepo.List(ctx)
	if err != nil {
		return nil, err
	}
	taken := apNames(cfgs)
	for _, o := range nets {
		if o.ID != n.ID {
			taken = append(taken, o.SSID)
		}
	}
	verdicts := append([]domain.Verdict{}, domain.ValidateWifiNetwork(n, taken, was.SSID)...)
	if domain.Rejected(verdicts) || !n.Enabled {
		return verdicts, nil
	}
	reject := func(rule, format string, args ...any) {
		verdicts = append(verdicts, domain.Verdict{Rule: rule, Level: domain.LevelReject, Message: fmt.Sprintf(format, args...)})
	}
	rows, err := u.IfRepo.List(ctx)
	if err != nil {
		return nil, err
	}
	if n.Route == domain.WifiDomestic && n.Route != was.Route && domesticTakesVPN(uplinksOf(rows)) {
		reject("WIFI_route", "This router has no domestic line, so there is nothing for this network to use.")
		return verdicts, nil
	}
	byIface, err := u.wifiByCard(ctx)
	if err != nil {
		return nil, err
	}
	on := 0
	for _, card := range homeCards(rows, byIface, u.lanConfig(ctx)) {
		if !n.On(card.cfg.Band) {
			continue
		}
		on++
		if u.RadioProber == nil {
			continue
		}
		caps, err := u.RadioProber.RadioFor(ctx, card.row.PhyName)
		if err != nil {
			return nil, fmt.Errorf("radio %s: %w", card.row.PhyName, err)
		}
		used := 1
		for _, o := range nets {
			if o.Enabled && o.ID != n.ID && o.On(card.cfg.Band) {
				used++
			}
		}
		switch can := caps.Networks(); {
		case can == 1:
			reject("WIFI_room", "%s can only send one network, and that is the home Wi-Fi.", card.row.IfName)
		case used >= can:
			reject("WIFI_room", "%s can send %d networks at most, and it does already.", card.row.IfName, can)
		}
	}
	if on == 0 {
		reject("WIFI_home_off", "Turn on the home Wi-Fi on this band first. Added networks use the same card.")
	}
	return verdicts, nil
}

// DeleteWifiNetwork takes a network away for good.
func (u *networkUsecase) DeleteWifiNetwork(ctx context.Context, id uint) (*ApplyView, error) {
	if u.WifiNetworks == nil {
		return nil, errors.New("no wifi storage configured")
	}
	nets, err := u.WifiNetworks.List(ctx)
	if err != nil {
		return nil, err
	}
	i := slices.IndexFunc(nets, func(n domain.WifiNetwork) bool { return n.ID == id })
	if i < 0 {
		return nil, errNoWifiNetwork
	}
	return u.applyWifiNetworks(ctx, fmt.Sprintf("delete the Wi-Fi %q", nets[i].SSID),
		func(ctx context.Context) error { return u.WifiNetworks.Delete(ctx, id) })
}

func (u *networkUsecase) applyWifiNetworks(ctx context.Context, desc string, save func(context.Context) error) (*ApplyView, error) {
	var before []domain.WifiNetwork
	started := false
	rec, err := u.send(ctx, system.Plan{Ops: []system.Op{
		{Desc: desc, Do: func(ctx context.Context) (err error) {
			// Only now: another change could have added a row since this one was asked for
			if before, err = u.WifiNetworks.List(ctx); err != nil {
				return err
			}
			started = true
			return save(ctx)
		}},
		{Desc: "sort the traffic of the Wi-Fi networks and start them", Do: u.Reconcile},
	}}, false)
	if err != nil && started {
		// Put the rows back too, or the next reconcile brings the change again
		if saveErr := u.WifiNetworks.ReplaceAll(ctx, before); saveErr != nil {
			return nil, fmt.Errorf("%w (and the wifi networks couldn't be put back: %v)", err, saveErr)
		}
	}
	if err != nil {
		return nil, err
	}
	return applyViewOf(rec), nil
}

// WifiNetworkPassword reads an added network's password. The caller audits it.
func (u *networkUsecase) WifiNetworkPassword(ctx context.Context, id uint) (*WifiPasswordView, error) {
	nets, err := u.addedNetworks(ctx)
	if err != nil {
		return nil, err
	}
	for _, n := range nets {
		if n.ID == id {
			return &WifiPasswordView{SSID: n.SSID, PSK: n.PSK}, nil
		}
	}
	return nil, errNoWifiNetwork
}

// WifiClient is a device on the router's Wi-Fi right now.
type WifiClient struct {
	MAC     string `json:"mac"`
	Name    string `json:"name"`
	IP      string `json:"ip"`
	Network string `json:"network"`
	Band    string `json:"band"`
	// Signal is how well the router hears the device, 0 to 100.
	Signal    int `json:"signal"`
	SignalDBm int `json:"signal_dbm"`
	// Seconds is how long it has been connected.
	Seconds int `json:"seconds"`
}

// WifiClients asks the cards who is on them, and the device list what they are called.
func (u *networkUsecase) WifiClients(ctx context.Context) ([]WifiClient, error) {
	out := []WifiClient{}
	if u.WifiWatch == nil || u.WifiRepo == nil {
		return out, nil
	}
	rows, err := u.IfRepo.List(ctx)
	if err != nil {
		return nil, err
	}
	byIface, err := u.wifiByCard(ctx)
	if err != nil {
		return nil, err
	}
	nets, err := u.addedNetworks(ctx)
	if err != nil {
		return nil, err
	}
	names := map[string]LANDevice{}
	if list, err := u.listDevices(ctx); err == nil {
		for _, d := range list.Devices {
			names[strings.ToLower(d.MAC)] = d
		}
	}
	for _, card := range homeCards(rows, byIface, u.lanConfig(ctx)) {
		on := map[string]string{card.row.IfName: card.cfg.SSID}
		order := []string{card.row.IfName}
		for _, n := range nets {
			if n.Enabled && n.On(card.cfg.Band) {
				name := system.ExtraIfName(card.row.ID, n.ID)
				on[name], order = n.SSID, append(order, name)
			}
		}
		for _, name := range order {
			for _, c := range u.WifiWatch.Clients(ctx, name) {
				v := WifiClient{MAC: c.MAC, Name: c.MAC, Network: on[name], Band: card.cfg.Band,
					Signal: system.SignalPercent(c.SignalDBm), SignalDBm: c.SignalDBm, Seconds: c.Seconds}
				if d, ok := names[strings.ToLower(c.MAC)]; ok {
					v.Name = displayName(d)
					if len(d.IPs) > 0 {
						v.IP = d.IPs[0]
					}
				}
				out = append(out, v)
			}
		}
	}
	slices.SortStableFunc(out, func(a, b WifiClient) int { return strings.Compare(a.Name, b.Name) })
	return out, nil
}
