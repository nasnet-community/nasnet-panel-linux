package usecase

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/netip"
	"slices"
	"strings"
	"time"

	homevpn "github.com/nasnet-community/nasnet-panel-linux/internal/homevpn/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/network/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/network/system"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/logger"
)

var (
	errVPNServerLookup = errors.New("the VPN server's name couldn't be looked up")
	errPlanInTheWay    = errors.New("another change is waiting to be kept")
	errVPNNotWanted    = errors.New("the setup that wanted this VPN is gone")
)

// followVPN brings the setup's VPN up once a line can carry it. It never fails
// the setup: whatever goes wrong is tried again.
func (u *networkUsecase) followVPN(ctx context.Context, id string) {
	saved := u.savedSetupNow()
	run := saved.Run
	if run.VPN.Source == domain.VPNSourceNasNet {
		if u.NasNetRepo == nil {
			return
		}
		st, err := u.NasNetRepo.Get(ctx)
		if err != nil || !st.EnableWhenReady {
			u.vpnIsOn()
			return
		}
		u.waitForVPNLine(ctx)
		if p, err := u.nasnetProfile(ctx); err == nil && p == nil && ctx.Err() == nil {
			// After a failure the NasNet loop goes on, and turns it on when it comes.
			if _, err := u.ClaimNasNetVPNNow(ctx); err != nil {
				return
			}
		}
		if err := u.turnOnWaitingNasNet(ctx); err != nil {
			u.kickNasNet()
		}
		return
	}

	if saved.TurnOn == 0 {
		u.vpnIsOn()
		return
	}
	u.waitForVPNLine(ctx)
	times := u.setupTimes()
	wanted := func() bool { return u.setupStands(id) && u.savedSetupNow().TurnOn == saved.TurnOn }
	for ctx.Err() == nil && wanted() {
		err := u.turnOnVPN(ctx, saved.TurnOn, wanted)
		if errors.Is(err, errVPNNotWanted) {
			return
		}
		if err == nil || errors.Is(err, domain.ErrProfileNotFound) {
			u.setOwnVPNError("")
			u.changeSetup(id, func(s *savedSetup) { s.TurnOn = 0 })
			return
		}
		logger.GetLogger().WithError(err).Warn("[Setup] couldn't turn the VPN on yet")
		if errors.Is(err, errVPNServerLookup) {
			u.setOwnVPNError("The VPN server couldn't be found yet.")
		} else {
			u.setOwnVPNError("The VPN couldn't be turned on yet.")
		}
		select {
		case <-ctx.Done():
		case <-time.After(times.vpnRetry):
		}
	}
}

// vpnChosen forgets the VPN the setup still waits for: someone picked another by
// hand, and a late one would switch it off again.
func (u *networkUsecase) vpnChosen(ctx context.Context) {
	u.changeSetup(u.savedSetupNow().Run.ID, func(s *savedSetup) { s.TurnOn = 0 })
	u.setOwnVPNError("")
	if u.NasNetRepo == nil {
		return
	}
	ctx = context.WithoutCancel(ctx)
	u.nasnetMu.Lock()
	defer u.nasnetMu.Unlock()
	st, err := u.NasNetRepo.Get(ctx)
	if err == nil && st.EnableWhenReady {
		st.EnableWhenReady = false
		err = u.NasNetRepo.Save(ctx, st)
	}
	if err != nil {
		logger.GetLogger().WithError(err).Warn("[NasNet] couldn't note that another VPN was chosen")
	}
}

func (u *networkUsecase) setOwnVPNError(text string) {
	u.setup.mu.Lock()
	defer u.setup.mu.Unlock()
	u.setup.vpnError = text
}

func (u *networkUsecase) vpnIsOn() {
	u.setup.mu.Lock()
	defer u.setup.mu.Unlock()
	u.setup.vpnOnAt = time.Now()
}

// waitForVPNLine gives the line that carries the VPN time to come up. Asking
// over a dead one costs half a minute and proves nothing.
func (u *networkUsecase) waitForVPNLine(ctx context.Context) {
	times, began := u.setupTimes(), time.Now()
	for ctx.Err() == nil && time.Since(began) < times.lineGrace {
		uplinks, err := u.uplinks(ctx)
		healthy := u.healthyKeys(ctx)
		if err == nil && slices.ContainsFunc(vpnLinesOf(uplinks), func(up Uplink) bool {
			_, why := u.checkLine(ctx, up.Slot)
			// The claim only asks over lines the health loop has seen working.
			return why == "" && healthy[up.Key]
		}) {
			return
		}
		select {
		case <-ctx.Done():
		case <-time.After(times.check):
		}
	}
}

