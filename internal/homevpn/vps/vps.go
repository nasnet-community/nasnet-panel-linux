// Package vps puts the panel's part on a VPS over SSH and takes it away again.
package vps

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/netip"
	"slices"
	"time"

	"github.com/nasnet-community/nasnet-panel-linux/internal/homevpn/domain"
	nodeDomain "github.com/nasnet-community/nasnet-panel-linux/internal/node/domain"
	nodeUC "github.com/nasnet-community/nasnet-panel-linux/internal/node/usecase"
	"github.com/nasnet-community/nasnet-panel-linux/internal/remotenodes/agentops"
	"github.com/nasnet-community/nasnet-panel-linux/internal/remotenodes/model"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/agent"
)

// undoLimit is for a clean-up that starts when the job's own time is over.
const undoLimit = time.Minute

type Deps struct {
	Certs  Certs
	Nodes  Nodes
	Xray   XrayBuilds
	InIran func(ctx context.Context, a netip.Addr) bool
	// AgentDir has the agents this panel ships. Empty is bin/agent.
	AgentDir string
	Log      *slog.Logger // nil is slog.Default
}

// Nodes is the node service.
type Nodes interface {
	GetNode(ctx context.Context, id uint) (*nodeDomain.Node, error)
	GetNodeClient(ctx context.Context, id uint) (agent.NodeClient, error)
	AutoUpdateAgent(ctx context.Context, id uint, progress chan<- nodeUC.UpdateProgress) error
}

// server is agentops.Env. A test has its own.
type server interface {
	Probe(ctx context.Context, host string, port int) (string, error)
	Inspect(ctx context.Context, n model.Node, l agentops.Login, want ...[]int) (*agentops.Inspection, error)
	InstallAgent(ctx context.Context, n model.Node, l agentops.Login, o agentops.InstallOptions, p agentops.Progress) (agentops.InstallResult, error)
	InstallXray(ctx context.Context, n model.Node, p agentops.Progress) error
	UndoInstall(ctx context.Context, n model.Node, l agentops.Login, p agentops.Progress) error
	RemoveWithAgent(ctx context.Context, c agentops.FullAgent, n model.Node, took []byte, p agentops.Progress) error
}

// Installer is a usecase.VPSInstaller.
type Installer struct {
	d       Deps
	open    func(*agentops.Env) server
	waits   waits
	whereIs map[domain.VPSPart]string
}

func New(d Deps) *Installer {
	if d.AgentDir == "" {
		d.AgentDir = "bin/agent"
	}
	return &Installer{d: d, open: func(e *agentops.Env) server { return e }, waits: patient, whereIs: whereIs}
}

// visit is one VPS while it is worked on.
type visit struct {
	env    *agentops.Env
	srv    server
	node   model.Node
	secret domain.Login
	free   int // another port people could use, 0 for none
}

func (v *visit) login() agentops.Login {
	return agentops.Login{Password: v.secret.Password.Reveal(), PrivateKey: v.secret.Key.Reveal(), Passphrase: v.secret.KeyPassphrase.Reveal()}
}

// visit checks what can be checked from here, then reads the host key if none is pinned.
func (i *Installer) visit(ctx context.Context, a domain.VPSAccess) (*visit, error) {
	a.Address = a.Address.Unmap()
	switch {
	case !i.d.InIran(ctx, a.Address):
		return nil, unfit(domain.VPSForeign)
	case a.Login.Empty():
		return nil, unfit(domain.VPSLoginFailed)
	case a.Dial == nil:
		return nil, errors.New("no way out over the home internet line was given")
	}
	env, err := i.env(ctx)
	if err != nil {
		return nil, err
	}
	env.DialContext = a.Dial
	v := &visit{env: env, srv: i.open(env), secret: a.Login, node: model.Node{
		Name: "VPS", Host: a.Address.String(), SSHPort: a.SSHPort, SSHUser: a.User, SSHHostKey: a.HostKey,
	}}
	if v.node.SSHPort == 0 {
		v.node.SSHPort = 22
	}
	if v.node.SSHUser == "" {
		v.node.SSHUser = "root"
	}
	if v.node.SSHHostKey == "" {
		v.node.SSHHostKey, err = v.srv.Probe(ctx, v.node.Host, v.node.SSHPort)
	}
	return v, err
}

