package usecase

import (
	"cmp"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/nasnet-community/nasnet-panel-linux/internal/network/domain"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/events"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/logger"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/nasnetapi"
)

const (
	nasnetFirstRetry = 20 * time.Second
	nasnetRetryEvery = 2 * time.Minute
	// An account lasts about six months and the API doesn't say when it ends.
	nasnetRefreshEvery = 7 * 24 * time.Hour
	// A late refresh of a VPN that works is not worth asking every two minutes.
	nasnetLateRefresh = time.Hour
	// How often silent servers may ask for a fresh account.
	nasnetSilentEvery = 10 * time.Minute
	// With nothing due the loop just looks again; a claim wakes it at once.
	nasnetIdleWait = time.Hour

	nasnetDefaultPort = 51820
)

var (
	errNoNasNetStorage = errors.New("no storage for the NasNet VPN configured")
	errNasNetStopped   = errors.New("the NasNet VPN is no longer wanted")
	errNoWireGuard     = errors.New("the NasNet account has no WireGuard VPN")
	errBadNasNetVPN    = errors.New("the NasNet VPN can't run on this router")
)

// NasNetVPNView is how getting the free VPN is going.
type NasNetVPNView struct {
	Status domain.NasNetStatus `json:"status"`
	// Supported is false on a build with no key to sign the device ID.
	Supported bool `json:"supported"`
	// Reason can come with "ready" too: the VPN is there, its refresh failed.
	Reason    string     `json:"reason,omitempty"`
	NextTryAt *time.Time `json:"next_try_at,omitempty"`
	// RefreshedAt is the last good answer from NasNet.
	RefreshedAt *time.Time `json:"refreshed_at,omitempty"`
	ProfileID   uint       `json:"profile_id,omitempty"`
	Enabled     bool       `json:"enabled"`
	Server      string     `json:"server,omitempty"`
	Servers     []string   `json:"servers,omitempty"`
}

func (u *networkUsecase) NasNetVPN(ctx context.Context) (*NasNetVPNView, error) {
	if u.NasNetRepo == nil || u.VPNRepo == nil {
		return nil, errNoNasNetStorage
	}
	st, err := u.NasNetRepo.Get(ctx)
	if err != nil {
		return nil, err
	}
	p, err := u.nasnetProfile(ctx)
	if err != nil {
		return nil, err
	}
	v := &NasNetVPNView{Status: st.Status, Supported: true, Reason: st.Reason, RefreshedAt: st.ReadyAt}
	if st.Reason != "" {
		v.NextTryAt = st.NextTryAt
	}
	// Retries don't rewrite the stored status, or each one would be an event.
	if st.Wanted && u.nasnetBusy.Load() {
		v.Status = domain.NasNetGetting
	}
	if _, err := u.nasnetDeviceID(); errors.Is(err, nasnetapi.ErrNoSecret) {
		v.Supported = false
		v.Reason = nasnetReason(err)
	}
	if p != nil {
		v.ProfileID, v.Enabled = p.ID, p.Enabled
		if cfg, err := decodeWGConfig(p); err == nil {
			v.Server, v.Servers = serversOf(cfg)
		}
	}
	return v, nil
}

// ClaimNasNetVPN starts getting the free VPN and returns at once. The profile
// it makes is off: turning it on moves traffic, which someone has to confirm.
func (u *networkUsecase) ClaimNasNetVPN(ctx context.Context) (*NasNetVPNView, error) {
	if err := u.wantNasNet(ctx); err != nil {
		return nil, err
	}
	u.kickNasNet()
	return u.NasNetVPN(ctx)
}

// ClaimNasNetVPNNow waits for the answer, for a setup that turns the VPN on in
// its own apply. It takes no plan lock, so an op may call it. After a failure
// the retries go on in the background.
func (u *networkUsecase) ClaimNasNetVPNNow(ctx context.Context) (*VPNProfileView, error) {
	if err := u.wantNasNet(ctx); err != nil {
		return nil, err
	}
	p, err := u.tryNasNet(ctx, false)
	u.kickNasNet() // the loop has a new time to wait for
	if err != nil {
		return nil, err
	}
	return profileView(p)
}

