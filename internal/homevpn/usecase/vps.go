package usecase

import (
	"context"
	"errors"
	"net/netip"
	"time"

	"github.com/nasnet-community/nasnet-panel-linux/internal/homevpn/domain"
	nodeDomain "github.com/nasnet-community/nasnet-panel-linux/internal/node/domain"
	nodeUC "github.com/nasnet-community/nasnet-panel-linux/internal/node/usecase"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/logger"
)

const (
	vpsName     = "VPS in Iran"
	vpsCountry  = "IR"
	defaultSSH  = 22
	defaultUser = "root"
	// agentPort and apiPort are what a node starts with. The install says which
	// one it really took.
	agentPort, apiPort = 50051, 10085
)

func newVPS(at domain.VPSRequest) *vps {
	ip, _ := netip.ParseAddr(at.Address) // checked before
	v := &vps{VPSInstalled: domain.VPSInstalled{Address: ip}}
	v.way(at.SSHPort, at.User)
	return v
}

// way is how to sign in, with what most servers use where nothing is said.
func (v *vps) way(port int, user string) {
	if port == 0 {
		port = defaultSSH
	}
	if user == "" {
		user = defaultUser
	}
	v.SSHPort, v.User = port, user
}

// access is the way into the VPS, with the login from memory.
func (s *Service) access(on vps) (domain.VPSAccess, error) {
	a, ok := s.logins.at(on.Address.String())
	if !ok {
		return a, domain.Fail(domain.CodeVPSLoginGone, nil, nil)
	}
	if on.HostKey != "" {
		a.HostKey = on.HostKey // pinned since the first time
	}
	return a, nil
}

// signIn looks at the VPS once more: the check may be half an hour old.
func (s *Service) signIn(ctx context.Context) (domain.StepState, string, error) {
	j := s.now().Job
	on := j.New.VPS
	if on.Ready {
		return domain.StepOK, "", nil
	}
	a, err := s.access(*on)
	if err != nil {
		return "", "", err
	}
	if err := s.cleaned(ctx); err != nil {
		return "", "", err
	}
	var look domain.VPSCheck
	err = s.overLine(ctx, 0, "", func(ctx context.Context, dial domain.DialFunc) (err error) {
		a.Dial = dial
		look, err = s.p.VPS.LookAtVPS(ctx, a, j.Request.Port)
		return err
	})
	if err != nil {
		return "", "", err
	}
	// An install that was cut short by a restart looks like somebody else's.
	if ours := j.New.NodeID != 0 && look.Result == domain.VPSHasAgent; !ours {
		if err := unfit(look); err != nil {
			return "", "", err
		}
	}
	err = s.saveJob(ctx, func(j *job) {
		v := j.New.VPS
		v.HostKey, v.SSHPort, v.User = look.HostKey, a.SSHPort, a.User
		if j.New.Port = look.Port; j.Request.Port != 0 {
			j.New.Port = j.Request.Port
		}
		if j.New.Port == 0 {
			j.New.Port = defaultWeb
		}
	})
	return domain.StepOK, "", err
}

// unfit turns the look at a VPS into what a person can do about it.
func unfit(look domain.VPSCheck) error {
	why := func(text string) error { return domain.Fail(domain.CodeVPSUnfit, domain.Params{"why": text}, nil) }
	switch look.Result {
	case domain.VPSReady:
		return nil
	case domain.VPSUnreachable:
		return domain.Fail(domain.CodeVPSUnreachable, nil, nil)
	case domain.VPSLoginFailed:
		return domain.Fail(domain.CodeVPSLogin, nil, nil)
	case domain.VPSHostKeyChanged:
		return domain.Fail(domain.CodeVPSHostKey, nil, nil)
	case domain.VPSHasAgent:
		return domain.Fail(domain.CodeVPSInUse, nil, nil)
	case domain.VPSNeedsRoot:
		return why("this user has no admin rights")
	case domain.VPSHasXray:
		return why("Xray already runs on it")
	case domain.VPSNoSpace:
		return why("no room left")
	case domain.VPSMissingTool:
		return why("a program it needs is missing")
	case domain.VPSForeign:
		return why("its address is not in Iran")
	}
	return why("this system isn't supported")
}

