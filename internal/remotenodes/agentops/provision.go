// SPDX-License-Identifier: AGPL-3.0-or-later

package agentops

import (
	"context"
	"net"
	"strconv"
	"strings"

	"github.com/nasnet-community/nasnet-panel-linux/internal/remotenodes/model"
	"github.com/nasnet-community/nasnet-panel-linux/internal/remotenodes/nodecfg"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/agent"
)

// ProvisionInput is what a new node needs to become an entry: the node, the
// subscriptions already on it (none for a new one), and the router's bridge.
type ProvisionInput struct {
	// Node's ID, Name, Host and EntryPort are used, and Arch when the agent
	// doesn't say.
	Node model.Node

	// Target is a Reality target to use as it is: host or host:port. It is
	// checked, and the node isn't set up if it doesn't work. Empty means the
	// node finds one (FindTarget), or, with Targets, chooses among those.
	Target string
	// Targets are candidates to choose from in place of a search.
	Targets []string
	// Avoid are the names this hub's other nodes use, which a search takes
	// only when nothing else passes.
	Avoid []string
	// SNI is the name in the hello. Empty means the target's host, which an
	// address can't be, so for one the name has to be given.
	SNI string

	// Keys are kept keys, for putting a node in order without changing its
	// links. Zero means new ones.
	Keys RealityKeys

	Clients []nodecfg.Client // the subscriptions on this node, one client each
	Bridge  nodecfg.Bridge   // the client the router's bridge logs in as

	// XrayKept says the Xray at the standard path is the pinned build, which the
	// install checked over SSH by its version and its checksum when it took over
	// the server's own. It is then neither downloaded nor sent; Check Xray still
	// has the node report what runs.
	XrayKept bool
}

// ProvisionResult is what the manager keeps of a node that is now an entry.
type ProvisionResult struct {
	HandshakeTarget string // host:port
	SNI             string
	Source          string // how the target was chosen: model.Target*
	PublicKey       string
	PrivateKey      string
	ShortID         string
	AgentVersion    string
	XrayVersion     string
	// Check is what the node found out about the target it uses.
	Check HandshakeCheck
}

// Provision makes a node with an agent into an entry, over the agent's link:
// the pinned Xray is put on it, a Reality target is chosen or checked from
// the node itself, the keys are made, and the config is pushed, with Xray
// running and the entry answering. It is the second half of adding a node,
// after InstallAgent, and the steps run in the order of ProvisionPlan.
//
// It refuses an input that can't make a config, and keys that don't pair up,
// before it touches the node. The pinned Xray goes on first, and a node that
// already has it is not sent it again (one whose build the install checked is
// not sent it either: ProvisionInput.XrayKept); if no target works from the
// node, it stops there, with that Xray on and the node otherwise as it was.
func (e *Env) Provision(ctx context.Context, c *agent.Client, in ProvisionInput, progress Progress) (_ ProvisionResult, err error) {
	defer func() { err = ctxErr(ctx, err) }()
	st := newStepper(progress)
	node := in.Node
	if err := e.checkProvision(in); err != nil {
		return ProvisionResult{}, err
	}

	// Xray comes first: the target is judged by what the node can do, and the
	// config needs the build that will read it. A new node has no config for
	// Xray to start with, so it is not started here.
	if err := e.pushXray(ctx, c, node, false, in.XrayKept, st); err != nil {
		return ProvisionResult{}, err
	}

	var res ProvisionResult
	done := st.begin(StepChooseTarget)
	chosen, err := e.chooseTarget(ctx, c, in, func(detail string) { st.progress(StepChooseTarget, detail) })
	if err != nil {
		return res, done("", err)
	}
	asked := in.SNI
	if asked == "" {
		asked = chosen.SNI
	}
	sni, err := sniFor(chosen.Target, asked)
	if err != nil {
		return res, done("", err)
	}
	target := chosen.Target
	res.HandshakeTarget, res.SNI, res.Check, res.Source = target, sni, chosen.Check, chosen.Source
	done(chosen.Detail(), nil)

	done = st.begin(StepCreateKeys)
	keys := in.Keys
	if keys.IsZero() {
		if keys, err = NewRealityKeys(); err != nil {
			return res, done("", err)
		}
	}
	res.PublicKey, res.PrivateKey, res.ShortID = keys.PublicKey, keys.PrivateKey, keys.ShortID
	done("", nil)

	done = st.begin(StepApplyConfig)
	if err := e.PushConfig(ctx, c, nodecfg.Input{
		EntryPort: node.EntryPort, RealityDest: target, ServerNames: []string{sni},
		PrivateKey: keys.PrivateKey, ShortIDs: []string{keys.ShortID}, Clients: in.Clients, Bridge: in.Bridge,
	}); err != nil {
		return res, done("", err)
	}
	v, err := e.versions(ctx, c, node)
	if err != nil {
		return res, done("", err)
	}
	res.AgentVersion, res.XrayVersion = v.Agent, v.Xray
	done("Xray "+v.Xray+" runs, and the entry answers on port "+strconv.Itoa(node.EntryPort), nil)
	e.log().Info("provisioned the node", "node", node.ID, "host", node.Host, "target", target, "sni", sni, "source", res.Source, "xray", v.Xray)
	return res, nil
}

