package usecase

import (
	"context"
	"errors"
	"fmt"
	"net/netip"
	"sync"
	"time"

	homevpn "github.com/nasnet-community/nasnet-panel-linux/internal/homevpn/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/network/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/network/system"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/logger"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/netmark"
)

// The VPN server's line, the one people come in by. Its zero value is ready.
type homeVPNLine struct {
	// pass lets one work on the modems' ports at a time.
	pass sync.Mutex

	mu sync.Mutex
	// port is the one we want open on the modem, 0 for none.
	port uint16
	// door is what the firewall lets in while a check runs.
	door homeDoor
	// outside is the public address somebody learned last, of which line and when.
	outside netip.Addr
	on      string
	seenAt  time.Time
}

type homeDoor struct {
	key  string // the line's
	port int
}

var errNoHomeLine = errors.New("no home internet line is set up")

const (
	// How long an outside address counts as known. Longer than the watcher's
	// rounds: without a VPN server nobody looks, and it may be days old.
	homeOutsideFor = 15 * time.Minute
	// The modem's word is as good as asking now when it is this young.
	homeJustSaid = time.Minute
)

// homeUplink is the home internet line: the first domestic one, also while
// another stands in for it. A port on a modem can't move with every failure.
func homeUplink(uplinks []Uplink) (Uplink, bool) {
	var best Uplink
	for _, up := range uplinks {
		if up.Slot.IsDomestic() && (best.UplinkIndex == 0 || up.UplinkIndex < best.UplinkIndex) {
			best = up
		}
	}
	return best, best.UplinkIndex != 0
}

// setUpLine is a line with a role. It is used as it is.
func (u *networkUsecase) setUpLine(ctx context.Context, up Uplink) *openedLine {
	l := &openedLine{path: system.LinePath{IfName: up.IfName}, mark: netmark.PinMark(up.UplinkIndex), key: up.Key, keep: true}
	l.path.Gateway = u.liveGateway(ctx, up.IfName, up.Table)
	if !l.path.Gateway.IsValid() {
		// Its table may lead somewhere else while it is down
		if rows, err := u.IfRepo.GetByRole(ctx, domain.RoleWAN); err == nil {
			for _, r := range rows {
				if r.IfName == up.IfName {
					l.path.Gateway, _ = netip.ParseAddr(gatewayOf(r))
				}
			}
		}
	}
	addrs := u.addrsByIf(ctx)[up.IfName]
	self := addrFacing(l.path.Gateway, addrs)
	for _, a := range addrs {
		if a.Addr() == self {
			l.addr = a
			break
		}
	}
	for _, s := range []string{up.DNSServer, up.DNSServer2} {
		if a, err := netip.ParseAddr(s); err == nil {
			l.dns = append(l.dns, a)
		}
	}
	return l
}

// modemWAN is the line as the port mapper sees it. A set-up line keeps the
// mapper's own mark, the others have only the one they were opened with.
func (l *openedLine) modemWAN() system.PortMapWAN {
	wan := system.PortMapWAN{IfName: l.path.IfName, Gateway: l.path.Gateway, SelfIP: l.addr.Addr()}
	if !l.keep {
		wan.Mark = l.mark
	}
	return wan
}

func (u *networkUsecase) outsideOf(ctx context.Context, l *openedLine) netip.Addr {
	return u.lineAsker().PublicAddr(ctx, u.dialOver(l), u.lineDNS(l.dns, l.path.Gateway))
}

// useLines opens the home internet line, and the port to call from if there is
// one, for as long as do runs. out is nil when nobody can call from there.
func (u *networkUsecase) useLines(ctx context.Context, pick homevpn.LinePick, outside uint,
	do func(ctx context.Context, home, out *openedLine) error) error {
	ports, err := u.detectPorts(ctx, false)
	if err != nil {
		return err
	}
	var h, o *openedLine
	home, out := freePort(ports, pick.InterfaceID), freePort(ports, outside)
	if home == nil {
		up, err := u.pickUplink(ctx, ports, pick.InterfaceID)
		if err != nil {
			return err
		}
		if h = u.setUpLine(ctx, up); !h.addr.IsValid() {
			return fmt.Errorf("no address on %s", up.IfName)
		}
	}
	if home == nil && out == nil {
		// Nothing gets changed, so the lock only has to be free
		unlock, err := u.detectGate(ctx)
		if err != nil {
			return networkBusy(err)
		}
		unlock()
		return do(ctx, h, nil)
	}

	lctx, s, giveBack, err := u.borrowLines(ctx)
	if err != nil {
		return networkBusy(err)
	}
	defer giveBack()
	defer func() { u.closeLines(lctx, h, o) }()
	you := u.peerPort(lctx, pick.Peer)
	var herr, oerr error
	var wg sync.WaitGroup
	if home != nil {
		wg.Go(func() { h, herr = u.borrowPort(lctx, s, *home, home.row.IfName == you) })
	}
	if out != nil {
		wg.Go(func() { o, oerr = u.borrowPort(lctx, s, *out, out.row.IfName == you) })
	}
	wg.Wait()
	switch {
	case herr != nil:
		err = herr
	case oerr != nil:
		logger.GetLogger().WithError(oerr).Info("[Lines] no second line to call from")
		err = do(lctx, h, nil)
	default:
		err = do(lctx, h, o)
	}
	if err != nil && ctx.Err() == nil && lctx.Err() != nil {
		return homevpn.ErrNetworkBusy // an apply or a new look took the ports
	}
	return err
}

