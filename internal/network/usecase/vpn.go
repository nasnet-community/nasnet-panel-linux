package usecase

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/netip"
	"slices"
	"sort"
	"strings"
	"time"

	"github.com/nasnet-community/nasnet-panel-linux/internal/network/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/network/system"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/dohboot"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/events"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/netmark"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/nft"
)

// transportMark is the pin of the WAN this tunnel rides. Every uplink already
// has a lookup and a blackhole in the pin block, so the mark alone steers the
// handshake and nothing falls through to another WAN.
//
// No WAN dealt means none is assigned yet. Slot one's pin is still the answer:
// an unmarked handshake would take the domestic line, which is the leak this
// mark exists to stop.
func transportMark(up Uplink) uint32 {
	if up.UplinkIndex == 0 {
		return netmark.PinMark(uplinkIndexFor(domain.SlotSecondary))
	}
	return netmark.PinMark(up.UplinkIndex)
}

// StarlinkDishSubnet is the dish's own management address space, reachable
// through the kill switch because it is link-scoped and carries no payload.
const StarlinkDishSubnet = "192.168.100.0/24"

// reresolveInterval bounds how often a silent tunnel triggers a fresh lookup.
// Each one is a DoH request out the raw uplink, so it is not free.
const reresolveInterval = 60 * time.Second

// VPNProfileView is one stored profile with its payload decoded.
type VPNProfileView struct {
	ID       uint   `json:"id"`
	Name     string `json:"name"`
	Type     string `json:"type"`
	Enabled  bool   `json:"enabled"`
	Priority int    `json:"priority"`
	Weight   int    `json:"weight"`
	WGSlot   *int   `json:"wg_slot"`
	// Role is empty while it is off, and when the VPNs share the traffic.
	Role domain.VPNRole `json:"role,omitempty"`
	// NextRole is the one it gets when it is turned on.
	NextRole domain.VPNRole `json:"next_role,omitempty"`
	// Source is "nasnet" for the free VPN and "own" for everything else.
	Source string `json:"source"`
	// Server is the one in use out of Servers. Only a NasNet VPN has several.
	Server  string   `json:"server,omitempty"`
	Servers []string `json:"servers,omitempty"`
	// Config carries the private key as stored, but only of a VPN someone added.
	// NasNet's logins stay in here: nobody typed them, so nobody needs them.
	Config    domain.WireGuardConfig `json:"config"`
	PublicKey string                 `json:"public_key"`
	CreatedAt time.Time              `json:"created_at"`
	UpdatedAt time.Time              `json:"updated_at"`
	// Unreadable rows are still listed, so they can be deleted.
	Unreadable string `json:"unreadable,omitempty"`
}

// TunnelStatusView is one pool member's live state.
type TunnelStatusView struct {
	ProfileID uint   `json:"profile_id"`
	Name      string `json:"name"`
	IfName    string `json:"if_name"`
	// The operator's order, first is 0. Only the chain acts on it.
	Position         int    `json:"position"`
	Connected        bool   `json:"connected"`
	HandshakeAgeSecs *int64 `json:"handshake_age_seconds"`
	RxBytes          int64  `json:"rx_bytes"`
	TxBytes          int64  `json:"tx_bytes"`
	Endpoint         string `json:"endpoint,omitempty"`
	MTU              int    `json:"mtu"`
	KeepaliveSecs    int    `json:"keepalive_seconds"`
	LastError        string `json:"last_error,omitempty"`
	// InPool says whether this member is in the nexthop set right now.
	InPool bool `json:"in_pool"`
	// Via is the WAN this tunnel's transport rides.
	Via *TunnelVia `json:"via,omitempty"`
}

// TunnelVia names a tunnel's WAN, and says whether an operator chose it.
type TunnelVia struct {
	IfName string `json:"if_name"`
	Label  string `json:"label"`
	Key    string `json:"key"`
	Pinned bool   `json:"pinned"`
}

// VPNUplinkView is one line the pool can ride.
type VPNUplinkView struct {
	Slot   string `json:"slot"`
	IfName string `json:"if_name"`
	Label  string `json:"label"`
	Key    string `json:"key"`
	Up     bool   `json:"up"`
}

// VPNPoolStatusView is the pool, or the reason there isn't one.
type VPNPoolStatusView struct {
	Tunnels []TunnelStatusView `json:"tunnels"`
	// Uplinks separates "the WANs are down" from "the pool is down", which
	// need different things done about them.
	Uplinks []VPNUplinkView `json:"uplinks"`
	// KillSwitch is always true. Reported so the UI can state it rather than
	// offer it.
	KillSwitch bool `json:"kill_switch"`
	// Carrier is empty unless one tunnel carries at a time.
	Strategy PoolStrategy `json:"strategy"`
	Carrier  string       `json:"carrier,omitempty"`
}

// CreateVPNProfileRequest carries either something pasted or a filled-in form.
type CreateVPNProfileRequest struct {
	Name string `json:"name"`
	Type string `json:"type"`
	// Raw is a wireguard:// URI or the contents of a .conf file.
	Raw string `json:"raw"`
	// Config is the manual-entry path, used when Raw is empty.
	Config *domain.WireGuardConfig `json:"config"`
}

// tunnel is one enabled profile as the datapath sees it.
type tunnel struct {
	Profile *domain.VPNProfile
	Config  *domain.WireGuardConfig
	IfName  string
}

type vpnPool struct{ Tunnels []tunnel }

func (p vpnPool) Active() bool { return len(p.Tunnels) > 0 }

func (p vpnPool) IfNames() []string {
	out := make([]string, 0, len(p.Tunnels))
	for _, t := range p.Tunnels {
		out = append(out, t.IfName)
	}
	return out
}

func (p vpnPool) RouteState() VPNRouteState {
	return VPNRouteState{IfNames: p.IfNames(), Nets: p.privateNets()}
}

// privateNets are the private addresses that lead somewhere inside a VPN. None of
// them overlap, nft wants it so.
func (p vpnPool) privateNets() []string {
	var found []netip.Prefix
	add := func(s string) {
		n, err := netip.ParsePrefix(s)
		if ip, ipErr := netip.ParseAddr(s); err != nil && ipErr == nil {
			n, err = netip.PrefixFrom(ip, ip.BitLen()), nil
		}
		if err == nil && n.Addr().Is4() && n.Bits() >= 8 && n.Masked().Addr().IsPrivate() {
			found = append(found, n.Masked())
		}
	}
	for _, t := range p.Tunnels {
		add(t.Config.DNS)
		add(t.Config.Address)
		for _, s := range t.Config.Peer.AllowedIPs {
			add(s)
		}
	}
	slices.SortFunc(found, func(a, b netip.Prefix) int { return cmp.Or(a.Bits()-b.Bits(), a.Addr().Compare(b.Addr())) })
	var nets []netip.Prefix
	var out []string
	for _, n := range found {
		if !slices.ContainsFunc(nets, n.Overlaps) {
			nets, out = append(nets, n), append(out, n.String())
		}
	}
	return out
}

// vpnPoolNow reads the enabled set. Every failure answers "not in the pool":
// the wrong answer sends foreign traffic out the raw uplink, so it fails
// towards the blackhole rather than towards the leak.
//
// Callers that DELETE on the strength of the answer want vpnPoolRead instead —
// an unreadable pool looks identical to an empty one, and tearing every tunnel
// down because sqlite was busy is not failing safe.
func (u *networkUsecase) vpnPoolNow(ctx context.Context) vpnPool {
	pool, _ := u.vpnPoolRead(ctx)
	return pool
}

