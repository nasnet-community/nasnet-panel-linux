package usecase

import (
	"context"
	"errors"
	"slices"
	"strings"
	"time"

	coreDomain "github.com/nasnet-community/nasnet-panel-linux/internal/core/domain"
	nodeDomain "github.com/nasnet-community/nasnet-panel-linux/internal/node/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/setup/system"
	sniDomain "github.com/nasnet-community/nasnet-panel-linux/internal/sni/domain"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/acme"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/logger"
)

const (
	portsEvery  = time.Minute
	portTimeout = 30 * time.Second
)

// KeepOpen names the ports the panel itself needs. They are never closed, even
// while nothing listens on them yet.
func (s *ServerSetup) KeepOpen(ports ...int) {
	s.books.Lock()
	defer s.books.Unlock()
	s.keep = append(s.keep, ports...)
}

// InboundsChanged closes what a deleted or moved connection leaves open.
func (s *ServerSetup) InboundsChanged(ctx context.Context) error {
	// The browser may be gone before the firewall has answered.
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), portTimeout)
	defer cancel()
	return s.closeUnused(ctx)
}

// watchPorts catches what no change of a connection tells: a certificate that
// is gone, or a firewall that didn't answer the last time. The first look waits
// too, since not every program has its port right after a boot.
func (s *ServerSetup) watchPorts(ctx context.Context) {
	tick := time.NewTicker(s.portsEvery)
	defer tick.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
			if err := s.InboundsChanged(ctx); err != nil {
				logger.GetLogger().WithError(err).Debug("[Setup] A port nothing needs is still open")
			}
		}
	}
}

// closeUnused closes the ports the setup opened that nothing needs any more. A
// run under way has its own list, so its ports are safe from this.
func (s *ServerSetup) closeUnused(ctx context.Context) error {
	s.books.Lock()
	defer s.books.Unlock()
	l, err := s.readLedger(ctx)
	if err != nil || len(l.Ports) == 0 {
		return err
	}
	needed, err := s.neededPorts(ctx)
	if err != nil {
		return err
	}
	var left []system.Rule
	var failed []error
	stuck := map[system.Port]bool{}
	for _, r := range l.Ports {
		if stuck[r.Port] || needed(r.Port) || s.inUse(r.Port) {
			left = append(left, r)
			continue
		}
		if err := s.d.Firewall.Remove(ctx, r); err != nil {
			failed, stuck[r.Port] = append(failed, err), true
			left = append(left, r)
			continue
		}
		logger.GetLogger().WithField("tool", r.Tool).Infof("[Setup] Closed port %s; nothing needs it any more", r.Port)
	}
	if len(left) < len(l.Ports) {
		l.Ports = left
		failed = append(failed, s.saveLedger(ctx, l))
	}
	return errors.Join(failed...)
}

// neededPorts tells which ports a connection, a tunnel or a certificate still needs. Port
// 80 stays for as long as a certificate renews itself: that check comes in there.
func (s *ServerSetup) neededPorts(ctx context.Context) (func(system.Port) bool, error) {
	inbounds, err := s.d.Nodes.ListInbounds(ctx, s.d.Nodes.LocalNodeID())
	if err != nil {
		return nil, err
	}
	tunnels, err := s.d.Tunnels.ListInbounds(ctx, s.d.Nodes.LocalNodeID())
	if err != nil {
		return nil, err
	}
	certs, err := s.d.Certs.List(ctx)
	if err != nil {
		return nil, err
	}
	// One that is only turned off keeps its port.
	var ports []system.Port
	for _, in := range inbounds {
		on, err := portsOf(in)
		if err != nil {
			return nil, err
		}
		ports = append(ports, on...)
	}
	for _, t := range tunnels {
		ports = append(ports, tunnelPort(t))
	}
	renews := slices.ContainsFunc(certs, renewsOverPort80)
	return func(p system.Port) bool {
		return renews && p == acmePort || slices.ContainsFunc(ports, func(o system.Port) bool { return o.Covers(p) })
	}, nil
}