// overLine is OverHomeLine with patience for a network that changes.
func (s *Service) overLine(ctx context.Context, port uint, peer string, do func(context.Context, domain.DialFunc) error) error {
	return s.patiently(ctx, func() error {
		return s.p.Lines.OverHomeLine(ctx, domain.LinePick{InterfaceID: port, Peer: peer}, do)
	})
}

// install puts our part on the VPS. Its row comes first, the agent needs it.
func (s *Service) install(ctx context.Context) (domain.StepState, string, error) {
	j := s.now().Job
	on := j.New.VPS
	if on.Ready {
		return domain.StepOK, "", s.tellAgentPort(ctx, j.New)
	}
	a, err := s.access(*on)
	if err != nil {
		return "", "", err
	}
	node, err := s.vpsNode(ctx, j.New)
	if err != nil {
		return "", "", err
	}
	// Written down before: the power may go in the middle of it.
	if err := s.saveJob(ctx, func(j *job) { j.New.VPS.Begun = true }); err != nil {
		return "", "", err
	}
	var got domain.VPSInstalled
	begun := on.Begun
	err = s.overLine(ctx, 0, "", func(ctx context.Context, dial domain.DialFunc) (err error) {
		a.Dial = dial
		got, err = s.p.VPS.InstallOnVPS(ctx, domain.VPSInstall{Access: a, NodeID: node.ID, Port: j.New.Port}, s.progress)
		if err != nil && !errors.Is(err, domain.ErrUntouched) {
			begun = leftSomething(err)
		}
		return err
	})
	if err != nil {
		s.mustSave(ctx, func(v *saved) { v.Job.New.VPS.Begun = begun })
		return "", "", err
	}
	err = s.save(ctx, func(v *saved) {
		v.Job.New.VPS = &vps{VPSInstalled: got, Ready: true}
		v.Cleaned = without(v.Cleaned, node.ID)
		v.forget(got.Address) // what was left there is replaced
	})
	if err != nil {
		return "", "", err
	}
	return domain.StepOK, "", s.tellAgentPort(ctx, s.now().Job.New)
}

// leftSomething is whether a failed install couldn't clean up behind itself.
func leftSomething(err error) bool {
	code := domain.ProblemOf(err).Code
	return code == domain.CodeVPSUnreachable || code == domain.CodeInternal
}

// tellAgentPort puts the port the install took into the node's row.
func (s *Service) tellAgentPort(ctx context.Context, sv server) error {
	node, err := s.d.Nodes.GetNode(ctx, sv.NodeID)
	if err != nil || sv.VPS.AgentPort == 0 || node.AgentPort == sv.VPS.AgentPort {
		return err
	}
	node.AgentPort = sv.VPS.AgentPort
	return s.d.Nodes.UpdateNode(ctx, node)
}

// vpsNode is the row of the VPS, made once.
func (s *Service) vpsNode(ctx context.Context, sv server) (*nodeDomain.Node, error) {
	address := sv.VPS.Address.String()
	if sv.NodeID != 0 {
		if node, err := s.d.Nodes.GetNode(ctx, sv.NodeID); err == nil {
			return node, nil
		}
	}
	list, err := s.d.Nodes.ListNodes(ctx)
	if err != nil {
		return nil, err
	}
	var node *nodeDomain.Node
	for _, n := range list {
		if n.IP == address && n.Name == vpsName {
			node = n // made right before a power cut
		}
	}
	if node == nil {
		if node, err = s.d.Nodes.CreateNode(ctx, vpsName, address, vpsCountry, "", apiPort, agentPort, nodeDomain.ConnectModeDirect, false, false); err != nil {
			return nil, err
		}
	}
	return node, s.saveJob(ctx, func(j *job) { j.New.NodeID = node.ID })
}