func (u *networkUsecase) vpnPoolRead(ctx context.Context) (vpnPool, error) {
	if u.VPNRepo == nil {
		return vpnPool{}, nil
	}
	rows, err := u.VPNRepo.Enabled(ctx)
	if err != nil {
		return vpnPool{}, fmt.Errorf("read the enabled profiles: %w", err)
	}
	var pool vpnPool
	for i := range rows {
		p := &rows[i]
		if p.WGSlot == nil {
			continue
		}
		cfg, err := decodeWGConfig(p)
		if err != nil {
			continue
		}
		pool.Tunnels = append(pool.Tunnels, tunnel{
			Profile: p, Config: cfg, IfName: system.WGLinkNameFor(*p.WGSlot),
		})
	}
	// Slot order, not tier order: an oif rule's pref is its position in this
	// list, so sorting by priority would move the rules every time someone
	// edits a tier — without anything reinstalling them.
	sort.Slice(pool.Tunnels, func(i, j int) bool {
		return *pool.Tunnels[i].Profile.WGSlot < *pool.Tunnels[j].Profile.WGSlot
	})
	return pool, nil
}

func decodeWGConfig(p *domain.VPNProfile) (*domain.WireGuardConfig, error) {
	var cfg domain.WireGuardConfig
	if err := json.Unmarshal([]byte(p.Config), &cfg); err != nil {
		return nil, fmt.Errorf("profile %q has an unreadable config: %w", p.Name, err)
	}
	return &cfg, nil
}

func (u *networkUsecase) wg() system.WGDevice {
	if u.WG != nil {
		return u.WG
	}
	return system.NewWGDevice()
}

func (u *networkUsecase) doh(ctx context.Context) dohboot.Resolver {
	if u.DoH != nil {
		return u.DoH
	}
	uplinks, _ := u.uplinks(ctx)
	return bootstrapResolver(uplinks)
}

// ---------------------------------------------------------------- CRUD

func (u *networkUsecase) ListVPNProfiles(ctx context.Context) ([]VPNProfileView, error) {
	if u.VPNRepo == nil {
		return nil, errors.New("no VPN storage configured")
	}
	rows, err := u.VPNRepo.List(ctx)
	if err != nil {
		return nil, err
	}
	out := make([]VPNProfileView, 0, len(rows))
	roles := u.vpnRolesOf(rows)
	for i := range rows {
		v, err := profileView(&rows[i])
		if err != nil {
			// One bad row must not hide the rest.
			r := rows[i]
			out = append(out, VPNProfileView{
				ID: r.ID, Name: r.Name, Type: r.Type, Enabled: r.Enabled,
				Priority: r.Priority, Weight: r.Weight, WGSlot: r.WGSlot, Source: sourceOf(&r),
				CreatedAt: r.CreatedAt, UpdatedAt: r.UpdatedAt,
				Unreadable: err.Error(),
			})
		} else {
			out = append(out, *v)
		}
		if v := &out[i]; v.Enabled {
			v.Role = roles[v.ID]
		} else {
			v.NextRole = roles[v.ID]
		}
	}
	return out, nil
}

func profileView(p *domain.VPNProfile) (*VPNProfileView, error) {
	cfg, err := decodeWGConfig(p)
	if err != nil {
		return nil, err
	}
	v := &VPNProfileView{
		ID: p.ID, Name: p.Name, Type: p.Type, Enabled: p.Enabled,
		Priority: p.Priority, Weight: p.Weight, WGSlot: p.WGSlot, Source: sourceOf(p),
		Config: *cfg, CreatedAt: p.CreatedAt, UpdatedAt: p.UpdatedAt,
	}
	v.Server, v.Servers = serversOf(cfg)
	// Derived, never stored: the operator pastes a private key and needs the
	// public half to give their server.
	if pub, err := domain.WGPublicKeyOf(cfg.PrivateKey); err == nil {
		v.PublicKey = pub
	}
	v.Config.Logins = nil
	if v.Source == domain.VPNSourceNasNet {
		v.Config.PrivateKey, v.Config.Peer.PresharedKey = "", ""
	}
	return v, nil
}

func sourceOf(p *domain.VPNProfile) string {
	if p.Source == "" {
		return domain.VPNSourceOwn
	}
	return p.Source
}

// ParseVPNInput turns pasted text into a config without storing anything, so
// the UI can show what it understood before the operator commits.
func (u *networkUsecase) ParseVPNInput(_ context.Context, raw string) (*domain.WireGuardConfig, []domain.Verdict, error) {
	cfg, err := domain.ParseWireGuardConfig(raw)
	if err != nil {
		return nil, nil, err
	}
	if err := domain.ValidateWireGuardConfig(&cfg); err != nil {
		return nil, nil, err
	}
	return &cfg, vpnConfigVerdicts(&cfg), nil
}

func (u *networkUsecase) GenerateVPNKeypair() (priv, pub string, err error) {
	return domain.GenerateWGKeypair()
}

func (u *networkUsecase) CreateVPNProfile(ctx context.Context, req CreateVPNProfileRequest) (*VPNProfileView, error) {
	if u.VPNRepo == nil {
		return nil, errors.New("no VPN storage configured")
	}
	cfg, err := configFromRequest(req)
	if err != nil {
		return nil, err
	}
	name := strings.TrimSpace(req.Name)
	if name == "" {
		name = strings.TrimSpace(cfg.SuggestedName)
	}
	if name == "" {
		return nil, fmt.Errorf("%w: the profile needs a name", ErrValidationFailed)
	}
	cfg.SuggestedName = ""

	blob, err := json.Marshal(cfg)
	if err != nil {
		return nil, err
	}
	p := &domain.VPNProfile{Name: name, Type: domain.VPNTypeWireGuard, Source: domain.VPNSourceOwn,
		Config: string(blob), Weight: 1}
	if err := u.VPNRepo.Create(ctx, p); err != nil {
		return nil, err
	}
	return profileView(p)
}

// UpdateVPNProfile stores a new name or config. A new config for one that is on
// moves traffic, so that rides the apply pipeline and can be undone.
func (u *networkUsecase) UpdateVPNProfile(ctx context.Context, id uint, req CreateVPNProfileRequest) (
	*VPNProfileView, []domain.Verdict, *ApplyView, error) {

	if u.VPNRepo == nil {
		return nil, nil, nil, errors.New("no VPN storage configured")
	}
	stored, err := u.VPNRepo.Get(ctx, id)
	if err != nil {
		return nil, nil, nil, err
	}
	if stored.Source == domain.VPNSourceNasNet {
		v, err := u.renameNasNetProfile(ctx, id, req)
		return v, nil, nil, err
	}

	name := strings.TrimSpace(req.Name)
	onlyName := name != "" && strings.TrimSpace(req.Raw) == "" && req.Config == nil
	if name != "" {
		stored.Name = name
	}
	var cfg *domain.WireGuardConfig
	if !onlyName {
		if cfg, err = configFromRequest(req); err != nil {
			return nil, nil, nil, err
		}
		// A form sends the old address back, and the server may be another one now.
		cfg.SuggestedName, cfg.PinnedEndpointIP = "", ""
		old, err := decodeWGConfig(stored)
		onlyName = err == nil && sameVPNConfig(old, cfg)
	}
	if onlyName {
		if err := u.VPNRepo.Rename(ctx, id, stored.Name); err != nil {
			return nil, nil, nil, err
		}
		v, err := profileView(stored)
		return v, nil, nil, err
	}

	if stored.Enabled {
		return u.changeVPNInUse(ctx, stored, cfg)
	}
	blob, err := json.Marshal(cfg)
	if err != nil {
		return nil, nil, nil, err
	}
	stored.Config = string(blob)
	if err := u.VPNRepo.Update(ctx, stored); err != nil {
		return nil, nil, nil, err
	}
	u.eraseDue.Store(true) // the old keys are still in the -wal file
	v, err := profileView(stored)
	return v, nil, nil, err
}

