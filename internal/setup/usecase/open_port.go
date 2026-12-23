package usecase

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"

	auditDomain "github.com/nasnet-community/nasnet-panel-linux/internal/audit/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/setup/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/setup/system"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/logger"
	"gorm.io/gorm"
)

// OpenPort lets people through to a connection or tunnel added after the setup.
// The port is closed again once nothing needs it, like the setup's own.
func (s *ServerSetup) OpenPort(ctx context.Context, req domain.OpenPortRequest, by domain.Actor) (*domain.OpenPortResult, error) {
	// The browser may be gone before the firewall has answered.
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), portTimeout)
	defer cancel()
	// Read under the lock: deleted in the meantime, it would stay open for good.
	s.books.Lock()
	defer s.books.Unlock()
	if s.Run().Phase == domain.PhaseApplying {
		return nil, domain.ErrRunning
	}
	out, ports, err := s.savedPorts(ctx, req)
	if err != nil {
		return nil, err
	}
	if s.d.Role == domain.RoleRouter {
		// A router's own firewall already follows its connections.
		out.State = domain.PortAlreadyOpen
		return out, nil
	}
	tool := s.d.Firewall.Detect(ctx)
	if tool == system.ToolNone {
		out.State = domain.PortNoFirewall
		return out, nil
	}
	rules, bad, err := s.missingRules(ctx, tool, ports)
	switch {
	case errors.Is(err, system.ErrDenied):
		out.State, out.Detail = domain.PortDenied, fmt.Sprintf("%s on this server has a rule that refuses %s.", tool, portWords(bad))
		return out, nil
	case errors.Is(err, system.ErrPartlyOpen):
		out.State, out.Detail = domain.PortFailed, fmt.Sprintf("%s already has a rule for a part of %s. Open the rest there.", tool, portWords(bad))
		return out, nil
	case errors.Is(err, system.ErrUnreadable):
		byHand := make([]string, len(ports))
		for i, p := range ports {
			byHand[i] = tool.ByHand(p)
		}
		out.State, out.Detail = domain.PortFailed, cantRead(tool, byHand)
		return out, nil
	case err != nil:
		logger.GetLogger().WithError(err).Error("[Setup] The firewall's rules couldn't be read")
		out.State, out.Detail = domain.PortFailed, fmt.Sprintf("The rules of %s couldn't be read.", tool)
		return out, nil
	case len(rules) == 0:
		out.State = domain.PortAlreadyOpen
		return out, nil
	}
	bad, err = s.addRules(ctx, rules)
	if err != nil {
		return nil, err
	}
	if bad.Number != 0 {
		out.State, out.Detail = domain.PortFailed, fmt.Sprintf("%s didn't accept the rule for %s.", tool, portWords(bad))
		return out, nil
	}
	out.State = domain.PortOpened
	if s.d.State != nil {
		names := make([]string, len(ports))
		for i, p := range ports {
			names[i] = p.String()
		}
		s.d.State.audit(ctx, auditDomain.AuditSetupOpenPort, by, "", strings.Join(names, ", "))
	}
	return out, nil
}

func portWords(p system.Port) string {
	if p.Last != 0 {
		return "ports " + p.Numbers()
	}
	return "port " + p.Numbers()
}

// savedPorts are the ports of the saved row, whatever the request says.
func (s *ServerSetup) savedPorts(ctx context.Context, req domain.OpenPortRequest) (*domain.OpenPortResult, []system.Port, error) {
	var out domain.OpenPortResult
	var ports []system.Port
	var node uint
	var err error
	if req.TunnelID != 0 {
		t, e := s.d.Tunnels.GetInbound(ctx, req.TunnelID)
		if err = e; err == nil {
			node, out.Port, ports = t.NodeID, t.Port, []system.Port{tunnelPort(t)}
		}
	} else {
		in, e := s.d.Nodes.GetInbound(ctx, req.InboundID)
		if err = e; err == nil {
			node, out.Port = in.NodeID, in.Port
			ports, err = portsOf(in)
		}
	}
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, nil, domain.ErrNoSuchPort
	}
	if err != nil {
		return nil, nil, err
	}
	if node != s.d.Nodes.LocalNodeID() {
		return nil, nil, domain.ErrOtherServer
	}
	for _, p := range ports {
		if !slices.Contains(out.Protos, p.Proto) {
			out.Protos = append(out.Protos, p.Proto)
		}
	}
	return &out, ports, nil
}

// missingRules asks for every port before one is opened. bad is the port that
// can't be.
func (s *ServerSetup) missingRules(ctx context.Context, tool system.Tool, ports []system.Port) (rules []system.Rule, bad system.Port, err error) {
	for _, p := range ports {
		more, err := s.d.Firewall.Missing(ctx, tool, p)
		if err != nil {
			return nil, p, err
		}
		rules = withRules(rules, more)
	}
	return rules, bad, nil
}

// addRules writes the rules down and adds them, all or none. bad is the port
// the firewall turned down. The caller holds the books.
func (s *ServerSetup) addRules(ctx context.Context, rules []system.Rule) (bad system.Port, err error) {
	l, err := s.readLedger(ctx)
	if err != nil {
		return bad, err
	}
	before := slices.Clone(l.Ports)
	l.Ports = withRules(l.Ports, rules)
	if err := s.saveLedger(ctx, l); err != nil {
		return bad, err
	}
	for i, r := range rules {
		err := s.d.Firewall.Add(ctx, r)
		if err == nil {
			continue
		}
		log := logger.GetLogger().WithField("tool", r.Tool)
		log.WithError(err).Errorf("[Setup] Port %s couldn't be opened", r.Port)
		// The time for adding may be what ran out.
		ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), portTimeout)
		defer cancel()
		l.Ports = before
		for _, r := range rules[:i+1] {
			if err := s.d.Firewall.Remove(ctx, r); err != nil {
				log.WithError(err).Warnf("[Setup] Port %s couldn't be closed again", r.Port)
				l.Ports = withRules(l.Ports, []system.Rule{r})
			}
		}
		return r.Port, s.saveLedger(ctx, l)
	}
	return bad, nil
}
