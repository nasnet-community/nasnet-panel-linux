package usecase

import (
	"context"
	"encoding/json"
	"net/netip"
	"slices"
	"strings"
	"time"

	"github.com/nasnet-community/nasnet-panel-linux/internal/network/domain"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/logger"
)

const (
	// WireGuard retries a handshake every 5 s, so this is six tries per server.
	serverPatience = 30 * time.Second
	// Once every server had its turn, going round faster helps nobody.
	serverPatienceAfterLap = 2 * time.Minute
	// Every lookup in one move, dead resolvers included.
	serverLookupWait = 25 * time.Second
)

// serverTry is how long a tunnel's current server has been silent, and how many
// were tried since one last answered.
type serverTry struct {
	since  time.Time
	moves  int
	silent bool // a whole lap without an answer
}

// serversOf names a profile's servers for people. Empty when it has just one
// endpoint of its own.
func serversOf(cfg *domain.WireGuardConfig) (inUse string, all []string) {
	if len(cfg.Endpoints) == 0 {
		return "", nil
	}
	for _, e := range cfg.Endpoints {
		all = append(all, hostOfEndpoint(e))
	}
	return hostOfEndpoint(cfg.Peer.Endpoint), all
}

func hostOfEndpoint(e string) string {
	if host, err := domain.ParseWGEndpoint(e); err == nil {
		return host
	}
	return e
}

// pinServer resolves the endpoint ahead of the tunnel, passing over servers
// whose name doesn't resolve. The config gets the login of the one it ends on.
func (u *networkUsecase) pinServer(ctx context.Context, cfg *domain.WireGuardConfig) error {
	ctx, cancel := context.WithTimeout(ctx, serverLookupWait)
	defer cancel()
	servers := []string{cfg.Peer.Endpoint}
	for _, e := range cfg.Endpoints {
		if e != cfg.Peer.Endpoint {
			servers = append(servers, e)
		}
	}
	var failed error
	for _, e := range servers {
		ep, err := u.resolveEndpoint(ctx, e)
		if err == nil {
			cfg.UseServer(e, ep.Addr().String())
			return nil
		}
		if failed == nil {
			failed = err
		}
	}
	return failed
}

func (u *networkUsecase) resolveEndpoint(ctx context.Context, endpoint string) (netip.AddrPort, error) {
	host, err := domain.ParseWGEndpoint(endpoint)
	if err != nil {
		return netip.AddrPort{}, err
	}
	addr, err := u.doh(ctx).Resolve(ctx, host)
	if err != nil {
		return netip.AddrPort{}, err
	}
	return netip.ParseAddrPort(addr.String() + endpoint[strings.LastIndex(endpoint, ":"):])
}

// restartServerClock gives the server in use its full time from at.
func (u *networkUsecase) restartServerClock(id uint, at time.Time) {
	u.healthMu.Lock()
	defer u.healthMu.Unlock()
	u.ensureHealthMaps()
	u.serverTries[id] = serverTry{since: at}
}

func (u *networkUsecase) serversSilent(id uint) bool {
	u.healthMu.Lock()
	defer u.healthMu.Unlock()
	return u.serverTries[id].silent
}