// sameVPNConfig ignores what the panel adds by itself.
func sameVPNConfig(a, b *domain.WireGuardConfig) bool {
	bare := func(c domain.WireGuardConfig) string {
		c.PinnedEndpointIP, c.Notices, c.SuggestedName = "", nil, ""
		blob, _ := json.Marshal(c)
		return string(blob)
	}
	return bare(*a) == bare(*b)
}

func (u *networkUsecase) changeVPNInUse(ctx context.Context, p *domain.VPNProfile, cfg *domain.WireGuardConfig) (
	*VPNProfileView, []domain.Verdict, *ApplyView, error) {

	enabled, err := u.VPNRepo.Enabled(ctx)
	if err != nil {
		return nil, nil, nil, err
	}
	others := slices.DeleteFunc(enabled, func(o domain.VPNProfile) bool { return o.ID == p.ID })
	verdicts := poolVerdicts(cfg, others)
	if !domain.Rejected(verdicts) {
		if err := u.pinServer(ctx, cfg); err != nil {
			verdicts = append(verdicts, unresolvedVerdict(cfg, err))
		}
	}
	if domain.Rejected(verdicts) {
		return nil, verdicts, nil, nil
	}
	blob, err := json.Marshal(cfg)
	if err != nil {
		return nil, nil, nil, err
	}
	p.Config = string(blob)
	plan := system.Plan{Ops: append([]system.Op{{
		Desc: fmt.Sprintf("store the new config of %q", p.Name),
		Do:   func(ctx context.Context) error { return u.VPNRepo.Update(ctx, p) },
	}}, u.refreshPoolOps()...)}
	view, err := u.runVPNPlan(ctx, plan)
	if err != nil {
		return nil, verdicts, nil, err
	}
	v, err := profileView(p)
	return v, verdicts, view, err
}

// refreshPoolOps bring the tunnels, the files and the routes in line with what is
// stored now.
func (u *networkUsecase) refreshPoolOps() []system.Op {
	return []system.Op{
		{Desc: "make the tunnel interfaces match", Do: u.applyVPNDevices},
		{Desc: "render the uplink units and the routing table names", Do: u.renderAll},
		{Desc: "route the foreign group into what is on, or blackhole it", Do: u.Reconcile},
	}
}

// DeleteVPNProfile answers with a change to keep when the VPN was on.
func (u *networkUsecase) DeleteVPNProfile(ctx context.Context, id uint) (*ApplyView, error) {
	if u.VPNRepo == nil {
		return nil, errors.New("no VPN storage configured")
	}
	p, err := u.VPNRepo.Get(ctx, id)
	if err != nil {
		return nil, err
	}
	if !p.Enabled {
		// Off, but only until an undo turns it on again
		if err := u.noChangeWaiting(); err != nil {
			return nil, err
		}
		if err := u.dropVPN(ctx, p); err != nil {
			return nil, err
		}
		u.eraseDue.Store(true)
		u.eraseDeletedVPNs(ctx)
		return nil, nil
	}
	plan := system.Plan{Ops: append([]system.Op{{
		Desc: fmt.Sprintf("turn %q off and delete it", p.Name),
		Do: func(ctx context.Context) error {
			if err := u.VPNRepo.SetEnabled(ctx, p.ID, false); err != nil {
				return err
			}
			return u.dropVPN(ctx, p)
		},
	}}, u.refreshPoolOps()...)}
	if p.Source == domain.VPNSourceNasNet && u.NasNetRepo != nil {
		plan.Snapshot = func(ctx context.Context, snap *system.Snapshot) (err error) {
			snap.NasNet, err = u.NasNetRepo.Get(ctx)
			snap.NasNetCaptured = err == nil
			return err
		}
	}
	return u.runVPNPlan(ctx, plan)
}

func (u *networkUsecase) dropVPN(ctx context.Context, p *domain.VPNProfile) error {
	// Held across both, or a claim in flight stores the profile again.
	u.nasnetMu.Lock()
	defer u.nasnetMu.Unlock()
	if err := u.VPNRepo.Delete(ctx, p.ID); err != nil {
		return err
	}
	if p.Source == domain.VPNSourceNasNet {
		return u.forgetNasNet(ctx)
	}
	return nil
}

// ResetVPNTraffic starts the total of one VPN again. Only the number people see:
// the hours behind the dashboard stay.
func (u *networkUsecase) ResetVPNTraffic(ctx context.Context, id uint) error {
	if u.VPNRepo == nil || u.traffic == nil {
		return errors.New("no VPN storage configured")
	}
	p, err := u.VPNRepo.Get(ctx, id)
	if err != nil {
		return err
	}
	ifName := ""
	if p.WGSlot != nil {
		ifName = system.WGLinkNameFor(*p.WGSlot)
	}
	return u.traffic.resetTotal(ctx, vpnOwner(tunnel{Profile: p}), ifName, time.Now(), func() map[string]system.LinkStat {
		links, _ := u.flowSource().LinkStats(ctx)
		return links
	})
}

func configFromRequest(req CreateVPNProfileRequest) (*domain.WireGuardConfig, error) {
	var cfg domain.WireGuardConfig
	switch {
	case strings.TrimSpace(req.Raw) != "":
		parsed, err := domain.ParseWireGuardConfig(req.Raw)
		if err != nil {
			return nil, err
		}
		cfg = parsed
	case req.Config != nil:
		cfg = *req.Config
		// Servers come from NasNet, never from a form.
		cfg.Endpoints, cfg.Logins = nil, nil
	default:
		return nil, fmt.Errorf("%w: nothing to import", ErrValidationFailed)
	}
	if err := domain.ValidateWireGuardConfig(&cfg); err != nil {
		return nil, fmt.Errorf("%w: %v", ErrValidationFailed, err)
	}
	return &cfg, nil
}

// ---------------------------------------------------------------- verdicts

// vpnConfigVerdicts reports what is legal but surprising about a config.
func vpnConfigVerdicts(cfg *domain.WireGuardConfig) []domain.Verdict {
	vs := []domain.Verdict{}
	if !domain.CoversDefaultRoute(cfg.Peer.AllowedIPs) {
		vs = append(vs, domain.Verdict{
			Rule:  "V32",
			Level: domain.LevelWarn,
			Message: fmt.Sprintf("This VPN only carries %s. It cannot join the pool: "+
				"a member has to carry everything (0.0.0.0/0).",
				strings.Join(cfg.Peer.AllowedIPs, ", ")),
		})
	}
	return vs
}

// ---------------------------------------------------------------- pool membership

