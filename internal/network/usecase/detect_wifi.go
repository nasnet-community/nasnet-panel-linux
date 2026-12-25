package usecase

import (
	"context"
	"errors"
	"fmt"
	"os/exec"
	"strings"
	"time"

	"github.com/nasnet-community/nasnet-panel-linux/internal/network/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/network/system"
)

// SetupWifiNetwork is one network as the setup page lists it.
type SetupWifiNetwork struct {
	SSID         string `json:"ssid"`
	Signal       string `json:"signal"` // strong, ok or weak
	Secure       bool   `json:"secure"`
	StarlinkLike bool   `json:"starlink_like"`
}

// joinLife is how long a joined network is kept without an apply.
const joinLife = 15 * time.Minute

// Shortened in tests.
var (
	stationWait = 8 * time.Second
	joinMax     = 40 * time.Second
)

type wifiJoin struct {
	id     uint
	on     bool
	until  time.Time
	cancel context.CancelFunc
}

// leftWifi is what a join has to undo. The password is never in it.
type leftWifi struct {
	InterfaceID uint   `json:"interface_id"`
	SSID        string `json:"ssid"`
	// Keep leaves the password in place: a line uses the same network.
	Keep bool `json:"keep"`
	// StartedIWD means iwd wasn't running before.
	StartedIWD bool `json:"started_iwd"`
	// Down means the card was off before; IfName is what it is called now.
	Down   bool   `json:"down"`
	IfName string `json:"if_name"`
}

func signalWord(dbm int) string {
	switch {
	case dbm >= -60:
		return "strong"
	case dbm >= -72:
		return "ok"
	}
	return "weak"
}

// starlinkLike knows the two names Starlink's router ships with.
func starlinkLike(ssid string) bool {
	s := strings.ToLower(ssid)
	return strings.Contains(s, "starlink") || s == "stinky"
}

// setupRadio finds a card that can still be used to join a network.
func (u *networkUsecase) setupRadio(ctx context.Context, id uint) (*domain.NetworkInterface, error) {
	row, err := u.wifiRow(ctx, func(r domain.NetworkInterface) bool { return r.ID == id })
	if err != nil {
		return nil, err
	}
	if !row.Present {
		return nil, fmt.Errorf("%s is not plugged in", row.IfName)
	}
	if row.Role == domain.RoleLAN || row.Role == domain.RoleLANMember {
		return nil, fmt.Errorf("%s", describeWifiRoleError(row.IfName, string(row.Role)))
	}
	return row, nil
}

// ScanSetupWifi lists the networks around, on a card with no role yet.
func (u *networkUsecase) ScanSetupWifi(ctx context.Context, id uint) ([]SetupWifiNetwork, error) {
	row, err := u.setupRadio(ctx, id)
	if err != nil {
		return nil, err
	}
	nets, err := u.listen(ctx, *row)
	if err != nil {
		return nil, err
	}
	out, seen := []SetupWifiNetwork{}, map[string]bool{}
	for _, n := range nets {
		// Strongest first, so the rest of a mesh is the same network again
		if seen[n.SSID] {
			continue
		}
		seen[n.SSID] = true
		out = append(out, SetupWifiNetwork{SSID: n.SSID, Signal: signalWord(n.SignalDBm),
			Secure: n.Secure, StarlinkLike: starlinkLike(n.SSID)})
	}
	return out, nil
}

