package usecase

import (
	"context"
	"math/rand/v2"
	"net/netip"
	"sync"
	"time"

	homevpn "github.com/nasnet-community/nasnet-panel-linux/internal/homevpn/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/network/system"
)

// hopTry connects with a short life over one line.
type hopTry func(ctx context.Context, to netip.AddrPort, ttl int) system.HopAnswer

// hopControl is an address nobody has, so the box in front has to pass it on.
var hopControl = netip.MustParseAddr("192.0.2.1")

// modemRange is what modems hand out at home. Providers use the bigger private
// ranges too.
var modemRange = netip.MustParsePrefix("192.168.0.0/16")

const (
	// Three tries of the kernel fit in: at 0, 1 and 3 seconds.
	hopWait = 3500 * time.Millisecond
	// ICMP answers are rationed, so everything is asked twice.
	hopPairs = 2
)

// hopPort is a port nobody forwards by hand.
func hopPort() uint16 { return uint16(49152 + rand.IntN(65536-49152)) }

func (u *networkUsecase) hopOver(l *openedLine) hopTry {
	return func(ctx context.Context, to netip.AddrPort, ttl int) system.HopAnswer {
		a, _ := u.lines().Hop(ctx, system.HopTry{IfName: l.path.IfName, Mark: l.mark,
			From: l.addr.Addr(), To: to, TTL: ttl, Wait: hopWait})
		return a
	}
}

// whoHolds finds out if the box in front of a line has the outside address
// itself. Every doubt ends in "unknown".
func whoHolds(ctx context.Context, try hopTry, line netip.Prefix, gateway, outside netip.Addr) homevpn.Shared {
	if !line.IsValid() || !gateway.IsValid() || !outside.IsValid() || outside == gateway || line.Contains(outside) {
		return homevpn.SharedUnknown
	}
	// One hop: the outside address, and one the box can't have, on the same port
	var theirs, control, next [hopPairs]system.HopAnswer
	var wg sync.WaitGroup
	for i := range hopPairs {
		port := hopPort()
		wg.Go(func() { theirs[i] = try(ctx, netip.AddrPortFrom(outside, port), 1) })
		wg.Go(func() { control[i] = try(ctx, netip.AddrPortFrom(hopControl, port), 1) })
	}
	wg.Wait()
	passedOn := false
	for i := range hopPairs {
		// A box that doesn't count hops, or answers for others, proves nothing
		if !control[i].Expired || control[i].From != gateway {
			continue
		}
		if theirs[i].Ended {
			// With other private addresses the box can be the provider's own NAT
			if !modemRange.Contains(line.Addr()) {
				return homevpn.SharedUnknown
			}
			return homevpn.SharedNo
		}
		passedOn = passedOn || (theirs[i].Expired && theirs[i].From == gateway)
	}
	if !passedOn {
		return homevpn.SharedUnknown
	}
	// It died in the box in front. That also happens on its way to a device at
	// home that gets all ports, so somebody past the box has to have seen it.
	for i := range hopPairs {
		wg.Go(func() { next[i] = try(ctx, netip.AddrPortFrom(outside, hopPort()), 2) })
	}
	wg.Wait()
	for _, a := range next {
		if a.From.IsValid() && !a.Ended && a.From != gateway && a.From != outside && !line.Contains(a.From) {
			return homevpn.SharedLikely
		}
	}
	return homevpn.SharedUnknown
}
