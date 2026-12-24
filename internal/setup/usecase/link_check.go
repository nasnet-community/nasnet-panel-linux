package usecase

import (
	"context"
	"errors"
	"fmt"
	"net"
	"net/netip"
	"net/url"
	"strconv"
	"strings"
	"time"

	nodeDomain "github.com/nasnet-community/nasnet-panel-linux/internal/node/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/setup/domain"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/logger"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/wgkey"
)

const (
	queueWait   = 15 * time.Second
	linkTimeout = 45 * time.Second
	linkTries   = 4
)

// errUntested is a link nobody could try, which says nothing about the link.
var errUntested = errors.New("no site to try the link with")

// tryLink uses the very link that goes into the QR code, as the phone will.
// Its address is compared, not dialled: many servers can't reach themselves by
// their public one.
func (j *job) tryLink(ctx context.Context) error {
	link, at := j.result.Link, LinkAddress(j.result.Link)
	host, port, err := net.SplitHostPort(at)
	if err != nil {
		return errors.New("the link has no address in it")
	}
	if want := j.plan.Address.Value; !sameHost(host, want) || port != strconv.Itoa(j.plan.Connection.Port) {
		return fmt.Errorf("the link goes to %s, not to %s", at, net.JoinHostPort(want, strconv.Itoa(j.plan.Connection.Port)))
	}
	in, err := j.s.d.Nodes.GetInbound(ctx, j.inboundID)
	if err != nil {
		return err
	}
	switch j.plan.Connection.Type {
	case domain.TypeWireGuard:
		// A handshake would count as the phone's.
		return j.matchDevice(ctx, in)
	case domain.TypeVLESSReality:
		if err := MatchReality(link, in); err != nil {
			return err
		}
	}

	// The queue takes a new person off the running Xray and puts them back.
	j.s.waitForQueue(ctx, j.result.SubscriptionID)
	tryCtx, cancel := context.WithTimeout(ctx, linkTimeout)
	defer cancel()
	first := j.target
	if first == "" {
		if first, err = j.s.cover.pick(tryCtx); err != nil {
			return fmt.Errorf("%w: %w", errUntested, err)
		}
	}
	local := strings.Replace(link, "@"+at, "@"+net.JoinHostPort("127.0.0.1", port), 1)
	return j.s.tryAt(ctx, tryCtx, local, first+":443", func() (string, error) {
		second, err := j.s.cover.other(tryCtx, first)
		return second + ":443", err
	})
}

// TryLink tries a person's link with one site only, for the VPN server on a
// router: other sites may not have a way out there yet. tested is false when it
// can't be told whose fault it was.
func (s *ServerSetup) TryLink(ctx context.Context, subID uint, link, site string) (tested bool, err error) {
	s.waitForQueue(ctx, subID)
	tryCtx, cancel := context.WithTimeout(ctx, linkTimeout)
	defer cancel()
	err = s.tryAt(ctx, tryCtx, link, site, nil)
	return !errors.Is(err, errUntested), err
}

// tryAt tries the link with a site, and in turns with another one if there is any.
func (s *ServerSetup) tryAt(ctx, tryCtx context.Context, link, first string, another func() (string, error)) (err error) {
	sites, refused := []string{first}, 0
	for i := range linkTries {
		var ours bool
		if ours, err = s.tryOnce(tryCtx, link, sites[i%len(sites)]); err == nil {
			return nil
		}
		if ours {
			refused++
		}
		if i == 0 && another != nil {
			if second, err := another(); err == nil {
				sites = append(sites, second)
			}
		}
		select {
		case <-tryCtx.Done():
		case <-time.After(s.linkEvery):
		}
	}
	if ctx.Err() != nil {
		return ctx.Err()
	}
	// Once can be Xray still starting.
	if refused > 1 {
		return withoutLink(err, link)
	}
	return fmt.Errorf("%w: %w", errUntested, withoutLink(err, link))
}

