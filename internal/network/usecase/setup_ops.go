package usecase

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/nasnet-community/nasnet-panel-linux/internal/network/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/network/repository"
	"github.com/nasnet-community/nasnet-panel-linux/internal/network/system"
	"gorm.io/gorm"
)

// stepError says which part of a setup broke. It reads like the error inside.
type stepError struct {
	step domain.SetupStepID
	err  error
}

func (e *stepError) Error() string { return e.err.Error() }
func (e *stepError) Unwrap() error { return e.err }

func atStep(step domain.SetupStepID, err error) error {
	if err == nil {
		return nil
	}
	return &stepError{step: step, err: err}
}

type stepDoneKey struct{}

// stepDone tells a running setup that one part works. Outside a setup nobody listens.
func stepDone(ctx context.Context, step domain.SetupStepID) {
	if f, ok := ctx.Value(stepDoneKey{}).(func(domain.SetupStepID)); ok {
		f(step)
	}
}

// hiddenError is an error with the passwords cut out of its text.
type hiddenError struct {
	text string
	err  error
}

func (e *hiddenError) Error() string { return e.text }
func (e *hiddenError) Unwrap() error { return e.err }

// secrets are what must never reach a log, a record or an event.
func (d *setupDraft) secrets() []string {
	out := []string{d.req.VPN.Text}
	if d.ap != nil {
		out = append(out, d.ap.PSK)
	}
	for _, l := range d.lines {
		if l.station != nil {
			out = append(out, l.station.PSK)
		}
	}
	if d.own != nil {
		out = append(out, d.own.PrivateKey, d.own.Peer.PresharedKey)
	}
	return out
}

func hideSecrets(err error, secrets []string) error {
	if err == nil {
		return nil
	}
	text := err.Error()
	for _, s := range secrets {
		if s = strings.TrimSpace(s); s != "" {
			text = strings.ReplaceAll(text, s, "***")
		}
	}
	if text == err.Error() {
		return err
	}
	return &hiddenError{text: text, err: err}
}

func (d *setupDraft) homeNames() string {
	names := make([]string, 0, len(d.home))
	for _, r := range d.home {
		names = append(names, portName(r))
	}
	if len(names) > 1 {
		return strings.Join(names[:len(names)-1], ", ") + " and " + names[len(names)-1]
	}
	return strings.Join(names, "")
}

func (d *setupDraft) vpnOp() string {
	switch {
	case d.vpnKeep && d.vpnView != nil:
		return fmt.Sprintf("Keep using %q", d.vpnView.Name)
	case d.vpnView != nil:
		return fmt.Sprintf("Turn on %q", d.vpnView.Name)
	}
	return "Get the NasNet VPN and turn it on"
}