// Same inner IP is a collision whatever the mask says, so compare addresses.
func sameTunnelIP(a, b string) bool {
	pa, errA := netip.ParsePrefix(a)
	pb, errB := netip.ParsePrefix(b)
	if errA != nil || errB != nil {
		return a == b
	}
	return pa.Addr() == pb.Addr()
}

// sharedTunnelIP is an address both would have, now or after one of them moved
// to its next server.
func sharedTunnelIP(a, b *domain.WireGuardConfig) string {
	for _, x := range a.Addresses() {
		for _, y := range b.Addresses() {
			if sameTunnelIP(x, y) {
				return x
			}
		}
	}
	return ""
}

// EnableVPNProfile adds a VPN to the ones that are on. An empty role gives it the
// place it had before, or the last one.
func (u *networkUsecase) EnableVPNProfile(ctx context.Context, id uint, role domain.VPNRole) ([]domain.Verdict, *ApplyView, error) {
	if _, ok := role.Place(); !ok && role != "" {
		return nil, nil, fmt.Errorf("%w: %q is not a role", ErrValidationFailed, role)
	}
	return u.putVPNOn(ctx, id, false, role)
}

// UseVPNProfile makes this the only VPN that is on, in one change: configs of
// one provider often share an address, so they can never be on together.
func (u *networkUsecase) UseVPNProfile(ctx context.Context, id uint) ([]domain.Verdict, *ApplyView, error) {
	return u.putVPNOn(ctx, id, true, "")
}

// poolVerdicts says what keeps cfg from being on together with others.
func poolVerdicts(cfg *domain.WireGuardConfig, others []domain.VPNProfile) []domain.Verdict {
	verdicts := []domain.Verdict{}
	// Members carry the default route; anything narrower silently blackholes
	// most of the LAN's foreign traffic.
	if !domain.CoversDefaultRoute(cfg.Peer.AllowedIPs) {
		verdicts = append(verdicts, domain.Verdict{Rule: "V32", Level: domain.LevelReject,
			Message: fmt.Sprintf("This VPN only carries %s. A pool member has to carry "+
				"everything (0.0.0.0/0).", strings.Join(cfg.Peer.AllowedIPs, ", "))})
	}
	if len(others) >= domain.MaxEnabledProfiles {
		verdicts = append(verdicts, domain.Verdict{Rule: "V37", Level: domain.LevelReject,
			Message: "All 8 tunnel slots are in use. Turn one off first."})
	}
	for i := range others {
		other, err := decodeWGConfig(&others[i])
		if err != nil {
			continue
		}
		if cfg.ListenPort != 0 && cfg.ListenPort == other.ListenPort {
			verdicts = append(verdicts, domain.Verdict{Rule: "V35", Level: domain.LevelReject,
				Message: fmt.Sprintf("%q already listens on port %d.", others[i].Name, cfg.ListenPort)})
		}
		if addr := sharedTunnelIP(cfg, other); addr != "" {
			verdicts = append(verdicts, domain.Verdict{Rule: "V36", Level: domain.LevelReject,
				Message: fmt.Sprintf("%q already uses the tunnel address %s.", others[i].Name, addr)})
		}
	}
	return verdicts
}

func unresolvedVerdict(cfg *domain.WireGuardConfig, err error) domain.Verdict {
	return domain.Verdict{Rule: "V34", Level: domain.LevelReject,
		Message: fmt.Sprintf("The endpoint %q could not be resolved: %v", hostOfEndpoint(cfg.Peer.Endpoint), err)}
}

func (u *networkUsecase) putVPNOn(ctx context.Context, id uint, alone bool, role domain.VPNRole) ([]domain.Verdict, *ApplyView, error) {
	if u.VPNRepo == nil {
		return nil, nil, errors.New("no VPN storage configured")
	}
	profile, err := u.VPNRepo.Get(ctx, id)
	if err != nil {
		return nil, nil, err
	}
	enabled, err := u.VPNRepo.Enabled(ctx)
	if err != nil {
		return nil, nil, err
	}
	if profile.Enabled && (!alone || len(enabled) == 1) {
		return []domain.Verdict{}, nil, nil
	}
	if alone {
		enabled = nil // they go off in the same change, so none is in the way
	}
	cfg, err := decodeWGConfig(profile)
	if err != nil {
		return nil, nil, err
	}
	if err := domain.ValidateWireGuardConfig(cfg); err != nil {
		return nil, nil, fmt.Errorf("%w: %v", ErrValidationFailed, err)
	}

	verdicts := poolVerdicts(cfg, enabled)
	if domain.Rejected(verdicts) {
		return verdicts, nil, nil
	}

	uplinks, err := u.uplinks(ctx)
	if err != nil {
		return nil, nil, err
	}
	if len(vpnLinesOf(uplinks)) == 0 {
		// Provisioning before the dish arrives is a real workflow, and the kill
		// switch already covers every state in between.
		verdicts = append(verdicts, domain.Verdict{Rule: "V33", Level: domain.LevelWarn,
			Message: "No secondary uplink is assigned yet, so the tunnel has nothing to " +
				"run over. It will connect on its own once one appears."})
	}

	// Resolve now, so the tunnel can come up later without a resolver — the
	// foreign one lives inside the pool.
	// One that is on has its server already, and a lookup could only fail.
	if !profile.Enabled {
		if err := u.pinServer(ctx, cfg); err != nil {
			return append(verdicts, unresolvedVerdict(cfg, err)), nil, nil
		}
	}

	blob, err := json.Marshal(cfg)
	if err != nil {
		return nil, nil, err
	}
	profile.Config = string(blob)

	desc := fmt.Sprintf("add %q to the VPN pool", profile.Name)
	if alone {
		desc = fmt.Sprintf("use %q and turn every other VPN off", profile.Name)
	}
	plan := system.Plan{VPNChosen: true}
	plan.Ops = append(plan.Ops,
		system.Op{
			Desc: desc,
			Do: func(ctx context.Context) error {
				if alone {
					if err := u.turnOffOthers(ctx, profile.ID); err != nil {
						return err
					}
				}
				if len(cfg.Endpoints) > 0 {
					u.saveServer(ctx, profile.ID, cfg.Peer.Endpoint, cfg.PinnedEndpointIP)
				} else if err := u.VPNRepo.Update(ctx, profile); err != nil {
					return err
				}
				if err := u.VPNRepo.SetEnabled(ctx, profile.ID, true); err != nil {
					return err
				}
				// At position 0 it would take the traffic off the first one.
				return u.joinChain(ctx, profile.ID, role)
			},
		},
		system.Op{
			Desc: "bring the pool's tunnel interfaces up",
			Do:   func(ctx context.Context) error { return u.applyVPNDevices(ctx) },
		},
		system.Op{
			// The tunnels' resolver lines and table names live in rendered files,
			// so they have to be rewritten here or resolved keeps querying out
			// the raw uplink.
			Desc: "render the uplink units and the routing table names",
			Do:   func(ctx context.Context) error { return u.renderAll(ctx) },
		},
		system.Op{
			Desc: "route the foreign group into the pool and arm the kill switch",
			Do:   func(ctx context.Context) error { return u.Reconcile(ctx) },
		},
	)

	view, err := u.runVPNPlan(ctx, plan)
	if err != nil {
		return verdicts, nil, err
	}
	return verdicts, view, nil
}

