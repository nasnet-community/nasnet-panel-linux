// SPDX-License-Identifier: AGPL-3.0-or-later

package agentops

import (
	"cmp"
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"strconv"
	"strings"
	"time"

	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"

	"github.com/nasnet-community/nasnet-panel-linux/internal/remotenodes/model"
	"github.com/nasnet-community/nasnet-panel-linux/internal/setup/system"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/agent"
	pb "github.com/nasnet-community/nasnet-panel-linux/pkg/agent/pb"
)

// goneWait is how long an agent has to be gone after it was told to remove itself.
const goneWait = 40 * time.Second

// CleanCommand runs, as root on the server, the script an install with the
// full profile leaves there. It takes off all that RemoveWithAgent does.
const CleanCommand = "sh " + cleanPath

// FullAgent is what a removal without a login needs of an agent's client.
type FullAgent interface {
	ExecuteCommand(ctx context.Context, command string, timeoutSecs int) (*pb.ExecuteCommandResponse, error)
	Uninstall(ctx context.Context) error
	GetVersion(ctx context.Context) (*agent.VersionInfo, error)
}

// RemoveWithAgent takes an install off its server with no login. The agent's
// own uninstall takes itself and any Xray, so what the install added beside
// them goes first, and a server whose own Xray was there before is refused.
// took is InstallResult.Took, for a server that lost its marker.
func (e *Env) RemoveWithAgent(ctx context.Context, c FullAgent, node model.Node, took []byte, progress Progress) (err error) {
	defer func() { err = ctxErr(ctx, err) }()
	if e.CA == nil {
		return ErrNoCA
	}
	st := newStepper(progress)
	run := agentRunner(c)

	done := st.begin(StepCheckServer)
	mk, err := e.markerByAgent(ctx, run, node, took)
	if done("", err) != nil {
		return err
	}
	done = st.begin(StepRemoveAgent)
	if err := done("", mk.removeBeside(ctx, run, node)); err != nil {
		return err
	}
	done = st.begin(StepStopAgent)
	if err := c.Uninstall(ctx); err != nil {
		return done("", callFailure(err, node))
	}
	return done("", e.waitGone(ctx, c))
}

func (e *Env) markerByAgent(ctx context.Context, run system.Runner, node model.Node, took []byte) (*marker, error) {
	out, err := run(ctx, "", "sh", "-c", cmdMarker)
	if err != nil {
		return nil, agentErr("Couldn't read what the install left", err, node)
	}
	mk, err := parseMarker(cmp.Or(strings.TrimSpace(out), string(took)))
	switch {
	case err != nil:
		return nil, plainErr(err)
	case mk == nil, mk.CASHA256 != caFingerprint(e.CA.Certificate()):
		return nil, newErr(ErrOtherHub, nil, "Nothing on this server says it was installed from here, so it is left alone.")
	case !mk.XrayBinary, !mk.XrayUnit, !mk.XrayConfig:
		return nil, newErr(ErrServerHasXray, nil, "This server had an Xray of its own, which the agent would remove with itself.")
	}
	return mk, nil
}

// removeBeside takes back what the agent's own uninstall doesn't know of. The
// agent's port is closed last, for as long as there is something to ask.
func (m *marker) removeBeside(ctx context.Context, run system.Runner, node model.Node) error {
	if _, err := run(ctx, "", "sh", "-c", cmdStopPutBack); err != nil {
		return agentErr("Couldn't stop an update that is being tried", err, node)
	}
	was := cmp.Or(retries2Value(m.TCPRetries2Was), retries2Default)
	for _, cmd := range []string{cmdRmSysctl, cmdRestoreRetries2(was)} {
		if _, err := run(ctx, "", "sh", "-c", cmd); err != nil {
			return agentErr("Couldn't put the kernel's settings back", err, node)
		}
	}
	fw := system.NewFirewall(run)
	for _, r := range agentPortLast(m.FirewallRules, m.AgentPort) {
		if err := fw.Remove(ctx, r); err != nil {
			return agentErr(fmt.Sprintf("Couldn't close port %s in the firewall", r.Port), err, node)
		}
	}
	return nil
}

func agentPortLast(rules []system.Rule, port int) []system.Rule {
	var first, last []system.Rule
	for _, r := range rules {
		if r.Port.Number == port {
			last = append(last, r)
		} else {
			first = append(first, r)
		}
	}
	return append(first, last...)
}