// JoinSetupWifi joins a network for trying it out. It returns once the card is
// on it, or with the reason it isn't; the line check then runs like on a cable.
func (u *networkUsecase) JoinSetupWifi(ctx context.Context, id uint, ssid, psk, peer string) (*DetectView, error) {
	if u.Station == nil {
		return nil, fmt.Errorf("no station support on this platform")
	}
	cfg := domain.WifiConfig{Mode: "station", SSID: ssid, PSK: psk, Band: string(system.Band2G)}
	if vs := domain.ValidateWifiConfig(cfg); domain.Rejected(vs) {
		return nil, fmt.Errorf("%s", vs[0].Message)
	}
	row, err := u.setupRadio(ctx, id)
	if err != nil {
		return nil, err
	}
	if row.Role != domain.RoleUnassigned && row.Role != "" {
		return nil, fmt.Errorf("%s is already used as a line", row.IfName)
	}
	// An iwd that runs without our limit is restarted, which cuts all it is on
	if you := u.peerPort(ctx, peer); you != "" {
		if mine, err := u.wifiRow(ctx, func(r domain.NetworkInterface) bool { return r.IfName == you }); err == nil {
			return nil, fmt.Errorf("this browser comes in over Wi-Fi (%s), so joining would cut it off; use a cable", mine.IfName)
		}
	}
	if u.liveAddr(ctx, row.IfName).IsValid() {
		return nil, fmt.Errorf("%s is already on a network", row.IfName)
	}

	d := &u.detect
	d.startMu.Lock()
	defer d.startMu.Unlock()
	unlock, err := u.detectGate(ctx)
	if err != nil {
		return nil, err
	}
	s, err := u.openSession(ctx)
	if err != nil {
		unlock()
		return nil, err
	}
	d.mu.Lock()
	if d.session != s {
		d.mu.Unlock()
		unlock()
		return nil, ErrDetectBusy
	}
	// Counted as work, so an apply that starts now waits for it to end
	s.work.Add(1)
	d.mu.Unlock()
	unlock()
	defer s.work.Done()
	if err := u.dropJoin(ctx, s); err != nil {
		return nil, err
	}

	jctx, cancel := context.WithTimeout(ctx, joinMax)
	defer cancel()
	stop := context.AfterFunc(s.ctx, cancel)
	defer stop()

	left := leftWifi{InterfaceID: id, SSID: ssid, IfName: row.IfName,
		Keep: u.lineUsesSSID(ctx, ssid), StartedIWD: !unitActive(ctx, "iwd")}
	if st, err := u.lines().Link(ctx, row.IfName); err == nil {
		left.Down = !st.Up
	}
	d.mu.Lock()
	s.join = &wifiJoin{id: id, cancel: cancel}
	d.mu.Unlock()
	if err := u.keepLeft(s, func(l *leftovers) { l.Wifi = &left }); err != nil {
		return nil, ErrDetectBusy
	}
	if err := u.associate(jctx, s, id, ssid, psk); err != nil {
		if s.ctx.Err() != nil {
			return nil, ErrDetectBusy // the stop clears up
		}
		_ = u.dropJoin(context.WithoutCancel(ctx), s)
		return nil, fmt.Errorf("could not join %q: %w", ssid, err)
	}

	ports, err := u.detectPorts(ctx, true)
	if err != nil {
		return nil, err
	}
	d.mu.Lock()
	s.join.on, s.join.until = true, time.Now().Add(joinLife)
	if d.checks == nil {
		d.checks = map[uint]portCheck{}
	}
	delete(d.checks, id)
	for _, p := range ports {
		if p.row.ID != id || s.ctx.Err() != nil {
			continue
		}
		if d.started.IsZero() {
			d.started = time.Now()
		}
		d.running++
		d.until = time.Now().Add(detectGuess)
		s.work.Add(1)
		go func() {
			defer s.work.Done()
			u.checkPort(s, p, false)
			u.detect.endRun(s)
		}()
	}
	d.mu.Unlock()
	return u.DetectState(ctx, peer)
}

// associate gives iwd the card and joins.
func (u *networkUsecase) associate(ctx context.Context, s *detectSession, id uint, ssid, psk string) error {
	name, err := u.lendCard(ctx, id)
	if err != nil {
		return err
	}
	if err := u.keepLeft(s, func(l *leftovers) { l.Wifi.IfName = name }); err != nil {
		return err
	}
	if err := u.hushPort(s, name, false, true); err != nil {
		return err
	}
	return u.Station.Connect(ctx, name, ssid, psk)
}

func pause(ctx context.Context, d time.Duration) error {
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-time.After(d):
		return nil
	}
}