// StopNasNetVPN gives up on a VPN that never came. One that did is deleted from
// the list like any other.
func (u *networkUsecase) StopNasNetVPN(ctx context.Context) error {
	if u.NasNetRepo == nil || u.VPNRepo == nil {
		return errNoNasNetStorage
	}
	u.nasnetMu.Lock()
	defer u.nasnetMu.Unlock()
	p, err := u.nasnetProfile(ctx)
	if err != nil {
		return err
	}
	if p != nil {
		return fmt.Errorf("%w: delete %q from the list instead", ErrValidationFailed, p.Name)
	}
	return u.forgetNasNet(ctx)
}

// forgetNasNet ends the retries. The caller holds nasnetMu.
func (u *networkUsecase) forgetNasNet(ctx context.Context) error {
	if u.NasNetRepo == nil {
		return nil
	}
	st, err := u.NasNetRepo.Get(ctx)
	if err != nil {
		return err
	}
	if !st.Wanted && st.Status == domain.NasNetNone {
		return nil
	}
	before := *st
	*st = domain.NasNetVPN{ID: st.ID, NodeID: st.NodeID, Status: domain.NasNetNone, CreatedAt: st.CreatedAt}
	if err := u.NasNetRepo.Save(ctx, st); err != nil {
		return err
	}
	_ = u.allowNasNetAPI(ctx)
	u.emitNasNet(&before, st)
	return nil
}

func (u *networkUsecase) wantNasNet(ctx context.Context) error {
	if u.NasNetRepo == nil || u.VPNRepo == nil {
		return errNoNasNetStorage
	}
	if _, err := u.nasnetDeviceID(); err != nil {
		return err
	}
	u.nasnetMu.Lock()
	defer u.nasnetMu.Unlock()
	st, err := u.NasNetRepo.Get(ctx)
	if err != nil {
		return err
	}
	before, now := *st, time.Now()
	st.Wanted, st.Status, st.Reason, st.Failures, st.NextTryAt = true, domain.NasNetGetting, "", 0, &now
	if err := u.NasNetRepo.Save(ctx, st); err != nil {
		return err
	}
	u.emitNasNet(&before, st)
	return nil
}

// StartNasNetLoop retries and refreshes a claim someone made. With none it only
// waits, so an upgrade never starts one.
func (u *networkUsecase) StartNasNetLoop(ctx context.Context) {
	kick := u.nasnetKickCh()
	go func() {
		u.checkNasNetMachine(ctx)
		for {
			select {
			case <-ctx.Done():
				return
			case <-kick:
			case <-time.After(u.nasnetWait(ctx)):
			}
			_, _ = u.tryNasNet(ctx, true)
			_ = u.turnOnWaitingNasNet(ctx) // a setup asked for it
		}
	}()
}

// checkNasNetMachine makes the claim due when this is not the machine it was
// made on, so two boxes don't fight over one tunnel address.
func (u *networkUsecase) checkNasNetMachine(ctx context.Context) {
	id, err := u.nasnetDeviceID()
	if err != nil || u.NasNetRepo == nil {
		return
	}
	u.nasnetMu.Lock()
	defer u.nasnetMu.Unlock()
	st, err := u.NasNetRepo.Get(ctx)
	if err != nil || !st.Wanted || st.DeviceHash == "" || st.DeviceHash == deviceHash(id) {
		return
	}
	now := time.Now()
	st.NextTryAt = &now
	_ = u.NasNetRepo.Save(ctx, st)
}

func (u *networkUsecase) nasnetWait(ctx context.Context) time.Duration {
	if u.NasNetRepo == nil {
		return nasnetIdleWait
	}
	st, err := u.NasNetRepo.Get(ctx)
	if err != nil {
		return nasnetRetryEvery
	}
	if st.EnableWhenReady && st.Status == domain.NasNetReady {
		return nasnetFirstRetry // here, but not turned on yet
	}
	if !st.Wanted || st.NextTryAt == nil {
		return nasnetIdleWait
	}
	// The floor is for a row that can't be written: it would stay due forever.
	return min(max(time.Until(*st.NextTryAt), nasnetFirstRetry), nasnetIdleWait)
}