// turnOnWaitingNasNet turns the NasNet VPN on for a setup that asked for it.
func (u *networkUsecase) turnOnWaitingNasNet(ctx context.Context) error {
	if u.NasNetRepo == nil || u.VPNRepo == nil {
		return nil
	}
	st, err := u.NasNetRepo.Get(ctx)
	if err != nil || !st.EnableWhenReady {
		return err
	}
	p, err := u.nasnetProfile(ctx)
	if err != nil || p == nil {
		return err
	}
	wanted := func() bool {
		st, err := u.NasNetRepo.Get(ctx)
		return err == nil && st.EnableWhenReady
	}
	if err := u.turnOnVPN(ctx, p.ID, wanted); errors.Is(err, errVPNNotWanted) {
		return nil // undone, or another VPN was chosen
	} else if err != nil {
		logger.GetLogger().WithError(err).Warn("[NasNet] couldn't turn the VPN on yet")
		return err
	}
	u.nasnetMu.Lock()
	defer u.nasnetMu.Unlock()
	if st, err = u.NasNetRepo.Get(ctx); err != nil || !st.EnableWhenReady {
		return err
	}
	st.EnableWhenReady = false
	return u.NasNetRepo.Save(ctx, st)
}

// turnOnVPN makes one stored VPN the one this home uses. It is part of the
// setup's own change: the snapshot already covers it, so it arms nothing.
func (u *networkUsecase) turnOnVPN(ctx context.Context, id uint, wanted func() bool) error {
	p, err := u.VPNRepo.Get(ctx, id)
	if err != nil || p.Enabled {
		return err
	}
	cfg, err := decodeWGConfig(p)
	if err != nil {
		return err
	}
	if err := domain.ValidateWireGuardConfig(cfg); err != nil {
		return err
	}
	// Before the lock: a lookup over a dead line takes a while.
	if err := u.pinServer(ctx, cfg); err != nil {
		return fmt.Errorf("%w: %w", errVPNServerLookup, err)
	}

	if err := u.lockPlan(ctx); err != nil {
		return err
	}
	defer u.planMu.Unlock()
	unlock, err := system.TryNetworkLock(u.Paths)
	if err != nil {
		return err
	}
	defer unlock()
	// The timer may have undone the setup while we waited.
	u.settleSetup(ctx)
	if err := ctx.Err(); err != nil {
		return err
	}
	// The setup and the NasNet loop both get here; the second one is done.
	if p, err = u.VPNRepo.Get(ctx, id); err != nil || p.Enabled {
		return err
	}
	if !wanted() {
		return errVPNNotWanted
	}
	// Another change would undo this one too when it is undone, and never bring
	// it back.
	m, err := system.ReadMarker(u.Paths)
	if err != nil {
		return err
	}
	if m != nil && m.PlanID != u.savedSetupNow().Run.PlanID {
		return errPlanInTheWay
	}

	before, err := u.VPNRepo.Enabled(ctx)
	if err != nil {
		return err
	}
	// Past this point it is finished or put back, never left half done.
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 2*time.Minute)
	defer cancel()
	err = u.swapVPN(ctx, p, cfg, before)
	if err == nil {
		u.vpnIsOn()
		return nil
	}
	_ = u.VPNRepo.SetEnabled(ctx, id, false)
	for i := range before {
		_ = u.VPNRepo.SetEnabled(ctx, before[i].ID, true)
	}
	_ = u.renderAll(ctx)
	_ = u.Reconcile(ctx)
	return err
}

func (u *networkUsecase) swapVPN(ctx context.Context, p *domain.VPNProfile, cfg *domain.WireGuardConfig,
	before []domain.VPNProfile) error {

	if len(cfg.Endpoints) > 0 {
		u.saveServer(ctx, p.ID, cfg.Peer.Endpoint, cfg.PinnedEndpointIP)
	} else {
		blob, err := json.Marshal(cfg)
		if err != nil {
			return errors.New("the VPN couldn't be stored")
		}
		p.Config = string(blob)
		if err := u.VPNRepo.Update(ctx, p); err != nil {
			return err
		}
	}
	for i := range before {
		if err := u.VPNRepo.SetEnabled(ctx, before[i].ID, false); err != nil {
			return err
		}
	}
	if err := u.VPNRepo.SetEnabled(ctx, p.ID, true); err != nil {
		return err
	}
	if err := u.joinChain(ctx, p.ID, ""); err != nil {
		return err
	}
	if err := u.renderAll(ctx); err != nil {
		return err
	}
	return u.Reconcile(ctx)
}