// setupOps is the whole setup in order. Nothing is live until the files are
// written, so a step that fails before that only touched the database.
func (u *networkUsecase) setupOps(d *setupDraft) []system.Op {
	var ops []system.Op
	secrets := d.secrets()
	op := func(desc string, do func(context.Context) error) {
		ops = append(ops, system.Op{Desc: desc, Do: func(ctx context.Context) error {
			if err := ctx.Err(); err != nil {
				return err
			}
			return hideSecrets(do(ctx), secrets)
		}})
	}
	if !system.TakeoverDone(u.Paths) {
		for _, o := range system.TakeoverOps(u.Paths) {
			op(o.Desc, o.Do)
		}
	}

	op("Take the old jobs off the ports", func(ctx context.Context) error { return u.clearRoles(ctx, d) })
	for i := range d.lines {
		l := &d.lines[i]
		desc := fmt.Sprintf("Use %s for %s", portName(l.was), l.name)
		if l.station != nil {
			desc += fmt.Sprintf(", over the Wi-Fi %q", l.station.SSID)
		}
		op(desc, func(ctx context.Context) error { return atStep(l.step, u.saveLine(ctx, *l)) })
	}
	homeOp := "Leave this router without a home network"
	if d.lan.Enabled {
		homeOp = fmt.Sprintf("Make %s the home network at %s", d.homeNames(), d.lan.CIDR)
	}
	op(homeOp, func(ctx context.Context) error { return atStep(domain.StepHome, u.saveHome(ctx, d)) })
	if d.ap != nil {
		wifiOp := fmt.Sprintf("Turn on the home Wi-Fi %q", d.ap.SSID)
		if d.ap.BothBands {
			wifiOp += " on 2.4 and 5 GHz"
		}
		op(wifiOp, func(ctx context.Context) error {
			return atStep(domain.StepWifi, u.saveSetupWifi(ctx, d))
		})
	} else {
		op("Turn off the home Wi-Fi", func(ctx context.Context) error { return u.saveSetupWifi(ctx, d) })
	}
	op(d.vpnOp(), func(ctx context.Context) error { return atStep(domain.StepVPN, u.saveVPNWish(ctx, d)) })

	op("Write the new network settings", func(ctx context.Context) error {
		for _, l := range d.lines {
			if l.moved {
				if err := u.clearWANRoutes(ctx, l.row.IfName); err != nil {
					return atStep(l.step, err)
				}
			}
		}
		for _, r := range d.freed {
			if r.Role == domain.RoleWAN {
				if err := u.clearWANRoutes(ctx, r.IfName); err != nil {
					return err
				}
			}
		}
		// A line that becomes a home port must not keep its old way out either.
		for _, r := range d.home {
			if err := u.clearWANRoutes(ctx, r.IfName); err != nil {
				return atStep(domain.StepHome, err)
			}
		}
		return u.renderAll(ctx)
	})
	op("Switch to the new settings", func(ctx context.Context) error {
		if d.takesCardFromStation(d.apRow) || d.takesCardFromStation(d.apPair) {
			// iwd holds on to a card it joined with, and hostapd needs it free.
			if err := system.EnsureUnitActive(ctx, "iwd", false); err != nil {
				return atStep(domain.StepWifi, err)
			}
		}
		return u.Reconcile(ctx)
	})
	for i := range d.lines {
		if l := &d.lines[i]; l.station != nil {
			op(fmt.Sprintf("Join the Wi-Fi %q", l.station.SSID), func(ctx context.Context) error {
				// Not a reason to undo everything: it joins later by itself.
				if err := u.joinLine(ctx, l); err != nil {
					u.noteStep(l.step, fmt.Sprintf("Couldn't join the Wi-Fi %q yet.", l.station.SSID))
				}
				return ctx.Err()
			})
		}
	}
	for i := range d.lines {
		if l := &d.lines[i]; l.moved {
			op("Start "+l.name, func(ctx context.Context) error {
				reconfigure := u.reconfigureWAN
				if reconfigure == nil {
					reconfigure = system.ReconfigureWAN
				}
				return atStep(l.step, reconfigure(ctx, l.row.IfName))
			})
		}
	}
	op("Open the firewall for what this home uses", func(ctx context.Context) error {
		if u.Nft == nil {
			return nil
		}
		return u.reapplyFilterInput(ctx)
	})
	// Last, so the browser that started this can watch it to the end.
	if d.homeOnly() || d.lan.PanelHomeOnly {
		access := "Open the panel only from home"
		if !d.homeOnly() {
			access = "Open the panel from everywhere, there is no home network"
		}
		op(access, func(ctx context.Context) error {
			if err := u.LANRepo.SetPanelHomeOnly(ctx, d.homeOnly()); err != nil {
				return err
			}
			return u.reapplyPanelGuard(ctx)
		})
	}
	return ops
}

// clearRoles empties every port first: a singleton role can't have two holders,
// not even for a moment. The recovery port keeps its job.
func (u *networkUsecase) clearRoles(ctx context.Context, d *setupDraft) error {
	return u.IfRepo.DB().WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		for _, r := range d.rows {
			if _, used := d.used[r.ID]; !used && r.Role == domain.RoleMgmt {
				continue
			}
			if err := u.IfRepo.SetRoleTx(ctx, tx, r.ID, domain.RoleUnassigned, domain.SlotNone); err != nil {
				return err
			}
		}
		return nil
	})
}