func (u *networkUsecase) nasnetDue(ctx context.Context) bool {
	if u.NasNetRepo == nil {
		return false
	}
	st, err := u.NasNetRepo.Get(ctx)
	return err == nil && st.Wanted && st.NextTryAt != nil && !time.Now().Before(*st.NextTryAt)
}

func (u *networkUsecase) tryNasNet(ctx context.Context, onlyIfDue bool) (*domain.VPNProfile, error) {
	u.nasnetTry.Lock()
	defer u.nasnetTry.Unlock()
	// Checked under the lock: another caller may just have got it.
	if onlyIfDue && !u.nasnetDue(ctx) {
		return nil, nil
	}
	u.nasnetBusy.Store(true)
	id, acc, err := u.askNasNet(ctx)
	if err != nil && ctx.Err() != nil {
		// The caller left, NasNet didn't fail: it stays due for the loop.
		u.nasnetBusy.Store(false)
		return nil, err
	}
	ctx = context.WithoutCancel(ctx) // a VPN stored without its note is nobody's

	u.nasnetMu.Lock()
	defer u.nasnetMu.Unlock()
	p, before, after, err := u.settleNasNet(ctx, id, acc, err)
	u.nasnetBusy.Store(false)
	if after != nil {
		u.emitNasNet(before, after)
	}
	return p, err
}

// settleNasNet stores what a try came to. The caller holds nasnetMu.
func (u *networkUsecase) settleNasNet(ctx context.Context, id string, acc *nasnetapi.Account,
	tryErr error) (p *domain.VPNProfile, before, after *domain.NasNetVPN, err error) {

	st, err := u.NasNetRepo.Get(ctx)
	if err != nil {
		return nil, nil, nil, err
	}
	if !st.Wanted {
		// Deleted while we were asking; storing it now would bring it back.
		_ = u.allowNasNetAPI(ctx)
		return nil, nil, nil, errNasNetStopped
	}
	was, now := *st, time.Now()
	st.LastTryAt = &now
	if tryErr == nil {
		p, tryErr = u.storeNasNet(ctx, acc)
	}
	var next time.Time
	if tryErr == nil {
		st.Status, st.Reason, st.Failures = domain.NasNetReady, "", 0
		st.ProfileID, st.DeviceHash, st.ReadyAt = p.ID, deviceHash(id), &now
		next = now.Add(nasnetRefreshEvery)
		_ = u.allowNasNetAPI(ctx)
	} else {
		logger.GetLogger().WithError(tryErr).Warn("[NasNet] could not get the VPN")
		have, _ := u.nasnetProfile(ctx)
		st.Status, st.Reason = domain.NasNetFailed, nasnetReason(tryErr)
		if have != nil {
			st.Status = domain.NasNetReady
		}
		st.Failures++
		next = now.Add(nasnetRetryIn(st.Failures, have != nil && !u.serversSilent(have.ID)))
	}
	st.NextTryAt = &next
	if err := u.NasNetRepo.Save(ctx, st); err != nil {
		return nil, nil, nil, err
	}
	return p, &was, st, tryErr
}

func nasnetRetryIn(failures int, haveVPN bool) time.Duration {
	switch {
	case haveVPN:
		return nasnetLateRefresh
	case failures <= 1:
		return nasnetFirstRetry
	default:
		return nasnetRetryEvery
	}
}

// refreshNasNetSoon asks again early, because none of the account's servers
// answer: it may have ended. Not when the last question is younger than atLeast.
func (u *networkUsecase) refreshNasNetSoon(ctx context.Context, atLeast time.Duration) {
	if u.NasNetRepo == nil {
		return
	}
	u.nasnetMu.Lock()
	defer u.nasnetMu.Unlock()
	st, err := u.NasNetRepo.Get(ctx)
	if err != nil || !st.Wanted || (st.LastTryAt != nil && time.Since(*st.LastTryAt) < atLeast) {
		return
	}
	now := time.Now()
	st.NextTryAt = &now
	if err := u.NasNetRepo.Save(ctx, st); err == nil {
		u.kickNasNet()
	}
}