// fillVPN reads how the VPN is doing right now.
func (u *networkUsecase) fillVPN(ctx context.Context, run *domain.SetupRun) {
	v := &run.VPN
	on := false
	for _, t := range u.vpnPoolNow(ctx).Tunnels {
		if sourceOf(t.Profile) != v.Source {
			continue
		}
		on = true
		if st, err := u.wg().Status(ctx, t.IfName); err == nil && st.Connected() {
			v.State = domain.SetupVPNConnected
		}
	}
	u.setup.mu.Lock()
	ownError, onAt, grace := u.setup.vpnError, u.setup.vpnOnAt, u.setup.times.orDefaults().vpnGrace
	u.setup.mu.Unlock()

	switch {
	case v.State == domain.SetupVPNConnected:
	case on:
		v.State = domain.SetupVPNConnecting
		if !onAt.IsZero() && time.Since(onAt) > grace {
			v.State, v.Error = domain.SetupVPNFailed, "The VPN server doesn't answer yet."
		}
	case v.Source == domain.VPNSourceNasNet:
		u.fillNasNet(ctx, v)
	case ownError != "":
		v.State, v.Error = domain.SetupVPNFailed, ownError
	default:
		v.State = domain.SetupVPNConnecting
	}

	setStep(run, domain.StepVPN, func(st *domain.SetupStep) {
		switch v.State {
		case domain.SetupVPNConnected:
			st.State, st.Detail = domain.StepOK, ""
		case domain.SetupVPNFailed:
			st.State, st.Detail = domain.StepFailed, v.Error
		case domain.SetupVPNGetting, domain.SetupVPNConnecting:
			st.State = domain.StepWorking
		}
	})
}

func (u *networkUsecase) fillNasNet(ctx context.Context, v *domain.SetupVPNState) {
	view, err := u.NasNetVPN(ctx)
	if err != nil {
		return
	}
	switch {
	case !view.Supported:
		v.State, v.Error = domain.SetupVPNFailed, view.Reason
	case view.Status == domain.NasNetGetting:
		v.State = domain.SetupVPNGetting
	case view.Status == domain.NasNetFailed:
		v.State, v.Error = domain.SetupVPNFailed, view.Reason
		if view.NextTryAt != nil {
			at := view.NextTryAt.Unix()
			v.NextTryUnix = &at
		}
	case view.Status == domain.NasNetReady:
		v.State = domain.SetupVPNConnecting
	}
}

// takeVPNServer checks what is asked of the VPN server for people away from home.
func (u *networkUsecase) takeVPNServer(ctx context.Context, d *setupDraft) error {
	facts := homevpn.Facts{
		HomeLine: d.req.Setup != domain.SetupStarlinkOnly,
		InIran:   func(a netip.Addr) bool { return u.IsDomesticAddr(ctx, a) },
	}
	if u.HomeVPNState != nil {
		now, err := u.HomeVPNState.Answers(ctx)
		if err != nil {
			return err
		}
		facts.Now, facts.NeedsLogin = now, u.HomeVPNState.NeedsLogin
	}
	ask := d.req.VPNServer
	d.verdicts = append(d.verdicts, domain.HomeVPNVerdicts(ask.Check(facts))...)

	on := facts.Now != nil && facts.Now.On
	switch {
	case on && u.HomeVPNState.Settled() && d.sameVPNServer(ask, facts.Now): // its job would only disturb it
	case ask != nil && (ask.On || on):
		d.vpnServer = ask
	case on && !facts.HomeLine:
		d.vpnServer = &domain.VPNServerRequest{On: false} // people couldn't get in anymore
	}
	return nil
}

// sameVPNServer is whether ask is what runs already. A login somebody just gave
// is news, and so is a name: the job adds that person.
func (d *setupDraft) sameVPNServer(ask, now *domain.VPNServerRequest) bool {
	if ask == nil || !ask.On || ask.Way != now.Way || strings.TrimSpace(ask.Person) != strings.TrimSpace(now.Person) ||
		!strings.EqualFold(ask.Host, now.Host) || !strings.EqualFold(ask.Site, now.Site) || (ask.Port != 0 && ask.Port != now.Port) {
		return false
	}
	if ask.Way == homevpn.WayPublicIP {
		return !d.otherHomeLine()
	}
	if ask.VPS == nil || now.VPS == nil || ask.VPS.LoginID != "" {
		return false
	}
	a, errA := netip.ParseAddr(ask.VPS.Address)
	b, errB := netip.ParseAddr(now.VPS.Address)
	return errA == nil && errB == nil && a.Unmap() == b.Unmap()
}