// checkProvision refuses an input before anything is sent: a config can be
// made of it, the keys pair up, and the target and name are the sort that go
// together.
func (e *Env) checkProvision(in ProvisionInput) error {
	if err := model.ValidPort(in.Node.EntryPort); err != nil {
		return err
	}
	if !in.Keys.IsZero() {
		if err := in.Keys.Valid(); err != nil {
			return err
		}
	}
	if in.SNI != "" {
		if h, err := model.CleanHost(in.SNI); err != nil || net.ParseIP(h) != nil {
			return &model.InvalidError{Msg: "the name in the hello must be a host name, not an address"}
		}
	}
	if in.Target != "" {
		host, _, err := parseTarget(in.Target)
		if err != nil {
			return err
		}
		if _, err := sniFor(net.JoinHostPort(host, "443"), in.SNI); err != nil {
			return err
		}
	}
	// a dry run of the config, with a stand-in for what is made later, so that a
	// client or bridge that can't go in it is found before the node is touched
	_, err := nodecfg.Build(nodecfg.Input{
		EntryPort: in.Node.EntryPort, RealityDest: "www.example.com:443", ServerNames: []string{"www.example.com"},
		PrivateKey: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA", ShortIDs: []string{"00"}, Clients: in.Clients, Bridge: in.Bridge,
	})
	return err
}

// chooseTarget is the target the node will use and what the node found out
// about it: the one it was told to use, if it works; the best of the
// candidates it was given; or, given neither, what it finds itself.
func (e *Env) chooseTarget(ctx context.Context, c *agent.Client, in ProvisionInput, progress func(string)) (Found, error) {
	if in.Target != "" {
		host, port, err := parseTarget(in.Target)
		if err != nil {
			return Found{}, err
		}
		check, err := checkTarget(ctx, agentProber(c), host, port)
		if err != nil {
			return Found{}, err
		}
		target := net.JoinHostPort(host, strconv.Itoa(port))
		if !check.OK {
			return Found{}, &NoTargetError{Results: []TargetResult{{Target: target, Check: check}}}
		}
		return Found{Target: target, Name: host, Source: model.TargetTyped, Check: check}, nil
	}
	if len(in.Targets) == 0 {
		return e.FindTarget(ctx, c, FindInput{Node: in.Node, Avoid: in.Avoid, Progress: progress})
	}
	choice, err := e.ProbeTargets(ctx, c, in.Targets)
	if err != nil {
		return Found{}, err
	}
	if choice.Best == "" {
		return Found{}, &NoTargetError{Results: choice.Results}
	}
	for _, r := range choice.Results {
		if r.Target == choice.Best {
			host, _, _ := net.SplitHostPort(r.Target)
			return Found{Target: r.Target, Name: host, Source: model.TargetTyped, Check: r.Check}, nil
		}
	}
	return Found{}, &NoTargetError{Results: choice.Results} // not reached: the best is one of the results
}

// sniFor is the name in the hello: the one asked for, or the target's host.
func sniFor(target, asked string) (string, error) {
	if asked != "" {
		h, err := model.CleanHost(asked)
		if err != nil {
			return "", err
		}
		return h, nil
	}
	host, _, err := net.SplitHostPort(target)
	if err != nil {
		return "", err
	}
	if net.ParseIP(host) != nil || strings.Contains(host, ":") {
		return "", &model.InvalidError{Msg: "the target is an address, so the name in the hello has to be given"}
	}
	return host, nil
}