func (u *networkUsecase) turnOffOthers(ctx context.Context, id uint) error {
	on, err := u.VPNRepo.Enabled(ctx)
	if err != nil {
		return err
	}
	for i := range on {
		if on[i].ID == id {
			continue
		}
		if err := u.VPNRepo.SetEnabled(ctx, on[i].ID, false); err != nil {
			return err
		}
	}
	return nil
}

func (u *networkUsecase) DisableVPNProfile(ctx context.Context, id uint) ([]domain.Verdict, *ApplyView, error) {
	if u.VPNRepo == nil {
		return nil, nil, errors.New("no VPN storage configured")
	}
	profile, err := u.VPNRepo.Get(ctx, id)
	if err != nil {
		return nil, nil, err
	}
	if !profile.Enabled {
		return []domain.Verdict{}, nil, nil
	}

	var plan system.Plan
	plan.Ops = append(plan.Ops,
		system.Op{
			Desc: fmt.Sprintf("remove %q from the VPN pool", profile.Name),
			Do:   func(ctx context.Context) error { return u.VPNRepo.SetEnabled(ctx, profile.ID, false) },
		},
		system.Op{
			Desc: "take the member's tunnel interface down",
			Do:   func(ctx context.Context) error { return u.applyVPNDevices(ctx) },
		},
		system.Op{
			Desc: "render the uplink units and the routing table names",
			Do:   func(ctx context.Context) error { return u.renderAll(ctx) },
		},
		system.Op{
			Desc: "reroute the pool, or blackhole the foreign group if it is now empty",
			Do:   func(ctx context.Context) error { return u.Reconcile(ctx) },
		},
	)

	view, err := u.runVPNPlan(ctx, plan)
	if err != nil {
		return nil, nil, err
	}
	return []domain.Verdict{}, view, nil
}

// SetVPNProfileRole is instant: redistribution can't strand the box, so it
// skips the dead-man.
func (u *networkUsecase) SetVPNProfileRole(ctx context.Context, id uint, priority, weight int) error {
	if u.VPNRepo == nil {
		return errors.New("no VPN storage configured")
	}
	if err := domain.ValidatePoolRole(priority, weight); err != nil {
		return fmt.Errorf("%w: %v", ErrValidationFailed, err)
	}
	if err := u.VPNRepo.SetRole(ctx, id, priority, weight); err != nil {
		return err
	}
	return u.applyPoolRoutes(ctx)
}

// SetVPNProfileTransport pins a tunnel to one WAN, or clears the pin. Instant
// like a role edit: a mis-pin kills one tunnel, never the box.
func (u *networkUsecase) SetVPNProfileTransport(ctx context.Context, id uint, uplinkKey string) error {
	if u.VPNRepo == nil {
		return errors.New("no VPN storage configured")
	}
	if uplinkKey != "" {
		uplinks, err := u.uplinks(ctx)
		if err != nil {
			return err
		}
		found := false
		for _, up := range vpnLinesOf(uplinks) {
			if up.Key == uplinkKey {
				found = true
			}
		}
		if !found {
			return fmt.Errorf("%w: the VPN can't use that line", ErrValidationFailed)
		}
	}
	if err := u.VPNRepo.SetTransport(ctx, id, uplinkKey); err != nil {
		return err
	}
	// The mark changes now, not on the next damper edge.
	return u.applyTransportAssignments(ctx)
}

func (u *networkUsecase) runVPNPlan(ctx context.Context, plan system.Plan) (*ApplyView, error) {
	// One at a time: the applier checks for an armed change and then writes the
	// marker, so two plans racing leave the first one armed but unconfirmable.
	u.planMu.Lock()
	defer u.planMu.Unlock()
	rec, err := u.send(ctx, plan, !system.TakeoverDone(u.Paths))
	if err != nil {
		return nil, err
	}
	return applyViewOf(rec), nil
}

// applyVPNDevices makes the tunnel links match the stored pool: one per
// enabled profile, none else. Idempotent, so boot, apply and undo all use it.
func (u *networkUsecase) applyVPNDevices(ctx context.Context) error {
	pool, err := u.vpnPoolRead(ctx)
	if err != nil {
		return err
	}
	uplinks, err := u.uplinks(ctx)
	if err != nil {
		return err
	}
	deal := assignTransport(pool, vpnLinesOf(uplinks), u.healthyVPNLines(uplinks))
	u.rememberTransport(deal)
	want := map[string]bool{}
	for _, t := range pool.Tunnels {
		want[t.IfName] = true
	}
	// Orphans first: a disabled profile's link must not keep answering.
	if have, err := u.wg().List(ctx); err == nil {
		for _, name := range have {
			if !want[name] {
				if err := u.wg().Delete(ctx, name); err != nil {
					return err
				}
			}
		}
	}
	// Per member, not all-or-nothing: this runs inside Reconcile at boot, and
	// one tunnel that will not come up must not cost the box its rules, its
	// nft state and its LAN.
	var errs []error
	for _, t := range pool.Tunnels {
		// A profile restored from an older snapshot can carry a hostname with
		// no pinned address, so resolve it here.
		if err := u.ensurePinnedEndpoint(ctx, t); err != nil {
			errs = append(errs, err)
			continue
		}
		apply, err := wgApplyConfig(t.Config, transportMark(deal[t.IfName]))
		if err != nil {
			errs = append(errs, err)
			continue
		}
		if err := u.wg().Ensure(ctx, t.IfName, apply); err != nil {
			errs = append(errs, err)
		}
	}
	return errors.Join(errs...)
}

// ensurePinnedEndpoint fills in a missing pin. Does nothing in the normal case,
// where the enable pinned the address already.
func (u *networkUsecase) ensurePinnedEndpoint(ctx context.Context, t tunnel) error {
	if t.Config.PinnedEndpointIP != "" {
		return nil
	}
	if len(t.Config.Endpoints) > 0 {
		if err := u.pinServer(ctx, t.Config); err != nil {
			return fmt.Errorf("resolve the NasNet servers: %w", err)
		}
		u.saveServer(ctx, t.Profile.ID, t.Config.Peer.Endpoint, t.Config.PinnedEndpointIP)
		return nil
	}
	host, err := domain.ParseWGEndpoint(t.Config.Peer.Endpoint)
	if err != nil {
		return err
	}
	if _, isAddr := netip.ParseAddr(host); isAddr == nil {
		return nil // already an address; nothing to pin
	}
	addr, err := u.doh(ctx).Resolve(ctx, host)
	if err != nil {
		return fmt.Errorf("resolve the endpoint %q: %w", host, err)
	}
	t.Config.PinnedEndpointIP = addr.String()
	if blob, err := json.Marshal(t.Config); err == nil {
		t.Profile.Config = string(blob)
		_ = u.VPNRepo.Update(ctx, t.Profile)
	}
	return nil
}