// tryOnce tries the link, and at the same time the site without it. Only when
// the site is fine was it this server that turned the link away.
func (s *ServerSetup) tryOnce(ctx context.Context, link, site string) (ours bool, err error) {
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	waits := make(chan error, 1)
	go func() { waits <- s.d.Waits(ctx, site) }()
	if err := s.d.TryLink(ctx, link, site); err != nil {
		return <-waits == nil, err
	}
	return false, nil
}

func (s *ServerSetup) waitForQueue(ctx context.Context, subID uint) {
	ctx, cancel := context.WithTimeout(ctx, queueWait)
	defer cancel()
	for {
		busy, err := s.d.Queued(ctx, subID)
		if err != nil {
			logger.GetLogger().WithError(err).Warn("[Setup] Can't tell if the queue is done with the new person")
			return
		}
		if !busy {
			return
		}
		select {
		case <-ctx.Done():
			return
		case <-time.After(s.linkEvery):
		}
	}
}

// MatchReality catches what a try doesn't show: a phone app can wait forever on
// a wrong transport.
func MatchReality(link string, in *nodeDomain.Inbound) error {
	u, err := url.Parse(link)
	if err != nil {
		return errors.New("the link can't be read")
	}
	r, t := in.GetRealitySettingsOrDefault(), in.TransportSettings
	if t == nil {
		t = &nodeDomain.TransportSettings{}
	}
	site := "" // the later ones are for old links
	if len(r.ServerNames) > 0 {
		site = r.ServerNames[0]
	}
	q := u.Query()
	for _, c := range []struct{ what, got, want string }{
		{"transport", q.Get("type"), in.Network},
		{"security", q.Get("security"), in.Security},
		{"flow", q.Get("flow"), in.UserFlow()},
		{"path", q.Get("path"), t.Path},
		{"mode", q.Get("mode"), t.Mode},
		{"site name", q.Get("sni"), site},
		{"public key", q.Get("pbk"), r.PublicKey},
		{"short ID", q.Get("sid"), r.ShortID},
	} {
		if c.got != c.want {
			return fmt.Errorf("the %s in the link is %q, the connection has %q", c.what, c.got, c.want)
		}
	}
	return nil
}

func (j *job) matchDevice(ctx context.Context, in *nodeDomain.Inbound) error {
	wrong := errors.New("the keys in the link aren't the ones on the server")
	u, err := url.Parse(j.result.Link)
	if err != nil || u.User == nil || in.WireGuardSettings == nil {
		return wrong
	}
	server, err := wgkey.PublicKey(in.WireGuardSettings.SecretKey)
	if err != nil {
		return err
	}
	phone, err := wgkey.PublicKey(u.User.Username())
	if err != nil || u.Query().Get("publickey") != server {
		return wrong
	}
	devices, err := j.s.d.Devices.ListDevices(ctx, j.result.SubscriptionID)
	if err != nil {
		return err
	}
	for _, d := range devices {
		ip, _, _ := strings.Cut(u.Query().Get("address"), "/")
		if d.PublicKey == phone && d.InboundID == in.ID && d.AssignedIP == ip && d.PresharedKey == u.Query().Get("presharedkey") {
			return nil
		}
	}
	return wrong
}

// LinkAddress is the host:port of a share link. url.Parse would trip over the
// keys some links have in front of it.
func LinkAddress(link string) string {
	if i := strings.IndexAny(link, "?#"); i >= 0 {
		link = link[:i]
	}
	return strings.TrimSuffix(link[strings.LastIndex(link, "@")+1:], "/")
}

func sameHost(a, b string) bool {
	x, err := netip.ParseAddr(a)
	y, err2 := netip.ParseAddr(b)
	if err == nil && err2 == nil {
		return x == y
	}
	return strings.EqualFold(a, b)
}

// withoutLink keeps the person's keys out of the log.
func withoutLink(err error, link string) error {
	_, secret, _ := strings.Cut(link, "://")
	secret, _, _ = strings.Cut(secret, "@")
	return errors.New(strings.NewReplacer(link, "the link", secret, "…").Replace(err.Error()))
}
