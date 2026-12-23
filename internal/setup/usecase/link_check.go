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
	link, at := j.result.Link, linkAddress(j.result.Link)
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
		if err := matchReality(link, in); err != nil {
			return err
		}
	}

	// The queue takes a new person off the running Xray and puts them back.
	j.waitForQueue(ctx)
	tryCtx, cancel := context.WithTimeout(ctx, linkTimeout)
	defer cancel()
	first := j.target
	if first == "" {
		if first, err = j.s.cover.pick(tryCtx); err != nil {
			return fmt.Errorf("%w: %w", errUntested, err)
		}
	}
	local := strings.Replace(link, "@"+at, "@"+net.JoinHostPort("127.0.0.1", port), 1)
	sites, refused := []string{first}, 0
	for i := range linkTries {
		var ours bool
		if ours, err = j.tryOnce(tryCtx, local, sites[i%len(sites)]+":443"); err == nil {
			return nil
		}
		if ours {
			refused++
		}
		if i == 0 {
			if second, err := j.s.cover.other(tryCtx, first); err == nil {
				sites = append(sites, second)
			}
		}
		select {
		case <-tryCtx.Done():
		case <-time.After(j.s.linkEvery):
		}
	}
	if ctx.Err() != nil {
		return ctx.Err()
	}
	// Once can be Xray still starting.
	if refused > 1 {
		return withoutLink(err, local)
	}
	return fmt.Errorf("%w: %w", errUntested, withoutLink(err, local))
}

// tryOnce tries the link, and at the same time the site without it. Only when
// the site is fine was it this server that turned the link away.
func (j *job) tryOnce(ctx context.Context, link, site string) (ours bool, err error) {
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	waits := make(chan error, 1)
	go func() { waits <- j.s.d.Waits(ctx, site) }()
	if err := j.s.d.TryLink(ctx, link, site); err != nil {
		return <-waits == nil, err
	}
	return false, nil
}

func (j *job) waitForQueue(ctx context.Context) {
	ctx, cancel := context.WithTimeout(ctx, queueWait)
	defer cancel()
	for {
		busy, err := j.s.d.Queued(ctx, j.result.SubscriptionID)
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
		case <-time.After(j.s.linkEvery):
		}
	}
}

// matchReality catches what a try doesn't show: a phone app can wait forever on
// a wrong transport.
func matchReality(link string, in *nodeDomain.Inbound) error {
	u, err := url.Parse(link)
	if err != nil {
		return errors.New("the link can't be read")
	}
	r := in.GetRealitySettingsOrDefault()
	q := u.Query()
	for _, c := range []struct{ what, got, want string }{
		{"transport", q.Get("type"), in.Network},
		{"security", q.Get("security"), in.Security},
		{"flow", q.Get("flow"), in.UserFlow()},
		{"site name", q.Get("sni"), strings.Join(r.ServerNames, ",")},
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

// linkAddress is the host:port of a share link. url.Parse would trip over the
// keys some links have in front of it.
func linkAddress(link string) string {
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