// nasnetProfile is the one profile a claim owns, nil before the first answer.
func (u *networkUsecase) nasnetProfile(ctx context.Context) (*domain.VPNProfile, error) {
	rows, err := u.VPNRepo.List(ctx)
	if err != nil {
		return nil, err
	}
	for i := range rows {
		if rows[i].Source == domain.VPNSourceNasNet {
			p := rows[i]
			return &p, nil
		}
	}
	return nil, nil
}

// storeNasNet writes the account into the one NasNet profile. The caller holds
// nasnetMu.
func (u *networkUsecase) storeNasNet(ctx context.Context, acc *nasnetapi.Account) (*domain.VPNProfile, error) {
	cfg, err := nasnetConfig(acc)
	if err != nil {
		return nil, err
	}
	p, err := u.nasnetProfile(ctx)
	if err != nil {
		return nil, err
	}
	if p != nil {
		// A server that works stays in use across a refresh.
		if old, err := decodeWGConfig(p); err == nil && slices.Contains(cfg.Endpoints, old.Peer.Endpoint) {
			cfg.UseServer(old.Peer.Endpoint, old.PinnedEndpointIP)
		}
	}
	blob, err := json.Marshal(cfg)
	if err != nil {
		return nil, err
	}
	if p == nil {
		p = &domain.VPNProfile{Name: domain.NasNetProfileName, Type: domain.VPNTypeWireGuard,
			Source: domain.VPNSourceNasNet, Config: string(blob), Weight: 1}
		return p, u.VPNRepo.Create(ctx, p)
	}
	if p.Config == string(blob) {
		return p, nil
	}
	p.Config = string(blob)
	if err := u.VPNRepo.Update(ctx, p); err != nil {
		return nil, err
	}
	if p.Enabled {
		// The live tunnel moves on the next health tick, which holds the plan lock.
		u.nasnetMoved.Store(true)
	}
	return p, nil
}

// renameNasNetProfile is the one edit a NasNet VPN takes: the next refresh would
// undo any other.
func (u *networkUsecase) renameNasNetProfile(ctx context.Context, id uint, req CreateVPNProfileRequest) (*VPNProfileView, error) {
	name := strings.TrimSpace(req.Name)
	if strings.TrimSpace(req.Raw) != "" || req.Config != nil || name == "" {
		return nil, fmt.Errorf("%w: NasNet manages this VPN, so only its name can change", ErrValidationFailed)
	}
	u.nasnetMu.Lock()
	defer u.nasnetMu.Unlock()
	p, err := u.VPNRepo.Get(ctx, id)
	if err != nil {
		return nil, err
	}
	p.Name = name
	if err := u.VPNRepo.Rename(ctx, id, name); err != nil {
		return nil, err
	}
	return profileView(p)
}

// nasnetConfig is the account as one stored config with a login per server. A
// server it can't use is passed over as long as another one is left.
func nasnetConfig(acc *nasnetapi.Account) (*domain.WireGuardConfig, error) {
	if acc == nil || len(acc.WireGuard) == 0 {
		return nil, errNoWireGuard
	}
	var servers []*domain.WireGuardConfig
	var failed error
	for _, w := range acc.WireGuard {
		s, err := nasnetServer(w)
		if err != nil {
			// The error names the setting that is wrong, never a key.
			logger.GetLogger().WithError(err).WithField("slot", w.Slot).Warn("[NasNet] passed over a server of the account")
			if failed == nil {
				failed = err
			}
			continue
		}
		servers = append(servers, s)
	}
	if len(servers) == 0 {
		return nil, failed
	}

	order := acc.Servers()
	rank := func(s *domain.WireGuardConfig) int {
		if i := slices.Index(order, hostOfEndpoint(s.Peer.Endpoint)); i >= 0 {
			return i
		}
		return len(order)
	}
	slices.SortStableFunc(servers, func(a, b *domain.WireGuardConfig) int { return cmp.Compare(rank(a), rank(b)) })
	cfg := servers[0]
	for _, s := range servers {
		if !slices.Contains(cfg.Endpoints, s.Peer.Endpoint) {
			cfg.Endpoints = append(cfg.Endpoints, s.Peer.Endpoint)
			cfg.Logins = append(cfg.Logins, s.Login())
		}
	}
	return cfg, nil
}