func (u *networkUsecase) saveLine(ctx context.Context, l setupLine) error {
	err := u.IfRepo.DB().WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := u.IfRepo.SetRoleTx(ctx, tx, l.row.ID, l.row.Role, l.row.Slot); err != nil {
			return err
		}
		if err := repository.SaveWANIntent(ctx, tx, l.row); err != nil {
			return err
		}
		return tx.Model(&domain.NetworkInterface{}).Where("id = ?", l.row.ID).
			Updates(map[string]any{"label": l.row.Label, "force_state": "", "master_id": nil}).Error
	})
	if err != nil || l.station == nil {
		return err
	}
	cfg := *l.station
	return u.WifiRepo.Save(ctx, &cfg)
}

func (u *networkUsecase) saveHome(ctx context.Context, d *setupDraft) error {
	err := u.IfRepo.DB().WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		for _, r := range d.home {
			if err := u.IfRepo.SetRoleTx(ctx, tx, r.ID, r.Role, r.Slot); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		return err
	}
	lan := *d.lan
	return u.LANRepo.Save(ctx, &lan)
}

// saveSetupWifi leaves only the Wi-Fi of this setup on. One that isn't in it
// keeps its name and password for later.
func (u *networkUsecase) saveSetupWifi(ctx context.Context, d *setupDraft) error {
	station := map[uint]bool{}
	for _, l := range d.lines {
		station[l.row.ID] = l.station != nil
	}
	for i := range d.wifi {
		cfg := d.wifi[i]
		if !cfg.Enabled || station[cfg.InterfaceID] || (d.ap != nil && cfg.InterfaceID == d.ap.InterfaceID) {
			continue
		}
		cfg.Enabled, cfg.BothBands, cfg.FollowsID = false, false, 0
		if err := u.WifiRepo.Save(ctx, &cfg); err != nil {
			return err
		}
	}
	if d.ap == nil {
		return nil
	}
	p, err := u.planAP(ctx, *d.apRow, *d.ap)
	if err != nil {
		return err
	}
	if d.ap.BothBands && domain.Rejected(p.Verdicts) {
		// Some cards never open 5 GHz. One band beats undoing the whole setup.
		one := *d.ap
		one.BothBands = false
		if p, err = u.planAP(ctx, *d.apRow, one); err != nil {
			return err
		}
		if !domain.Rejected(p.Verdicts) {
			u.noteStep(domain.StepWifi, "Only one band works with these cards here.")
		}
	}
	for _, v := range p.Verdicts {
		if v.Level == domain.LevelReject {
			return errors.New(v.Message)
		}
	}
	return u.saveAP(ctx, p)
}

// takesCardFromStation: the home Wi-Fi moves to a card that wasn't running it.
func (d *setupDraft) takesCardFromStation(card *domain.NetworkInterface) bool {
	if card == nil {
		return false
	}
	was := d.wifiOf(card.ID)
	return was == nil || was.Mode != "ap" || !was.Enabled
}

// saveVPNWish stores what the VPN part wants. It comes on after the lines work,
// so a slow VPN never holds up the home network.
func (u *networkUsecase) saveVPNWish(ctx context.Context, d *setupDraft) error {
	if u.NasNetRepo == nil {
		return nil
	}
	u.nasnetMu.Lock()
	defer u.nasnetMu.Unlock()
	st, err := u.NasNetRepo.Get(ctx)
	if err != nil {
		return err
	}
	before, now := *st, time.Now()
	if d.req.VPN.Source == domain.VPNSourceNasNet {
		if d.vpnKeep {
			return nil
		}
		st.EnableWhenReady = true
		if d.vpnID == 0 && !st.Wanted {
			st.Wanted, st.Status, st.Reason, st.Failures, st.NextTryAt = true, domain.NasNetGetting, "", 0, &now
		}
	} else {
		st.EnableWhenReady = false
		if have, err := u.nasnetProfile(ctx); err == nil && have == nil && st.Wanted {
			st.Wanted, st.Status, st.Reason, st.NextTryAt = false, domain.NasNetNone, "", nil
		}
	}
	if *st == before {
		return nil
	}
	if err := u.NasNetRepo.Save(ctx, st); err != nil {
		return err
	}
	u.emitNasNet(&before, st)
	return nil
}