// wgApplyConfig turns the stored profile into what the kernel needs, filling in
// the defaults a config is allowed to leave out.
func wgApplyConfig(cfg *domain.WireGuardConfig, mark uint32) (system.WGApplyConfig, error) {
	host, err := domain.ParseWGEndpoint(cfg.Peer.Endpoint)
	if err != nil {
		return system.WGApplyConfig{}, err
	}
	port := cfg.Peer.Endpoint[strings.LastIndex(cfg.Peer.Endpoint, ":")+1:]

	// The pinned address, or the endpoint itself when it was already one.
	target := cfg.PinnedEndpointIP
	if target == "" {
		target = host
	}
	endpoint, err := netip.ParseAddrPort(target + ":" + port)
	if err != nil {
		return system.WGApplyConfig{}, fmt.Errorf("endpoint %q: %w", cfg.Peer.Endpoint, err)
	}

	address, err := netip.ParsePrefix(cfg.Address)
	if err != nil {
		return system.WGApplyConfig{}, fmt.Errorf("address %q: %w", cfg.Address, err)
	}

	out := system.WGApplyConfig{
		PrivateKey:    cfg.PrivateKey,
		PeerPublicKey: cfg.Peer.PublicKey,
		PresharedKey:  cfg.Peer.PresharedKey,
		Endpoint:      endpoint,
		Address:       address,
		MTU:           cfg.MTU,
		ListenPort:    cfg.ListenPort,
		FirewallMark:  mark,
	}
	if out.MTU == 0 {
		out.MTU = domain.DefaultWGMTU
	}
	keepalive := cfg.Peer.PersistentKeepalive
	if keepalive == 0 {
		// Starlink is behind CGNAT: with no keepalive the mapping expires and
		// the far side can never reach us again.
		keepalive = domain.DefaultWGKeepalive
	}
	out.Keepalive = time.Duration(keepalive) * time.Second

	for _, s := range cfg.Peer.AllowedIPs {
		p, err := netip.ParsePrefix(s)
		if err != nil {
			return system.WGApplyConfig{}, fmt.Errorf("allowed IP %q: %w", s, err)
		}
		out.AllowedIPs = append(out.AllowedIPs, p)
	}
	if ip, err := netip.ParseAddr(cfg.DNS); err == nil && ip.Is4() {
		out.DNS = ip
	} else if ip, err := netip.ParseAddr(DefaultForeignDNS); err == nil {
		out.DNS = ip
	}
	return out, nil
}

// ---------------------------------------------------------------- kernel state

// poolMember is what the nexthop choice needs to know about one tunnel.
// Priority is the operator's drag order, and only the failover chain reads it.
type poolMember struct {
	IfName   string
	Slot     int
	Priority int
	RTTms    int
	Healthy  bool
}

// One weight for everyone: the strategy says who carries, not in what ratio.
func poolNexthops(members []poolMember, strategy PoolStrategy, carrier string) []system.Nexthop {
	var out []system.Nexthop
	for _, m := range carriersFor(members, strategy, carrier) {
		out = append(out, system.Nexthop{OifName: m.IfName, Weight: 1})
	}
	return out
}

// poolMembers pairs the pool with what the dampers currently believe. A member
// with no damper yet is healthy: the damper itself starts optimistic.
func (u *networkUsecase) poolMembers(pool vpnPool) []poolMember {
	u.healthMu.Lock()
	defer u.healthMu.Unlock()
	u.ensureHealthMaps()
	out := make([]poolMember, 0, len(pool.Tunnels))
	for _, t := range pool.Tunnels {
		healthy := true
		if s, ok := u.inetStates[t.IfName]; ok {
			down, _ := s.snapshot()
			healthy = !down
		}
		rtt := 0
		if r, ok := u.rings[t.IfName]; ok {
			rtt = medianRTT(r.snapshot(), 20)
		}
		out = append(out, poolMember{
			IfName: t.IfName, Slot: *t.Profile.WGSlot,
			Priority: t.Profile.Priority, RTTms: rtt, Healthy: healthy,
		})
	}
	return out
}

// applyVPNRoutes makes table 203 match the pool. Everything in it is removed
// when the pool is empty, so a stale default cannot outlive its device.
func (u *networkUsecase) applyVPNRoutes(ctx context.Context, pool vpnPool, uplinks []Uplink) error {
	if !pool.Active() {
		have, err := u.Backend.RouteList(ctx, system.WGTable)
		if err != nil {
			// An empty table is not an error, so this read really failed.
			return fmt.Errorf("read the pool's routing table: %w", err)
		}
		for _, r := range have {
			if err := u.Backend.RouteDel(ctx, r); err != nil {
				return fmt.Errorf("clear the pool's routing table: %w", err)
			}
		}
		u.publishPoolNH(nil)
		return u.applyViaRoutes(ctx, pool, uplinks)
	}

	members := u.poolMembers(pool)
	nh := poolNexthops(members, u.poolStrategyNow(), u.poolCarrierNow())
	routes := []system.Route{{
		Table: system.WGTable, Dest: "default", Nexthops: nh,
	}}
	// One escape hatch per member: a probe bound to an ejected tunnel still
	// needs a route out of it, or the recovery is unobservable.
	valid := map[int]bool{}
	for _, m := range members {
		valid[probeRouteMetric+m.Slot] = true
		routes = append(routes, system.Route{
			Table: system.WGTable, Dest: "default", OifName: m.IfName,
			Metric: probeRouteMetric + m.Slot,
		})
	}
	// The dish's own management address stays reachable, which is the one thing
	// on the raw uplink worth keeping.
	for _, up := range uplinks {
		if up.Slot == domain.SlotSecondary {
			routes = append(routes, system.Route{
				Table: system.WGTable, Dest: StarlinkDishSubnet,
				OifName: up.IfName, Scope: "link",
			})
		}
	}
	// Same again: a member whose link vanished must not stop the others being
	// routed, nor skip the sweep and the publish below.
	var errs []error
	for _, r := range routes {
		if err := u.Backend.RouteReplace(ctx, r); err != nil {
			errs = append(errs, fmt.Errorf("route %s into the pool: %w", r.Dest, err))
		}
	}
	// A slot freed by a disable leaves its escape hatch behind; sweep it.
	if have, err := u.Backend.RouteList(ctx, system.WGTable); err == nil {
		for _, r := range have {
			if r.Dest == "default" && r.Metric >= probeRouteMetric &&
				r.Metric < probeRouteMetric+system.MaxWGSlots && !valid[r.Metric] {
				_ = u.Backend.RouteDel(ctx, r)
			}
		}
	}
	if err := u.applyViaRoutes(ctx, pool, uplinks); err != nil {
		errs = append(errs, err)
	}
	u.publishPoolNH(nh)
	return errors.Join(errs...)
}

// applyViaRoutes makes tables 207-210 each hold one WAN's slice of the pool:
// the tunnels whose transport rides it, best tier only, same ejection as 203.
// An empty slice empties its table and the via blackhole rule takes over —
// never the whole pool, never the raw uplink.
func (u *networkUsecase) applyViaRoutes(ctx context.Context, pool vpnPool, uplinks []Uplink) error {
	byWAN := map[string][]poolMember{}
	if pool.Active() {
		members := u.poolMembers(pool)
		u.healthMu.Lock()
		for _, m := range members {
			if wan := u.lastTransport[m.IfName]; wan != "" {
				byWAN[wan] = append(byWAN[wan], m)
			}
		}
		u.healthMu.Unlock()
	}

	secByIdx := map[uint32]Uplink{}
	for _, up := range secondariesOf(uplinks) {
		secByIdx[up.UplinkIndex] = up
	}

	// A via-marked flow obeys the pool's strategy, not a second policy.
	strategy, carrier := u.poolStrategyNow(), u.poolCarrierNow()

	var errs []error
	for _, slot := range domain.SecondarySlots() {
		idx := uplinkIndexFor(slot)
		table := vpnViaTableFor(idx)
		var nh []system.Nexthop
		if up, ok := secByIdx[idx]; ok {
			nh = poolNexthops(byWAN[up.IfName], strategy, carrier)
		}
		if len(nh) > 0 {
			if err := u.Backend.RouteReplace(ctx, system.Route{
				Table: table, Dest: "default", Nexthops: nh,
			}); err != nil {
				errs = append(errs, fmt.Errorf("route the %s slice: %w", slot, err))
			}
			continue
		}
		have, err := u.Backend.RouteList(ctx, table)
		if err != nil {
			errs = append(errs, fmt.Errorf("read the %s slice: %w", slot, err))
			continue
		}
		for _, r := range have {
			if err := u.Backend.RouteDel(ctx, r); err != nil {
				errs = append(errs, fmt.Errorf("clear the %s slice: %w", slot, err))
			}
		}
	}
	return errors.Join(errs...)
}