func freePort(ports []detectPort, id uint) *detectPort {
	for i, p := range ports {
		if id != 0 && p.row.ID == id && p.free() {
			return &ports[i]
		}
	}
	return nil
}

func (u *networkUsecase) pickUplink(ctx context.Context, ports []detectPort, id uint) (Uplink, error) {
	uplinks, err := u.uplinks(ctx)
	if err != nil {
		return Uplink{}, err
	}
	if up, ok := homeUplink(uplinks); ok && id == 0 {
		return up, nil
	}
	for _, p := range ports {
		for _, up := range uplinks {
			if id != 0 && p.row.ID == id && up.Key == p.row.Key {
				return up, nil
			}
		}
	}
	return Uplink{}, errNoHomeLine
}

func networkBusy(err error) error {
	if errors.Is(err, ErrDetectBusy) {
		return homevpn.ErrNetworkBusy
	}
	return err
}

// borrowPort wakes a port without a role and opens it on the table the look
// would use for it.
func (u *networkUsecase) borrowPort(ctx context.Context, s *detectSession, p detectPort, you bool) (*openedLine, error) {
	d := &u.detect
	name := p.row.IfName
	d.mu.Lock()
	slot, ok := s.slots[p.row.ID]
	if !ok {
		slot = len(s.slots)
		s.slots[p.row.ID] = slot
	}
	joined := d.joined(p.row.ID)
	d.mu.Unlock()
	if slot >= system.MaxLineSlots {
		return nil, fmt.Errorf("no table left for %s", name)
	}
	if !you && p.kind != kindWifi {
		if err := u.wakePort(s, name); err != nil {
			return nil, err
		}
	}
	st, ok := u.waitCable(ctx, name)
	switch {
	case !ok:
		return nil, fmt.Errorf("no cable in %s", name)
	case st.Enslaved && !joined:
		return nil, fmt.Errorf("%s is in use", name)
	}
	l, err := u.openLine(ctx, name, slot, st, you)
	switch {
	case ctx.Err() != nil:
		return l, ctx.Err()
	case err == nil && !l.addr.IsValid():
		err = fmt.Errorf("no address on %s", name)
	}
	return l, err
}

// OverHomeLine dials over the home internet line, set up or not.
func (u *networkUsecase) OverHomeLine(ctx context.Context, line homevpn.LinePick, do func(context.Context, homevpn.DialFunc) error) error {
	return u.useLines(ctx, line, 0, func(ctx context.Context, home, _ *openedLine) error {
		return do(ctx, homevpn.DialFunc(u.dialOver(home)))
	})
}

// HomeLine tells how the home internet line is. It never asks anybody outside,
// so Outside is empty unless somebody learned it a short while ago.
func (u *networkUsecase) HomeLine(ctx context.Context) (homevpn.LineStatus, error) {
	st, l, err := u.homeLine(ctx)
	if l != nil {
		st.Outside = u.knownOutside(l)
	}
	return st, err
}

// LookAtHomeLine is HomeLine for a caller who hands the address out: Outside is
// asked for now, and empty when nobody answers. It can take some seconds.
func (u *networkUsecase) LookAtHomeLine(ctx context.Context) (homevpn.LineStatus, error) {
	st, l, err := u.homeLine(ctx)
	switch {
	case l == nil:
	case publicV4(st.Address):
		st.Outside = st.Address
	case st.Up:
		st.Outside = u.outsideNow(ctx, l)
	}
	return st, err
}

