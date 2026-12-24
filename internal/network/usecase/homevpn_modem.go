package usecase

import (
	"context"
	"fmt"
	"slices"

	homevpn "github.com/nasnet-community/nasnet-panel-linux/internal/homevpn/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/network/system"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/events"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/logger"
)

// homePortSource names our one port in the mapper and on the modem's own page.
const homePortSource = "vpn server"

func homePortKey(port uint16) pmLeaseKey { return pmLeaseKey{Proto: "tcp", Port: port} }

func (u *networkUsecase) portOnModem() uint16 {
	u.homeVPN.mu.Lock()
	defer u.homeVPN.mu.Unlock()
	return u.homeVPN.port
}

// wantOnModem sets the port and gives the one before.
func (u *networkUsecase) wantOnModem(port uint16) uint16 {
	u.homeVPN.mu.Lock()
	defer u.homeVPN.mu.Unlock()
	was := u.homeVPN.port
	u.homeVPN.port = port
	return was
}

// withHomePort adds our port to what a line should hold. If something else asks
// for the same one, ours decides: it can't be a different port outside.
func withHomePort(desired []pmDesired, port uint16) []pmDesired {
	d := pmDesired{key: homePortKey(port), source: homePortSource, exact: true}
	out := slices.DeleteFunc(slices.Clone(desired), func(o pmDesired) bool { return o.key == d.key })
	return append(out, d)
}

func forwardTo(l *openedLine, port int) homevpn.Forward {
	return homevpn.Forward{Proto: "tcp", FromPort: port, ToAddress: l.addr.Addr().String(), ToPort: port}
}

// OpenModemPort opens the port and leaves it to the mapper to keep it open,
// also after an error or a no: when the power comes back the line has no address
// yet and the modem is still starting. Only CloseModemPort ends that.
func (u *networkUsecase) OpenModemPort(ctx context.Context, port int) (homevpn.OnModem, error) {
	if port < 1 || port > 65535 {
		return homevpn.OnModem{}, fmt.Errorf("there is no port %d", port)
	}
	u.homeVPN.pass.Lock()
	defer u.homeVPN.pass.Unlock()
	key := homePortKey(uint16(port))
	was := u.wantOnModem(key.Port)
	if err := u.refreshDoor(ctx); err != nil {
		logger.GetLogger().WithError(err).Warn("[PortMap] the firewall may drop the modem's answers")
	}
	up, err := u.pickUplink(ctx, nil, 0)
	if err != nil {
		return homevpn.OnModem{}, err
	}
	l := u.setUpLine(ctx, up)
	if !l.addr.IsValid() {
		return homevpn.OnModem{}, fmt.Errorf("no address on %s", up.IfName)
	}
	st := u.portMapStateFor(up.Key)
	u.adoptPortMapWAN(ctx, st, l.modemWAN())
	res := homevpn.OnModem{OpenedBy: homevpn.OpenedByPanel, Forward: forwardTo(l, port)}

	if h, name, ok := u.heldPort(st, key); ok && h.lease.External.Port() == key.Port {
		res.Name, res.Outside = name, h.lease.External.Addr()
	} else {
		if ok {
			_ = u.dropPort(ctx, st, key) // links can't carry another port outside
		}
		got, err := system.OpenPortMap(ctx, u.portMapper(), l.modemWAN(), "tcp", key.Port, "nasnet:"+homePortSource)
		if err != nil {
			return homevpn.OnModem{}, fmt.Errorf("ask the modem: %w", err)
		}
		res.Name, res.Outside = got.Model, got.OutsideIP
		if got.Open {
			u.keepPort(st, key, got.Lease, got.Model)
			res.Outside = got.Lease.External.Addr()
		} else {
			res.OpenedBy, res.Reason = byHand(got.Reason)
			logger.GetLogger().Infof("[PortMap] %s is not opened on the modem: %s %s", key, got.Reason, got.Detail)
		}
	}
	if was != 0 && was != key.Port {
		if err := u.dropPort(ctx, st, homePortKey(was)); err != nil {
			logger.GetLogger().WithError(err).Warn("[PortMap] the port from before is still open on the modem")
		}
	}
	return res, nil
}

// byHand says who opens the port when the modem didn't.
func byHand(reason string) (homevpn.OpenedBy, homevpn.ForwardReason) {
	if reason == system.PortMapReasonDirect {
		return homevpn.NoModem, ""
	}
	return homevpn.OpenedByHand, forwardReason(reason)
}

func forwardReason(reason string) homevpn.ForwardReason {
	switch reason {
	case system.PortMapReasonNoAnswer, system.PortMapReasonModemOffline:
		return homevpn.ForwardNoAnswer
	case system.PortMapReasonPortTaken:
		return homevpn.ForwardPortTaken
	}
	return homevpn.ForwardRefused
}

func (u *networkUsecase) heldPort(st *pmWANState, key pmLeaseKey) (h pmHeld, name string, ok bool) {
	u.pmMu.Lock()
	defer u.pmMu.Unlock()
	h, ok = st.held[key]
	return h, st.probe.Model, ok
}

// keepPort hands a fresh forward to the mapper, which renews it from now on.
func (u *networkUsecase) keepPort(st *pmWANState, key pmLeaseKey, l system.PortMapLease, model string) {
	u.pmMu.Lock()
	st.held[key] = pmHeld{lease: l, source: homePortSource}
	st.probe.Model, st.retry = model, pmRetry{}
	delete(st.failed, key)
	ifName := st.wan.IfName
	u.pmMu.Unlock()
	u.noteOutside(st, l.External.Addr())
	u.emit(events.EventPortMapAcquired, map[string]any{
		"if_name": ifName, "proto": key.Proto, "port": int(key.Port),
		"external": l.External.String(), "method": l.Method})
}

func (u *networkUsecase) dropPort(ctx context.Context, st *pmWANState, key pmLeaseKey) error {
	u.pmMu.Lock()
	h, ok := st.held[key]
	wan := st.wan
	delete(st.held, key)
	delete(st.failed, key)
	u.pmMu.Unlock()
	if !ok {
		return nil
	}
	return system.ClosePortMap(ctx, u.portMapper(), wan, h.lease)
}

// CloseModemPort takes the port back. With an error the modem still has it,
// until the forward runs out there.
func (u *networkUsecase) CloseModemPort(ctx context.Context) error {
	u.homeVPN.pass.Lock()
	defer u.homeVPN.pass.Unlock()
	port := u.wantOnModem(0)
	if port == 0 {
		return nil
	}
	if err := u.refreshDoor(ctx); err != nil {
		logger.GetLogger().WithError(err).Warn("[PortMap] could not close the firewall for the modem's answers")
	}
	up, err := u.pickUplink(ctx, nil, 0)
	if err != nil {
		return nil // the next pass gives back what a lost line held
	}
	defer u.kickPortMap() // the port may be wanted by the mapper's own list too
	return u.dropPort(ctx, u.portMapStateFor(up.Key), homePortKey(port))
}