// connect opens this router's own connection to the VPS, which people's
// traffic comes back through.
func (s *Service) connect(ctx context.Context) (domain.StepState, string, error) {
	if err := s.openTunnel(ctx, s.now().Job.New, s.noteJob(ctx)); err != nil {
		return "", "", err
	}
	until := time.Now().Add(s.waits.tunnel)
	for {
		up, _, err := s.tunnelState(ctx, s.now().Job.New, true)
		if err != nil {
			logger.GetLogger().WithError(err).Warn("[HomeVPN] Can't tell if the VPS is connected")
		}
		if up {
			return domain.StepOK, "", nil
		}
		if time.Now().After(until) {
			return "", "", domain.Fail(domain.CodeTunnelDown, nil, err)
		}
		select {
		case <-ctx.Done():
			return "", "", ctx.Err()
		case <-time.After(s.waits.every):
		}
	}
}

// note saves a change of the server somebody works on.
type note func(change func(*server)) error

func (s *Service) noteServer(ctx context.Context) note {
	return func(change func(*server)) error { return s.saveServer(ctx, change) }
}

func (s *Service) noteJob(ctx context.Context) note {
	return func(change func(*server)) error {
		return s.saveJob(ctx, func(j *job) { change(&j.New) })
	}
}

// tunnel writes down which one it is.
func (v *server) tunnel(t *nodeUC.ReverseTunnelView, line domain.LineStatus) {
	v.TunnelID, v.PortalTag, v.BridgeTag = t.ID, t.PortalTag, t.BridgeTag
	if line.Outside.IsValid() {
		v.Home = line.Outside.String()
	}
}

func (s *Service) tunnelOf(ctx context.Context, sv server) (*nodeUC.ReverseTunnelView, error) {
	list, err := s.d.Nodes.ListReverseTunnels(ctx, sv.NodeID)
	if err != nil {
		return nil, err
	}
	for _, t := range list {
		if t.PortalInboundID != nil && *t.PortalInboundID == sv.InboundID {
			return t, nil
		}
	}
	return nil, nil
}

// openTunnel makes the tunnel, or takes the one that is there, and sends both
// configs. Their rules are built from its tags, so those are saved before.
func (s *Service) openTunnel(ctx context.Context, sv server, save note) error {
	line, err := s.p.Lines.LookAtHomeLine(ctx)
	if err != nil {
		return err
	}
	t, err := s.tunnelOf(ctx, sv)
	if err != nil {
		return err
	}
	if t == nil {
		vpsID, inbound, router := sv.NodeID, sv.InboundID, s.d.Nodes.LocalNodeID()
		t, err = s.d.Nodes.CreateReverseTunnel(nodeUC.ContextWithSkipPush(ctx), &nodeDomain.ReverseTunnel{
			Name: connectionName, PortalNodeID: &vpsID, PortalInboundID: &inbound, InboundTags: []string{sv.Tag}, BridgeNodeID: &router,
		})
		if err != nil {
			return err
		}
	}
	if err := save(func(v *server) { v.tunnel(t, line) }); err != nil {
		return err
	}
	for _, id := range []uint{sv.NodeID, s.d.Nodes.LocalNodeID()} {
		if err := s.d.Xray.PushConfigViaAgent(ctx, id); err != nil {
			return err
		}
	}
	return nil
}

// tunnelState says if this router is connected to the VPS, and since when.
func (s *Service) tunnelState(ctx context.Context, sv server, look bool) (up bool, since *time.Time, err error) {
	if look {
		if err := s.d.Nodes.SyncSingleNodeByID(ctx, sv.NodeID); err != nil {
			return false, nil, err
		}
	}
	t, err := s.tunnelOf(ctx, sv)
	if err != nil || t == nil {
		return false, nil, err
	}
	return connected(t, s.d.Now()), t.StateSince, nil
}