// nasnetServer reads the login to one server through the same parser a pasted
// file goes through, so a reply can't carry more than a file could.
func nasnetServer(w nasnetapi.WireGuard) (*domain.WireGuardConfig, error) {
	if strings.TrimSpace(w.Config) == "" {
		return nil, errNoWireGuard
	}
	cfg, err := domain.ParseWireGuardConf(w.Config)
	if err != nil {
		return nil, fmt.Errorf("%w: %w", errBadNasNetVPN, err)
	}
	if w.PrivateKey != "" {
		cfg.PrivateKey = w.PrivateKey
	}
	if w.PresharedKey != "" {
		cfg.Peer.PresharedKey = w.PresharedKey
	}
	if w.MTU > 0 {
		cfg.MTU = w.MTU
	}
	if w.Keepalive > 0 {
		cfg.Peer.PersistentKeepalive = w.Keepalive
	}
	host, port, _ := net.SplitHostPort(strings.ToLower(cfg.Peer.Endpoint))
	if w.Server != "" {
		host = w.Server
	}
	if host == "" {
		return nil, fmt.Errorf("%w: it names no server", errBadNasNetVPN)
	}
	if w.Port > 0 {
		port = strconv.Itoa(w.Port)
	} else if port == "" {
		port = strconv.Itoa(nasnetDefaultPort)
	}
	cfg.Peer.Endpoint = net.JoinHostPort(host, port)
	// Notices explain a paste to the person who pasted it.
	cfg.Notices, cfg.SuggestedName = nil, ""
	if err := domain.ValidateWireGuardConfig(&cfg); err != nil {
		return nil, fmt.Errorf("%w: %w", errBadNasNetVPN, err)
	}
	if !domain.CoversDefaultRoute(cfg.Peer.AllowedIPs) {
		return nil, fmt.Errorf("%w: it doesn't carry all traffic", errBadNasNetVPN)
	}
	return &cfg, nil
}

func (u *networkUsecase) nasnetDeviceID() (string, error) {
	if u.NasNetDeviceID == nil {
		return "", nasnetapi.ErrNoSecret
	}
	return u.NasNetDeviceID()
}

// deviceHash tells machines apart without storing the ID itself.
func deviceHash(id string) string {
	sum := sha256.Sum256([]byte(id))
	return hex.EncodeToString(sum[:8])
}

// nasnetReason is a failure in words for the person, who can't act on more.
func nasnetReason(err error) string {
	var api *nasnetapi.APIError
	switch {
	case errors.Is(err, nasnetapi.ErrNoSecret):
		return "This build can't get a NasNet VPN. Install an official release."
	case errors.Is(err, errNoWireGuard):
		return "NasNet has no WireGuard VPN for this router."
	case errors.Is(err, errBadNasNetVPN):
		return "NasNet sent a VPN this router can't use."
	case errors.Is(err, errNoNasNetLine):
		return "No internet line is connected yet."
	case errors.Is(err, errNasNetUnreachable):
		return "Couldn't reach NasNet over any line."
	case errors.As(err, &api):
		switch api.Status {
		case http.StatusUnauthorized, http.StatusForbidden:
			return "NasNet didn't accept this router."
		case http.StatusTooManyRequests:
			return "NasNet is busy."
		}
		return fmt.Sprintf("NasNet answered with an error (%d).", api.Status)
	}
	return "Couldn't set up the NasNet VPN: " + err.Error() + "."
}

func (u *networkUsecase) nasnetKickCh() chan struct{} {
	u.nasnetKickOnce.Do(func() { u.nasnetKick = make(chan struct{}, 1) })
	return u.nasnetKick
}

// kickNasNet wakes the loop. A dropped kick is fine: one is already waiting.
func (u *networkUsecase) kickNasNet() {
	select {
	case u.nasnetKickCh() <- struct{}{}:
	default:
	}
}

// emitNasNet announces a change, not a retry: one every two minutes would push
// the flow page's real history out.
func (u *networkUsecase) emitNasNet(before, after *domain.NasNetVPN) {
	if before.Status == after.Status && before.Reason == after.Reason && before.ProfileID == after.ProfileID {
		return
	}
	u.emit(events.EventVPNNasNet, map[string]any{
		"status": string(after.Status), "reason": after.Reason, "profile_id": after.ProfileID,
	})
}