func (i *Installer) env(ctx context.Context) (*agentops.Env, error) {
	ca, err := newAuthority(ctx, i.d.Certs)
	if err != nil {
		return nil, err
	}
	return &agentops.Env{CA: ca, Profile: agentops.ProfileFull, AnyFirewall: true, Log: i.d.Log, LiveNode: func(id uint) (string, bool) {
		n, err := i.d.Nodes.GetNode(ctx, id)
		if err != nil || n == nil {
			return "", false
		}
		return n.Name, true
	}}, nil
}

func (i *Installer) LookAtVPS(ctx context.Context, a domain.VPSAccess, port int) (_ domain.VPSCheck, err error) {
	defer func() { err = tame(err) }()
	check := domain.VPSCheck{Address: a.Address.Unmap().String(), HostKey: a.HostKey}
	v, err := i.visit(ctx, a)
	if err == nil {
		check.HostKey = v.node.SSHHostKey
		err = i.look(ctx, v, port, &check)
	}
	if errors.Is(ctx.Err(), context.Canceled) {
		return check, ctx.Err()
	}
	var other *agentops.HostKeyChangedError
	if errors.As(err, &other) {
		check.HostKey = other.Got // for whoever says yes to the new one
	}
	if result, ok := resultOf(err); ok {
		check.Result = result
		return check, nil
	}
	return check, problem(ctx, err, "")
}

func (i *Installer) look(ctx context.Context, v *visit, port int, check *domain.VPSCheck) error {
	if port == 0 {
		port = peoplePorts()[0]
	}
	ports := append([]int{port}, without(peoplePorts(), port)...)
	found, err := v.srv.Inspect(ctx, v.node, v.login(), ports, agentPorts(defaultAgentPort))
	if err != nil {
		return err
	}
	check.System, check.Arch, check.Firewall = systemName(found.OS), found.Arch, string(found.Firewall)
	if err := i.judge(found); err != nil {
		return err
	}
	if slices.Contains(found.Ports, 0) {
		return unfit(domain.VPSUnsupported)
	}
	if check.Port = found.Ports[0]; check.Port != port {
		check.PortTakenBy = holder(found, port)
	}
	return nil
}

func (i *Installer) InstallOnVPS(ctx context.Context, in domain.VPSInstall, tell domain.Progress) (_ domain.VPSInstalled, err error) {
	touched := false
	defer func() {
		if err = tame(err); err != nil && !touched {
			err = errors.Join(err, domain.ErrUntouched)
		}
	}()
	var none domain.VPSInstalled
	v, err := i.visit(ctx, in.Access)
	if err != nil {
		return none, problem(ctx, err, "")
	}
	row, err := i.d.Nodes.GetNode(ctx, in.NodeID)
	if err != nil {
		return none, err
	}
	v.node.ID, v.node.Name, v.node.EntryPort = row.ID, row.Name, in.Port
	found, err := i.ready(ctx, v, row.AgentPort)
	if err != nil {
		return none, problem(ctx, err, "")
	}
	// both builds are here before anything changes there
	files, err := i.fetch(ctx, found.Arch)
	if err != nil {
		return none, problem(ctx, err, "the files it needs")
	}
	v.env.Files = files

	steps := &steps{tell: tell, total: files.size(), agentPort: v.node.AgentPort}
	v.env.Sent = steps.bytes
	res, err := v.srv.InstallAgent(ctx, v.node, v.login(), agentops.InstallOptions{NodeUUID: row.UUID}, steps.hear)
	touched = res.Changed
	if err == nil {
		err = v.srv.InstallXray(ctx, v.node, steps.hear)
	}
	var busy *agentops.PortInUseError
	if errors.As(err, &busy) && busy.Port == in.Port && v.free != 0 { // somebody was quicker
		err = v.portTaken(cmp.Or(busy.Process, someProgram), err)
	}
	if err != nil && res.Changed {
		return none, v.undo(ctx, err, steps.what())
	}
	if err != nil {
		return none, problem(ctx, err, steps.what())
	}
	return domain.VPSInstalled{
		Address: in.Access.Address.Unmap(), SSHPort: v.node.SSHPort, User: v.node.SSHUser, HostKey: v.node.SSHHostKey,
		NodeID: in.NodeID, AgentPort: v.node.AgentPort, Took: json.RawMessage(res.Took),
		OwnAddrs: ownAddrs(in.Access.Address.Unmap(), found.Addrs),
	}, nil
}