// ApplyKillSwitchState installs the chains that stop anything leaving the
// secondary uplink in the clear.
//
// Rendered whenever a secondary uplink exists, with or without a pool, and
// deliberately independent of the input firewall: that one is a setting the
// operator chooses, this one is not.
func ApplyKillSwitchState(ctx context.Context, m *nft.Manager, uplinks []Uplink,
	gateways map[string]string, probeIPs map[domain.UplinkSlot][]string) error {
	if m == nil {
		return nil
	}
	legs, guarded := killSwitchLegs(uplinks, gateways, probeIPs), guardedLines(uplinks)
	return m.Update(ctx, func(rs *nft.Ruleset) {
		if len(legs) == 0 {
			rs.KillSwitch = nil
			if len(guarded) > 0 {
				rs.KillSwitch = &nft.KillSwitch{ForeignGuard: guarded}
			}
			return
		}
		// A reconcile in the middle of a claim must not cut it off.
		var apiIPs []string
		if rs.KillSwitch != nil {
			apiIPs = rs.KillSwitch.APIIPs
		}
		rs.KillSwitch = &nft.KillSwitch{
			Legs:         legs,
			DishSubnet:   StarlinkDishSubnet,
			MarkMask:     netmark.MaskPin,
			BootstrapIPs: dohboot.BootstrapIPs(),
			APIIPs:       apiIPs,
			ProbeMark:    netmark.PinMark(netmark.PinProbe),
			PortmapMark:  netmark.PinMark(netmark.PinPortmap),
		}
	})
}

// killSwitchLegs is one leg per secondary, in slot order. Each carries the
// destinations its own line is checked against, so widening one line's checks
// cannot open a hole on another.
func killSwitchLegs(uplinks []Uplink, gateways map[string]string,
	probeIPs map[domain.UplinkSlot][]string) []nft.KillSwitchLeg {
	ordered := secondariesOf(uplinks)
	sort.Slice(ordered, func(i, j int) bool { return ordered[i].UplinkIndex < ordered[j].UplinkIndex })
	legs := make([]nft.KillSwitchLeg, 0, len(ordered))
	for _, up := range ordered {
		legs = append(legs, nft.KillSwitchLeg{
			IfName: up.IfName, GatewayIP: gateways[up.IfName], PinValue: transportMark(up),
			ProbeSet: nft.ProbeSetName(up.UplinkIndex), ProbeIPs: probeIPs[up.Slot],
		})
	}
	return legs
}

// secondaryGateways is each leg's one exemption that cannot be written until
// DHCP has answered.
func secondaryGateways(uplinks []Uplink, rows []domain.NetworkInterface) map[string]string {
	byKey := map[string]domain.NetworkInterface{}
	for i := range rows {
		byKey[rows[i].Key] = rows[i]
	}
	out := map[string]string{}
	for _, up := range secondariesOf(uplinks) {
		r, ok := byKey[up.Key]
		if !ok {
			continue
		}
		if r.Method == domain.MethodStatic && r.StaticGateway != "" {
			out[up.IfName] = r.StaticGateway
		} else {
			out[up.IfName] = r.LearnedGateway
		}
	}
	return out
}

// ---------------------------------------------------------------- status

func (u *networkUsecase) VPNStatus(ctx context.Context) (*VPNPoolStatusView, error) {
	strategy := u.poolStrategyNow()
	out := &VPNPoolStatusView{
		Tunnels: []TunnelStatusView{}, Uplinks: []VPNUplinkView{}, KillSwitch: true,
		Strategy: strategy,
	}
	if strategy.SingleCarrier() {
		out.Carrier = u.poolCarrierNow()
	}

	uplinks, _ := u.uplinks(ctx)
	labels := u.uplinkLabels(ctx)
	healthy := u.healthyKeys(ctx)
	lines := vpnLinesOf(uplinks)
	sort.Slice(lines, func(i, j int) bool { return lines[i].UplinkIndex < lines[j].UplinkIndex })
	for _, up := range lines {
		out.Uplinks = append(out.Uplinks, VPNUplinkView{
			Slot: string(up.Slot), IfName: up.IfName, Label: labels[up.IfName],
			Key: up.Key, Up: healthy[up.Key],
		})
	}

	pool := u.vpnPoolNow(ctx)
	deal := assignTransport(pool, lines, u.healthyVPNLines(uplinks))
	inPool := map[string]bool{}
	for _, n := range u.currentPoolNexthops() {
		inPool[n.OifName] = true
	}
	places := placesOf(pool)
	for _, t := range pool.Tunnels {
		tv := TunnelStatusView{
			ProfileID: t.Profile.ID, Name: t.Profile.Name, IfName: t.IfName,
			Position: places[t.Profile.ID],
			MTU:      t.Config.MTU, KeepaliveSecs: t.Config.Peer.PersistentKeepalive,
			InPool: inPool[t.IfName],
		}
		if wan, ok := deal[t.IfName]; ok {
			tv.Via = &TunnelVia{
				IfName: wan.IfName, Label: labels[wan.IfName], Key: wan.Key,
				Pinned: t.Profile.TransportUplink != "",
			}
		}
		if tv.MTU == 0 {
			tv.MTU = domain.DefaultWGMTU
		}
		if tv.KeepaliveSecs == 0 {
			tv.KeepaliveSecs = domain.DefaultWGKeepalive
		}
		tv.Endpoint = t.Config.Peer.Endpoint
		if t.Config.PinnedEndpointIP != "" {
			tv.Endpoint = t.Config.PinnedEndpointIP
		}

		st, err := u.wg().Status(ctx, t.IfName)
		if err != nil {
			if !errors.Is(err, system.ErrNoWGDevice) {
				tv.LastError = err.Error()
			} else {
				tv.LastError = "The tunnel interface is not present."
			}
			out.Tunnels = append(out.Tunnels, tv)
			continue
		}
		tv.RxBytes, tv.TxBytes = st.RxBytes, st.TxBytes
		if st.Endpoint != "" {
			tv.Endpoint = st.Endpoint
		}
		if !st.LastHandshake.IsZero() {
			age := int64(time.Since(st.LastHandshake).Seconds())
			tv.HandshakeAgeSecs = &age
		}
		tv.Connected = st.Connected()
		out.Tunnels = append(out.Tunnels, tv)
	}
	return out, nil
}