// otherHomeLine: the home internet comes in over another port or Wi-Fi, so
// probably from another modem, which knows nothing of the VPN server's port.
func (d *setupDraft) otherHomeLine() bool {
	for _, l := range d.lines {
		if l.step != domain.StepDomestic {
			continue
		}
		wifi := d.wifiOf(l.was.ID)
		return l.was.Role != domain.RoleWAN || l.was.Slot != l.row.Slot ||
			(l.station != nil && (wifi == nil || wifi.SSID != l.station.SSID))
	}
	return false
}

// setupWifiWith adds one card of the home Wi-Fi. Two cards with a name each are one
// Wi-Fi to the wizard, split across the bands.
func setupWifiWith(w *domain.SetupWifi, id uint, c domain.WifiConfig) *domain.SetupWifi {
	switch {
	case w == nil:
		w = &domain.SetupWifi{InterfaceID: id, SSID: c.SSID, BothBands: c.BothBands}
		if c.Band == "5g" {
			w.SSID5G = c.SSID // only for the second card, see below
		}
	case w.SSID5G != "" && c.Band != "5g":
		w.SSID, w.BothBands = c.SSID, true
	case w.SSID5G == "" && c.Band == "5g":
		w.SSID5G, w.BothBands = c.SSID, true
	}
	return w
}

// CurrentSetup is this router's setup as it is, for running it again.
func (u *networkUsecase) CurrentSetup(ctx context.Context) (*domain.SetupRequest, error) {
	rows, err := u.IfRepo.List(ctx)
	if err != nil {
		return nil, err
	}
	out := domain.SetupRequest{Setup: domain.SetupKindOf(rows),
		Home: domain.SetupHome{InterfaceIDs: []uint{}, CIDR: defaultHomeCIDR},
		VPN:  domain.SetupVPN{Source: domain.VPNSourceNasNet}}
	wifi := map[uint]domain.WifiConfig{}
	if u.WifiRepo != nil {
		cfgs, err := u.WifiRepo.List(ctx)
		if err != nil {
			return nil, err
		}
		for _, c := range cfgs {
			wifi[c.InterfaceID] = c
		}
	}

	line := func(r domain.NetworkInterface) *domain.SetupLine {
		cfg := r.WANConfig()
		l := &domain.SetupLine{InterfaceID: r.ID, Label: r.Label, WAN: &cfg}
		if c, ok := wifi[r.ID]; ok && isRadio(r) && c.Mode == "station" && c.SSID != "" {
			l.Join = &domain.SetupJoin{SSID: c.SSID}
		}
		return l
	}
	best := func(have *domain.NetworkInterface, r domain.NetworkInterface) *domain.NetworkInterface {
		if have != nil && uplinkIndexFor(have.Slot) <= uplinkIndexFor(r.Slot) {
			return have
		}
		return &r
	}
	var domestic, starlink *domain.NetworkInterface
	for _, r := range rows {
		switch {
		case r.Role == domain.RoleWAN && r.Slot.IsDomestic():
			domestic = best(domestic, r)
		case r.Role == domain.RoleWAN && r.Slot.IsSecondary():
			starlink = best(starlink, r)
		case r.Role == domain.RoleLAN || r.Role == domain.RoleLANMember:
			c, ok := wifi[r.ID]
			if !isRadio(r) {
				out.Home.InterfaceIDs = append(out.Home.InterfaceIDs, r.ID)
			} else if ok && c.Mode == "ap" && c.Enabled && c.FollowsID == 0 {
				out.Wifi = setupWifiWith(out.Wifi, r.ID, c)
			}
		}
	}
	if w := out.Wifi; w != nil && w.SSID5G == w.SSID {
		w.SSID5G = "" // one name on both bands isn't a split
	}
	if domestic != nil {
		out.Domestic = line(*domestic)
	}
	if starlink != nil {
		out.Starlink = line(*starlink)
	}
	if u.LANRepo != nil {
		if lan, err := u.LANRepo.Get(ctx); err == nil && lan.CIDR != "" {
			out.Home.CIDR, out.Home.DHCPLow, out.Home.DHCPHigh = lan.CIDR, lan.DHCPRangeLow, lan.DHCPRangeHigh
		}
	}
	if u.VPNRepo != nil {
		on, err := u.VPNRepo.Enabled(ctx)
		if err != nil {
			return nil, err
		}
		nasnet := slices.ContainsFunc(on, func(p domain.VPNProfile) bool { return sourceOf(&p) == domain.VPNSourceNasNet })
		if len(on) > 0 && !nasnet {
			out.VPN = domain.SetupVPN{Source: domain.VPNSourceOwn, Name: on[0].Name}
		}
	}
	if u.HomeVPNState != nil {
		if out.VPNServer, err = u.HomeVPNState.Answers(ctx); err != nil {
			return nil, err
		}
	}
	out = out.WithoutSecrets()
	return &out, nil
}