// ownAddrs starts with the address people use: behind a provider's NAT the VPS
// doesn't know that one.
func ownAddrs(first netip.Addr, others []netip.Addr) []netip.Addr {
	all := []netip.Addr{first}
	for _, a := range others {
		if a != first {
			all = append(all, a)
		}
	}
	return all
}

// ready looks at the VPS once more and settles the port the panel calls.
func (i *Installer) ready(ctx context.Context, v *visit, agentPort int) (*agentops.Inspection, error) {
	want := v.node.EntryPort
	found, err := v.srv.Inspect(ctx, v.node, v.login(), []int{want}, without(peoplePorts(), want), without(agentPorts(agentPort), want))
	if err != nil {
		return nil, err
	}
	if err := i.judge(found); err != nil {
		return nil, err
	}
	open := found.Ports[0] != 0
	v.free, v.node.AgentPort = found.Ports[1], found.Ports[2]
	switch {
	case v.node.AgentPort == 0, !open && v.free == 0:
		return nil, unfit(domain.VPSUnsupported)
	case !open:
		return nil, v.portTaken(cmp.Or(holder(found, want), "the VPS's firewall"), nil)
	}
	return found, nil
}

func (v *visit) portTaken(by string, cause error) error {
	return domain.Fail(domain.CodePortTaken, domain.Params{"port": v.node.EntryPort, "holder": by, "free": v.free}, cause)
}

// undo takes back a failed install, also when the job itself was stopped.
func (v *visit) undo(ctx context.Context, failed error, at string) error {
	uctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), undoLimit)
	defer cancel()
	err := v.srv.UndoInstall(uctx, v.node, v.login(), nil)
	if err == nil {
		return problem(ctx, stopped{failed}, at)
	}
	// "nothing is left" would be a lie now
	cause := fmt.Errorf("%w; and taking it back: %w", failed, err)
	if result, _ := resultOf(err); result == domain.VPSUnreachable {
		return errors.Join(ctx.Err(), domain.Fail(domain.CodeVPSUnreachable, nil, cause))
	}
	return errors.Join(ctx.Err(), domain.Fail(domain.CodeInternal, nil, cause))
}

func (i *Installer) RemoveFromVPS(ctx context.Context, was domain.VPSInstalled) (err error) {
	defer func() { err = tame(err) }()
	env, err := i.env(ctx)
	if err != nil {
		return err
	}
	c, err := i.d.Nodes.GetNodeClient(ctx, was.NodeID)
	if err == nil {
		defer c.Close()
		n := model.Node{ID: was.NodeID, Host: was.Address.String(), AgentPort: was.AgentPort}
		if err = i.open(env).RemoveWithAgent(ctx, c, n, was.Took, nil); err == nil {
			return nil
		}
		if result, ok := resultOf(err); !ok || result != domain.VPSUnreachable {
			return problem(ctx, err, "")
		}
	}
	if ctx.Err() != nil {
		return ctx.Err()
	}
	return domain.Fail(domain.CodeVPSUnreachable, nil, err)
}

func (i *Installer) CleanCommand(was domain.VPSInstalled) string {
	if was.User == "" || was.User == "root" {
		return agentops.CleanCommand // a VPS with only root may have no sudo
	}
	return "sudo " + agentops.CleanCommand
}