const (
	joinWait  = 25 * time.Second
	joinEvery = 3 * time.Second
)

// joinLine brings a line up over Wi-Fi. A card that just changed jobs has to
// look around before it sees anything.
func (u *networkUsecase) joinLine(ctx context.Context, l *setupLine) error {
	if u.Station == nil {
		return errors.New("no station support on this platform")
	}
	if err := system.EnsureUnitActive(ctx, "iwd", true); err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(ctx, joinWait)
	defer cancel()
	for {
		err := u.followRename(ctx, l)
		if err == nil {
			err = u.Station.Connect(ctx, l.row.IfName, l.station.SSID, l.station.PSK)
		}
		if err == nil {
			return nil
		}
		_ = u.Station.Scan(ctx, l.row.IfName)
		select {
		case <-ctx.Done():
			return err
		case <-time.After(joinEvery):
		}
	}
}

// followRename: iwd may give the card a new name when it starts, and every file
// and rule goes by the name.
func (u *networkUsecase) followRename(ctx context.Context, l *setupLine) error {
	if err := u.refreshInterfaces(ctx); err != nil {
		return err
	}
	rows, err := u.IfRepo.List(ctx)
	if err != nil {
		return err
	}
	for _, r := range rows {
		if r.ID != l.row.ID || r.IfName == l.row.IfName {
			continue
		}
		l.row.IfName = r.IfName
		if err := u.renderAll(ctx); err != nil {
			return err
		}
		return u.Reconcile(ctx)
	}
	return nil
}

// setupSnapshot adds what only a setup changes, so the timer can undo it alone.
func (u *networkUsecase) setupSnapshot(newProfile uint) func(context.Context, *system.Snapshot) error {
	return func(ctx context.Context, snap *system.Snapshot) error {
		rows, err := u.IfRepo.List(ctx)
		if err != nil {
			return err
		}
		byID := map[uint]domain.NetworkInterface{}
		for _, r := range rows {
			byID[r.ID] = r
		}
		for i := range snap.Interfaces {
			if r, ok := byID[snap.Interfaces[i].ID]; ok {
				label, force := r.Label, r.ForceState
				snap.Interfaces[i].Label, snap.Interfaces[i].ForceState = &label, &force
			}
		}
		if u.NasNetRepo != nil {
			st, err := u.NasNetRepo.Get(ctx)
			if err != nil {
				return err
			}
			was := *st
			snap.NasNetCaptured, snap.NasNet = true, &was
		}
		lan, err := u.LANRepo.Get(ctx)
		if err != nil {
			return err
		}
		snap.PanelHomeOnly = &lan.PanelHomeOnly
		if newProfile != 0 {
			snap.DropProfiles = []uint{newProfile}
		}
		return nil
	}
}

// storeOwnVPN keeps a pasted VPN, turned off. It goes on once a line works.
func (u *networkUsecase) storeOwnVPN(ctx context.Context, d *setupDraft) (uint, error) {
	blob, err := json.Marshal(d.own)
	if err != nil {
		return 0, errors.New("the VPN couldn't be stored")
	}
	p := &domain.VPNProfile{Name: d.ownName, Type: domain.VPNTypeWireGuard, Source: domain.VPNSourceOwn,
		Config: string(blob), Weight: 1}
	if err := u.VPNRepo.Create(ctx, p); err != nil {
		return 0, err
	}
	return p.ID, nil
}