func renewsOverPort80(c *sniDomain.SNI) bool {
	return c.IsAutoIssued && c.AutoRenew && c.ChallengeType == acme.ChallengeHTTP01
}

// PortFree is asked before a connection takes its port. Of a range only the
// first port matters: Xray does without the others.
func (s *ServerSetup) PortFree(ctx context.Context, in *nodeDomain.Inbound) error {
	for _, proto := range inboundProtos(in) {
		p := system.Port{Number: in.Port, Proto: proto}
		if p == acmePort {
			certs, err := s.d.Certs.List(ctx)
			if err != nil {
				return err
			}
			if slices.ContainsFunc(certs, renewsOverPort80) {
				return &stepError{message: "Port 80 has to stay free: this server's certificate renews itself over it."}
			}
		}
		// On one address only, the same port can be free there.
		if in.Listen != "" && in.Listen != "0.0.0.0" && in.Listen != "::" {
			continue
		}
		// Xray may hold it for what is being changed right now.
		if name, held := s.d.Ports.Holder(p); held && !strings.HasPrefix(name, "xray") {
			return &stepError{message: portTaken(in.Port, name), holder: name}
		}
	}
	return nil
}

// portsOf is every port and range a connection may listen on.
func portsOf(in *nodeDomain.Inbound) ([]system.Port, error) {
	var out []system.Port
	for _, proto := range inboundProtos(in) {
		first := system.Port{Number: in.Port, Proto: proto}
		var more []system.Port
		if ranges := strings.ReplaceAll(in.PortRange, " ", ""); ranges != "" {
			for _, part := range strings.Split(ranges, ",") {
				var p system.Port
				if err := p.UnmarshalText([]byte(part + "/" + proto)); err != nil {
					return nil, err
				}
				more = append(more, p)
			}
		}
		if !slices.ContainsFunc(more, func(p system.Port) bool { return p.Covers(first) }) {
			out = append(out, first)
		}
		out = append(out, more...)
	}
	return out, nil
}

func tunnelPort(t *coreDomain.CoreInbound) system.Port {
	return system.Port{Number: t.Port, Proto: "tcp"}
}

// inUse is the panel's own port, or one another program has taken since: SSH,
// for one, must never be shut out.
func (s *ServerSetup) inUse(p system.Port) bool {
	if slices.ContainsFunc(s.keep, func(n int) bool { return p.Covers(system.Port{Number: n, Proto: p.Proto}) }) {
		return true
	}
	if p.Last != 0 && p.Proto == "udp" {
		// Every program that sends something over UDP has a port in there for a moment.
		return false
	}
	_, held := s.d.Ports.Holder(p)
	return held
}

// reopenPorts: ufw and firewalld save their rules, plain nftables forgets a
// rule at the next reboot, so the panel adds it again.
func (s *ServerSetup) reopenPorts(ctx context.Context) {
	s.books.Lock()
	defer s.books.Unlock()
	log := logger.GetLogger()
	l, err := s.readLedger(ctx)
	if err != nil || len(l.Ports) == 0 || s.d.Firewall.Detect(ctx) != system.ToolNftables {
		return
	}
	needed, err := s.neededPorts(ctx)
	if err != nil {
		log.WithError(err).Warn("[Setup] Can't tell which ports to open again")
		return
	}
	for _, r := range l.Ports {
		if r.Tool != system.ToolNftables || !needed(r.Port) {
			continue
		}
		if err := s.reopen(ctx, r.Port); err != nil {
			log.WithError(err).Warnf("[Setup] Port %s couldn't be opened again", r.Port)
		}
	}
}

func (s *ServerSetup) reopen(ctx context.Context, p system.Port) error {
	rules, err := s.d.Firewall.Missing(ctx, system.ToolNftables, p)
	for _, r := range rules {
		err = errors.Join(err, s.d.Firewall.Add(ctx, r))
	}
	return err
}