// agentErr tells an agent that doesn't answer from a command that failed.
func agentErr(what string, err error, node model.Node) error {
	switch agentCode(err) {
	case codes.Unavailable, codes.DeadlineExceeded:
		return &UnreachableError{What: "agent", Host: node.Host, Port: node.AgentPort, Err: err}
	}
	if ctxDone(err) {
		return err
	}
	return &opError{msg: sentence(what + ": " + tidyCause(err)), cause: err}
}

// agentCode sees a status through what was wrapped around it.
func agentCode(err error) codes.Code {
	var se interface{ GRPCStatus() *status.Status }
	if errors.As(err, &se) {
		return se.GRPCStatus().Code()
	}
	return codes.Unknown
}

// waitGone waits until the agent answers no more.
func (e *Env) waitGone(ctx context.Context, c FullAgent) error {
	err := poll(ctx, e.settleTime(goneWait), time.Second, func(ctx context.Context) (bool, error) {
		cctx, cancel := context.WithTimeout(ctx, 3*time.Second)
		defer cancel()
		if _, err := c.GetVersion(cctx); err != nil {
			return ctx.Err() == nil, ctx.Err()
		}
		return false, errors.New("the agent still answers")
	})
	if err != nil {
		return plainErr(err)
	}
	return nil
}

// cleanScript does by hand what an uninstall does over SSH.
func (m *marker) cleanScript() []byte {
	lines := []string{
		"# Takes off this server what NasNet Panel put there.",
		"PATH=\"$PATH:/usr/sbin:/sbin\"", "export LC_ALL=C LANG=C LANGUAGE=C", cmdStopPutBack, cmdStopAgent,
	}
	if m.XrayUnit {
		lines = append(lines, cmdStopXray)
	}
	for _, r := range m.FirewallRules {
		lines = append(lines, r.TakeBack()+" 2>/dev/null")
	}
	for _, r := range m.removals() {
		lines = append(lines, r.cmd)
	}
	if m.XrayBinary {
		lines = append(lines, "rm -rf "+quoted(xrayDataDir, xrayLogDir)) // the agent makes these
	}
	lines = append(lines, cmdReload, cmdRmData, "echo 'Done.'")
	return []byte(strings.Join(lines, "\n") + "\n")
}

// agentPage is how much of an output one answer brings: the agent cuts at 4,096 bytes.
const agentPage = 4000

// agentRunner runs programs on the node through its agent. The output goes to a
// file there and is read in pieces, in base64 so that no byte is cut in two.
func agentRunner(c FullAgent) system.Runner {
	call := func(ctx context.Context, cmd string) (string, error) {
		r, err := c.ExecuteCommand(ctx, cmd, 30)
		if err != nil {
			return "", err
		}
		if !r.Success {
			return "", fmt.Errorf("exit status %d: %s", r.ExitCode, Said(r.Stderr+r.Stdout, maxSaid))
		}
		return r.Stdout, nil
	}
	return func(ctx context.Context, stdin, name string, args ...string) (string, error) {
		cmd := remoteCommand(name, args...)
		if stdin != "" {
			cmd = "printf %s " + shq(stdin) + " | sh -c " + shq(cmd)
		}
		head, err := call(ctx, "umask 077; f=$(mktemp /run/nasnet-out.XXXXXX) || exit 1; sh -c "+shq(cmd)+" >$f; echo \"$? $f $(base64 -w0 $f | wc -c)\"")
		if err != nil {
			return "", fmt.Errorf("%s: %w", name, err)
		}
		var code, size int
		var path string
		if _, err := fmt.Sscan(head, &code, &path, &size); err != nil {
			return "", fmt.Errorf("%s: the agent's answer can't be read: %w", name, err)
		}
		if size < 0 || size > maxAnswer {
			return "", fmt.Errorf("%s: %w", name, errTooMuch)
		}
		var b strings.Builder
		for at := 0; at < size; at += agentPage {
			part, err := call(ctx, "base64 -w0 "+shq(path)+" | tail -c +"+strconv.Itoa(at+1)+" | head -c "+strconv.Itoa(agentPage))
			if err != nil {
				return "", fmt.Errorf("%s: %w", name, err)
			}
			if len(part) > agentPage {
				return "", fmt.Errorf("%s: %w", name, errTooMuch)
			}
			b.WriteString(part)
		}
		if _, err := call(ctx, "rm -f "+shq(path)); err != nil {
			return "", fmt.Errorf("%s: %w", name, err)
		}
		out, err := base64.StdEncoding.DecodeString(b.String())
		if err != nil {
			return "", fmt.Errorf("%s: %w", name, err)
		}
		if code != 0 {
			return string(out), exitError(name, code, string(out))
		}
		return string(out), nil
	}
}
