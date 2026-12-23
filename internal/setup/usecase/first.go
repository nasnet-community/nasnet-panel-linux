package usecase

import (
	"context"
	"time"

	nodeDomain "github.com/nasnet-community/nasnet-panel-linux/internal/node/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/setup/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/setup/system"
)

// First says whether the first person got through, and if not, how far they came.
func (s *ServerSetup) First(ctx context.Context, subID uint) (domain.FirstPhone, error) {
	out := domain.FirstPhone{Packets: -1}
	sub, err := s.d.Subs.GetByID(ctx, subID)
	if err != nil {
		return out, domain.ErrNoSuchPerson
	}
	accounts, err := s.d.Accounts.ListAccountsBySubscription(ctx, subID)
	if err != nil {
		return out, err
	}
	out.Bytes = sub.DataUsed
	out.Connected = sub.DataUsed > 0

	var seen *time.Time
	earliest := func(t *time.Time) {
		if t != nil && !t.IsZero() && (seen == nil || t.Before(*seen)) {
			seen = t
		}
	}
	var in *nodeDomain.Inbound
	wireguard := false
	for _, a := range accounts {
		earliest(a.LastActivityAt)
		if a.Inbound == nil {
			continue
		}
		wireguard = wireguard || a.Inbound.Protocol == "wireguard"
		if s.d.Online != nil && s.d.Online(a.Email, a.Inbound.NodeID) {
			out.Connected = true
		}
		if in == nil && a.Inbound.NodeID == s.d.Nodes.LocalNodeID() {
			in = a.Inbound
		}
	}
	if wireguard {
		if devices, err := s.d.Devices.ListDevices(ctx, subID); err == nil {
			for _, d := range devices {
				earliest(d.LastSeen)
			}
		}
	}
	out.Connected = out.Connected || seen != nil

	var port system.Port
	if in != nil {
		port = system.Port{Number: in.Port, Proto: inboundProtos(in)[0]}
	} else if r := s.Run().Result; r != nil && r.SubscriptionID == subID {
		port = connections[r.Type].on(r.Port)[0]
	}
	now := s.d.Now()
	count := func() int64 {
		if port.Number == 0 {
			return -1
		}
		return s.d.Counter.Packets(ctx, port)
	}
	if out.Connected {
		a := s.arrived(subID, seen, now, count)
		text := a.at.UTC().Format(time.RFC3339)
		out.At, out.Packets, now = &text, a.packets, a.at
	} else {
		out.Packets = count()
	}
	out.PortReached = out.Connected || out.Packets > 0
	if wait := now.Sub(sub.CreatedAt); wait > 0 {
		out.SecondsWaiting = int64(wait.Seconds())
	}
	return out, nil
}

type arrival struct {
	at      time.Time
	packets int64
}

// arrived remembers the moment, since the stored activity time moves on with
// use, and takes the counter away: it has done its job.
func (s *ServerSetup) arrived(subID uint, seen *time.Time, now time.Time, count func() int64) arrival {
	s.mu.Lock()
	defer s.mu.Unlock()
	if a, ok := s.first[subID]; ok {
		return a
	}
	a := arrival{at: now, packets: count()}
	if seen != nil && seen.Before(now) {
		a.at = *seen
	}
	s.d.Counter.Stop()
	s.first[subID] = a
	return a
}