// uplinkLabels is the operator's name for each WAN, falling back to the kernel's.
func (u *networkUsecase) uplinkLabels(ctx context.Context) map[string]string {
	out := map[string]string{}
	if u.IfRepo == nil {
		return out
	}
	rows, err := u.IfRepo.GetByRole(ctx, domain.RoleWAN)
	if err != nil {
		return out
	}
	for i := range rows {
		if rows[i].Label != "" {
			out[rows[i].IfName] = rows[i].Label
		} else {
			out[rows[i].IfName] = rows[i].IfName
		}
	}
	return out
}

// healthyKeys reads which uplinks the health loop currently believes are up.
func (u *networkUsecase) healthyKeys(ctx context.Context) map[string]bool {
	out := map[string]bool{}
	if u.IfRepo == nil {
		return out
	}
	rows, err := u.IfRepo.List(ctx)
	if err != nil {
		return out
	}
	for i := range rows {
		out[rows[i].Key] = rows[i].Healthy
	}
	return out
}

// ---------------------------------------------------------------- health loop

// checkVPNHealth runs on the health tick. It reports per-member state changes
// and, when a hostname endpoint has gone quiet, looks it up again — providers
// move them.
func (u *networkUsecase) checkVPNHealth(ctx context.Context) {
	unlock, err := u.lockHealthNetwork()
	if err != nil {
		return
	}
	defer unlock()
	// Read before the pool, or a refresh in between is marked done unapplied.
	moved := u.nasnetMoved.Swap(false)
	pool, err := u.vpnPoolRead(ctx)
	switch {
	case moved && err != nil:
		u.nasnetMoved.Store(true)
	case moved:
		u.applyRefreshedAccount(ctx, pool)
	}
	present, inPool := map[string]bool{}, map[uint]bool{}
	for _, t := range pool.Tunnels {
		present[t.IfName], inPool[t.Profile.ID] = true, true
	}
	u.healthMu.Lock()
	u.ensureHealthMaps()
	var gone []string
	for name := range u.tunnelWasUp {
		if !present[name] {
			gone = append(gone, name)
			delete(u.tunnelWasUp, name)
			delete(u.tunnelLastResolve, name)
			delete(u.reconnectSince, name)
		}
	}
	for id := range u.serverTries {
		if !inPool[id] {
			delete(u.serverTries, id)
		}
	}
	u.healthMu.Unlock()
	for range gone {
		u.emit(events.EventVPNDown, map[string]any{"reason": "removed from the pool"})
	}

	for _, t := range pool.Tunnels {
		st, err := u.wg().Status(ctx, t.IfName)
		up := err == nil && st.Connected()
		u.healthMu.Lock()
		was := u.tunnelWasUp[t.IfName]
		u.tunnelWasUp[t.IfName] = up
		u.healthMu.Unlock()
		if up != was {
			ev := events.EventVPNDown
			if up {
				ev = events.EventVPNUp
			}
			u.emit(ev, map[string]any{"profile_id": t.Profile.ID, "name": t.Profile.Name})
		}
		switch {
		case len(t.Config.Endpoints) > 0 && up:
			u.restartServerClock(t.Profile.ID, st.LastHandshake)
		case len(t.Config.Endpoints) > 0:
			u.tryNextServer(ctx, t)
		case !up:
			u.reresolveEndpoint(ctx, t)
			u.reconnectIfDue(ctx, t)
		default:
			u.forgetReconnect(t.IfName)
		}
	}
}

// reresolveEndpoint looks the endpoint up again after a silence. Only for
// hostname endpoints: an address cannot have moved.
func (u *networkUsecase) reresolveEndpoint(ctx context.Context, t tunnel) {
	host, err := domain.ParseWGEndpoint(t.Config.Peer.Endpoint)
	if err != nil {
		return
	}
	if _, isAddr := netip.ParseAddr(host); isAddr == nil {
		return
	}
	u.healthMu.Lock()
	u.ensureHealthMaps()
	last := u.tunnelLastResolve[t.IfName]
	if time.Since(last) < reresolveInterval {
		u.healthMu.Unlock()
		return
	}
	u.tunnelLastResolve[t.IfName] = time.Now()
	u.healthMu.Unlock()

	addr, err := u.doh(ctx).Resolve(ctx, host)
	if err != nil || addr.String() == t.Config.PinnedEndpointIP {
		return
	}

	port := t.Config.Peer.Endpoint[strings.LastIndex(t.Config.Peer.Endpoint, ":")+1:]
	ep, err := netip.ParseAddrPort(addr.String() + ":" + port)
	if err != nil {
		return
	}
	if err := u.wg().UpdateEndpoint(ctx, t.IfName, ep); err != nil {
		return
	}
	t.Config.PinnedEndpointIP = addr.String()
	if len(t.Config.Endpoints) > 0 {
		// This copy may be older than the logins a refresh stored during the lookup.
		u.saveServer(ctx, t.Profile.ID, t.Config.Peer.Endpoint, t.Config.PinnedEndpointIP)
		return
	}
	if blob, err := json.Marshal(t.Config); err == nil {
		t.Profile.Config = string(blob)
		_ = u.VPNRepo.Update(ctx, t.Profile)
	}
}

// restorePool is the rollback hook. An empty set is a real value: it disables
// everything and tears the devices down, because leaving them up would keep
// routes pointing into tunnels the restored rules no longer know about.
func (u *networkUsecase) restorePool(ctx context.Context, want []domain.VPNProfile) error {
	if u.VPNRepo == nil {
		return nil
	}
	return newVPNPoolRestorer(u.Deps)(ctx, want)
}

// newVPNPoolRestorer builds the same hook for a caller that cannot construct
// the whole usecase — the dead-man runs in its own process, on purpose, because
// a bad network apply is most likely to break the panel itself.
func newVPNPoolRestorer(d Deps) func(context.Context, []domain.VPNProfile) error {
	repo, wg := d.VPNRepo, d.WG
	if wg == nil {
		wg = system.NewWGDevice()
	}
	return func(ctx context.Context, want []domain.VPNProfile) error {
		if err := repo.SetPool(ctx, want); err != nil {
			return err
		}
		keep := map[string]bool{}
		for i := range want {
			if want[i].WGSlot != nil {
				keep[system.WGLinkNameFor(*want[i].WGSlot)] = true
			}
		}
		// Orphans first, same as applyVPNDevices: a link the restored rules no
		// longer name must not outlive them because a later Ensure failed.
		var errs []error
		if have, err := wg.List(ctx); err == nil {
			for _, name := range have {
				if !keep[name] {
					if err := wg.Delete(ctx, name); err != nil {
						errs = append(errs, err)
					}
				}
			}
		} else {
			errs = append(errs, err)
		}
		// The line rows are back by now, so the tunnels get the line they had.
		deal := transportsOf(ctx, d.IfRepo, want)
		for i := range want {
			p := &want[i]
			if p.WGSlot == nil {
				continue
			}
			cfg, err := decodeWGConfig(p)
			if err != nil {
				errs = append(errs, err)
				continue
			}
			// No resolution here: a revert must not depend on a resolver that
			// may only exist inside a tunnel being restored.
			apply, err := wgApplyConfig(cfg, transportMark(deal[system.WGLinkNameFor(*p.WGSlot)]))
			if err != nil {
				errs = append(errs, err)
				continue
			}
			if err := wg.Ensure(ctx, system.WGLinkNameFor(*p.WGSlot), apply); err != nil {
				errs = append(errs, err)
			}
		}
		return errors.Join(errs...)
	}
}