// homeLine is all but the outside address. No line, no error: none is set up.
func (u *networkUsecase) homeLine(ctx context.Context) (homevpn.LineStatus, *openedLine, error) {
	uplinks, err := u.uplinks(ctx)
	if err != nil {
		return homevpn.LineStatus{}, nil, err
	}
	up, ok := homeUplink(uplinks)
	if !ok {
		return homevpn.LineStatus{}, nil, nil
	}
	l := u.setUpLine(ctx, up)
	st := homevpn.LineStatus{IfName: up.IfName, Address: l.addr.Addr(), Gateway: l.path.Gateway,
		VPNUp: u.poolConnectedNow(ctx)}
	if rows, err := u.IfRepo.GetByRole(ctx, domain.RoleWAN); err == nil {
		for _, r := range rows {
			if r.IfName == up.IfName {
				st.InterfaceID, st.Label = r.ID, r.Label
			}
		}
	}
	u.healthMu.Lock()
	now := u.ladders[up.IfName]
	u.healthMu.Unlock()
	// A line counts as up from the start, also when nothing answered yet
	_, answered := u.inetState(up.IfName).snapshot()
	st.Up = now.Internet == "up" && answered
	st.Unknown = !st.Up && (now.Internet == "up" || now.Verdict == "") // "" is still warming up
	return st, l, nil
}

// knownOutside is what the internet sees of a line, without asking anybody.
func (u *networkUsecase) knownOutside(l *openedLine) netip.Addr {
	if publicV4(l.addr.Addr()) {
		return l.addr.Addr()
	}
	if said := u.modemSaid(l, homeOutsideFor); said.IsValid() {
		return said
	}
	h := &u.homeVPN
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.on != l.key || time.Since(h.seenAt) >= homeOutsideFor {
		return netip.Addr{}
	}
	return h.outside
}

// outsideNow asks the modem first: it knows which address leads to its ports.
func (u *networkUsecase) outsideNow(ctx context.Context, l *openedLine) netip.Addr {
	now := u.modemSaid(l, homeJustSaid)
	if !now.IsValid() {
		now = u.modemSays(ctx, l)
	}
	if !now.IsValid() {
		now = u.outsideOf(ctx, l)
	}
	if now.IsValid() {
		u.keepOutside(l.key, now)
	}
	return now
}

// modemSaid is the public address a modem that holds a port named, if that
// isn't longer ago than age.
func (u *networkUsecase) modemSaid(l *openedLine, age time.Duration) netip.Addr {
	u.pmMu.Lock()
	defer u.pmMu.Unlock()
	st := u.pmState[l.key]
	if st == nil || st.wan.Gateway != l.path.Gateway || len(st.held) == 0 || time.Since(st.saidAt) >= age || !publicV4(st.outside) {
		return netip.Addr{}
	}
	return st.outside
}

func (u *networkUsecase) keepOutside(key string, a netip.Addr) {
	h := &u.homeVPN
	h.mu.Lock()
	defer h.mu.Unlock()
	h.on, h.outside, h.seenAt = key, a, time.Now()
}

// holdsAddr says if this router has an address itself: a call to it would never
// leave the house. Not knowing counts as yes.
func (u *networkUsecase) holdsAddr(ctx context.Context, a netip.Addr) bool {
	addrs, err := u.Backend.Addrs(ctx)
	if err != nil {
		return true
	}
	for _, own := range addrs {
		if p, err := netip.ParsePrefix(own.CIDR); err == nil && p.Addr() == a {
			return true
		}
	}
	return false
}

// openDoor lets the modem's answers through the firewall of a line that is set
// up, and with a port one test call too, until the returned func runs.
func (u *networkUsecase) openDoor(ctx context.Context, key string, port uint16) func() {
	set := func(ctx context.Context, d homeDoor) {
		u.homeVPN.mu.Lock()
		u.homeVPN.door = d
		u.homeVPN.mu.Unlock()
		if err := u.refreshDoor(ctx); err != nil {
			logger.GetLogger().WithError(err).Warn("[Lines] could not change the firewall for a check")
		}
	}
	set(ctx, homeDoor{key: key, port: int(port)})
	return func() {
		cctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 3*time.Second)
		defer cancel()
		set(cctx, homeDoor{})
	}
}

func (u *networkUsecase) refreshDoor(ctx context.Context) error {
	if lan := u.lanConfig(ctx); lan == nil || !lan.InputFirewall {
		return nil // nothing is closed
	}
	return u.reapplyFilterInput(ctx)
}

// homeDoors adds what the VPN server needs to the input firewall: the modem's
// answers about its one port, and the test call while a check runs.
func (u *networkUsecase) homeDoors(uplinks []Uplink, rules []domain.PortMapRule, asking []string) ([]domain.PortMapRule, []string) {
	h := &u.homeVPN
	h.mu.Lock()
	port, door := h.port, h.door
	h.mu.Unlock()
	home, _ := homeUplink(uplinks)
	for _, up := range uplinks {
		wanted := (port != 0 && up.Key == home.Key) || up.Key == door.key
		if wanted && !contains(asking, up.IfName) {
			asking = append(asking, up.IfName)
		}
	}
	if door.port != 0 {
		rules = append(rules, domain.PortMapRule{Proto: "tcp", Port: door.port, UplinkKey: door.key, Enabled: true})
	}
	return rules, asking
}