// tryNextServer moves a silent tunnel along its servers. Like a re-resolve, each
// move is a lookup out the raw uplink, so a server gets its time first.
func (u *networkUsecase) tryNextServer(ctx context.Context, t tunnel) {
	now := time.Now()
	u.healthMu.Lock()
	u.ensureHealthMaps()
	s, seen := u.serverTries[t.Profile.ID]
	up, measured := u.lastEffective[u.lastTransport[t.IfName]]
	if !seen || (measured && !up) {
		// Over a dead line every server is silent, and moving proves nothing.
		s.since = now
		u.serverTries[t.Profile.ID] = s
		u.healthMu.Unlock()
		return
	}
	wait := serverPatience
	if s.silent {
		wait = serverPatienceAfterLap
	}
	if now.Sub(s.since) < wait {
		u.healthMu.Unlock()
		return
	}
	s.since = now
	s.moves++
	lap := s.moves%len(t.Config.Endpoints) == 0
	s.silent = s.silent || lap
	u.serverTries[t.Profile.ID] = s
	u.healthMu.Unlock()

	if lap && t.Profile.Source == domain.VPNSourceNasNet {
		u.refreshNasNetSoon(ctx, nasnetSilentEvery)
	}

	via, ok, err := u.lineOf(ctx, t.IfName)
	if err != nil || !ok {
		return
	}
	lookup, cancel := context.WithTimeout(ctx, serverLookupWait)
	defer cancel()
	servers := t.Config.Endpoints
	at := slices.Index(servers, t.Config.Peer.Endpoint)
	for i := 1; i <= len(servers); i++ {
		next := servers[(at+i)%len(servers)]
		ep, err := u.resolveEndpoint(lookup, next)
		if err != nil {
			continue
		}
		cfg := *t.Config
		cfg.UseServer(next, ep.Addr().String())
		// All of it, not just the endpoint: the next server has its own key and address.
		if err := u.writeTunnel(ctx, t.IfName, &cfg, via); err != nil {
			logger.GetLogger().WithError(err).WithField("vpn", t.Profile.Name).Warn("[Network] could not move to the next VPN server")
			return
		}
		u.saveServer(context.WithoutCancel(ctx), t.Profile.ID, next, ep.Addr().String())
		return
	}
}

// lineOf is the line a tunnel was given. Not ok while that line is out: any
// other mark would stick.
func (u *networkUsecase) lineOf(ctx context.Context, ifName string) (via Uplink, ok bool, err error) {
	uplinks, err := u.uplinks(ctx)
	if err != nil {
		return Uplink{}, false, err
	}
	u.healthMu.Lock()
	line := u.lastTransport[ifName]
	u.healthMu.Unlock()
	i := slices.IndexFunc(uplinks, func(up Uplink) bool { return up.IfName == line && up.UplinkIndex != 0 })
	if i < 0 {
		return Uplink{}, false, nil
	}
	return uplinks[i], true, nil
}

// writeTunnel puts a whole config on the link, which makes WireGuard shake
// hands at once.
func (u *networkUsecase) writeTunnel(ctx context.Context, ifName string, cfg *domain.WireGuardConfig, via Uplink) error {
	apply, err := wgApplyConfig(cfg, transportMark(via))
	if err != nil {
		return err
	}
	return u.wg().Ensure(ctx, ifName, apply)
}

// saveServer re-reads the row first: a refresh may have written new logins while
// the lookup ran.
func (u *networkUsecase) saveServer(ctx context.Context, id uint, endpoint, addr string) {
	u.nasnetMu.Lock()
	defer u.nasnetMu.Unlock()
	p, err := u.VPNRepo.Get(ctx, id)
	if err != nil {
		return
	}
	cfg, err := decodeWGConfig(p)
	if err != nil || !slices.Contains(cfg.Endpoints, endpoint) {
		return
	}
	cfg.UseServer(endpoint, addr)
	if blob, err := json.Marshal(cfg); err == nil {
		p.Config = string(blob)
		_ = u.VPNRepo.Update(ctx, p)
	}
}

// applyRefreshedAccount gives the live tunnel what the last refresh stored. Only
// that one: writing a config makes a tunnel shake hands again.
func (u *networkUsecase) applyRefreshedAccount(ctx context.Context, pool vpnPool) {
	uplinks, err := u.uplinks(ctx)
	if err != nil {
		u.nasnetMoved.Store(true)
		return
	}
	deal := assignTransport(pool, vpnLinesOf(uplinks), u.healthyVPNLines(uplinks))
	for _, t := range pool.Tunnels {
		if t.Profile.Source != domain.VPNSourceNasNet {
			continue
		}
		line, dealt := deal[t.IfName]
		if !dealt {
			u.nasnetMoved.Store(true) // no line to ride; tried again when there is one
			continue
		}
		err := u.ensurePinnedEndpoint(ctx, t)
		if err == nil {
			err = u.writeTunnel(ctx, t.IfName, t.Config, line)
		}
		if err != nil {
			u.nasnetMoved.Store(true) // the next tick tries again
			continue
		}
		u.restartServerClock(t.Profile.ID, time.Now())
	}
}