// LeaveSetupWifi leaves the network a setup joined. Leaving twice is fine.
func (u *networkUsecase) LeaveSetupWifi(ctx context.Context) error {
	d := &u.detect
	d.mu.Lock()
	if d.session != nil && d.session.join != nil && !d.session.join.on {
		d.session.join.cancel() // still joining; no need to wait that out
	}
	d.mu.Unlock()
	d.startMu.Lock()
	defer d.startMu.Unlock()
	d.mu.Lock()
	s := d.session
	d.mu.Unlock()
	if s == nil {
		return nil
	}
	return u.dropJoin(ctx, s)
}

func (u *networkUsecase) dropJoin(ctx context.Context, s *detectSession) error {
	d := &u.detect
	d.mu.Lock()
	left := s.left.Wifi
	if s.join != nil {
		delete(d.checks, s.join.id)
	}
	s.join = nil
	d.mu.Unlock()
	if left == nil {
		return nil
	}
	if err := u.leaveWifi(ctx, *left); err != nil {
		return err
	}
	d.mu.Lock()
	port, hushed := s.left.Ports[left.IfName]
	d.mu.Unlock()
	if hushed {
		if err := u.restorePort(ctx, left.IfName, port); err != nil {
			return err
		}
	}
	err := u.keepLeft(s, func(l *leftovers) { l.Wifi = nil; delete(l.Ports, left.IfName) })
	if errors.Is(err, errSearchOver) {
		return nil
	}
	return err
}

func (u *networkUsecase) leaveWifi(ctx context.Context, w leftWifi) error {
	if u.Station == nil {
		return nil
	}
	var errs []error
	// Not on it any more is what we want, so an error here is no problem
	_ = u.Station.Disconnect(ctx, w.IfName)
	if w.Keep {
		errs = append(errs, u.rememberLine(ctx, w.SSID))
	} else {
		errs = append(errs, u.Station.Forget(ctx, w.IfName, w.SSID))
	}
	// An iwd that ran before without a limit isn't the panel's own
	if w.StartedIWD || system.IWDLimited(ctx, u.Paths) {
		errs = append(errs, u.takeCardsBack(ctx))
	}
	if _, err := u.lines().Link(ctx, w.IfName); err == nil && w.Down {
		errs = append(errs, u.lines().SetUp(ctx, w.IfName, false))
	}
	return errors.Join(errs...)
}

// takeCardsBack leaves iwd only the cards of the lines.
func (u *networkUsecase) takeCardsBack(ctx context.Context) error {
	rows, err := u.IfRepo.List(ctx)
	if err != nil {
		return err
	}
	byIface, err := u.wifiByCard(ctx)
	if err != nil {
		return err
	}
	_, err = system.LimitIWD(ctx, u.Paths, u.stationCards(rows, byIface, 0))
	return err
}

// rememberLine puts a line's own password back: trying its network with another
// one wrote over it.
func (u *networkUsecase) rememberLine(ctx context.Context, ssid string) error {
	cfgs, err := u.WifiRepo.List(ctx)
	if err != nil {
		return err
	}
	for _, c := range cfgs {
		if c.Mode == "station" && c.Enabled && c.SSID == ssid {
			return u.Station.Remember(ctx, ssid, c.PSK)
		}
	}
	return nil
}

// triedCard is the card the search has on a Wi-Fi, or is joining one with.
func (u *networkUsecase) triedCard() uint {
	u.detect.mu.Lock()
	defer u.detect.mu.Unlock()
	if u.detect.session == nil || u.detect.session.join == nil {
		return 0
	}
	return u.detect.session.join.id
}

// lineUsesSSID: a line on the same network needs its password after we leave.
func (u *networkUsecase) lineUsesSSID(ctx context.Context, ssid string) bool {
	if u.WifiRepo == nil {
		return false
	}
	cfgs, err := u.WifiRepo.List(ctx)
	if err != nil {
		return true // can't tell, so don't delete it
	}
	for _, c := range cfgs {
		if c.Mode == "station" && c.Enabled && c.SSID == ssid {
			return true
		}
	}
	return false
}

func unitActive(ctx context.Context, unit string) bool {
	return exec.CommandContext(ctx, "systemctl", "is-active", "--quiet", unit).Run() == nil
}
