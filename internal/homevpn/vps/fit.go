package vps

import (
	"context"
	"errors"
	"os"
	"regexp"
	"slices"
	"strings"

	"github.com/nasnet-community/nasnet-panel-linux/internal/homevpn/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/remotenodes/agentops"
)

const (
	defaultAgentPort = 9090
	xrayRoom         = 45 << 20 // the unpacked build
	spareRoom        = 50 << 20 // for logs, and an update that needs both builds at once
	littleRoom       = 5 << 20  // on a disk that only gets small files
)

// peoplePorts are the ports a phone may be sent to, the best first.
func peoplePorts() []int {
	return append([]int{443, 8443, 2053, 2083, 2087, 2096}, from(8444, 1)...)
}

func agentPorts(first int) []int {
	if first == 0 {
		first = defaultAgentPort
	}
	return append([]int{first}, from(9190, 100)...)
}

func from(port, step int) []int {
	ports := make([]int, 20)
	for i := range ports {
		ports[i] = port + i*step
	}
	return ports
}

func without(ports []int, port int) []int {
	return slices.DeleteFunc(ports, func(p int) bool { return p == port })
}

// unfit is a VPS that can't be used, or not yet.
type unfit domain.VPSResult

func (u unfit) Error() string { return "the VPS doesn't fit: " + string(u) }

// stopped is an install that failed in the middle and was taken back.
type stopped struct{ error }

func (s stopped) Unwrap() error { return s.error }

// judge says what keeps us off a VPS that let us in.
func (i *Installer) judge(f *agentops.Inspection) error {
	ours := f.Agent == agentops.AgentOurs
	switch {
	case f.Arch == "", slices.Contains(f.Missing, "linux"), slices.Contains(f.Missing, "systemd"), !i.hasAgent(f.Arch):
		return unfit(domain.VPSUnsupported)
	case len(f.Missing) > 0:
		return unfit(domain.VPSMissingTool)
	// without a node in the marker it is a server somebody added by hand
	case f.Agent == agentops.AgentOther, ours && f.AgentNode == 0:
		return unfit(domain.VPSHasAgent)
	case f.Xray != nil:
		return unfit(domain.VPSHasXray)
	case !i.fits(f):
		return unfit(domain.VPSNoSpace)
	}
	return nil
}

func (i *Installer) hasAgent(arch string) bool {
	_, err := os.Stat(i.agentPath(arch))
	return err == nil
}

func (i *Installer) fits(f *agentops.Inspection) bool {
	need := int64(spareRoom)
	if fi, err := os.Stat(i.agentPath(f.Arch)); err == nil {
		need += fi.Size()
	}
	if f.Agent != agentops.AgentOurs {
		need += xrayRoom
	}
	for _, d := range f.Free {
		if d.Bytes < littleRoom || d.Path == "/usr/local/bin" && d.Bytes < need {
			return false
		}
	}
	return true
}

const someProgram = "another program"

// holder is who has a port, empty for a free one.
func holder(f *agentops.Inspection, port int) string {
	who, taken := f.Taken(port)
	if taken && who == "" {
		return someProgram
	}
	return who
}

var systemVersion = regexp.MustCompile(`^(\D*?)\s*(\d+(?:\.\d+)?)`)

// systemName is "Debian 13" for "Debian GNU/Linux 13 (trixie)".
func systemName(pretty string) string {
	name := strings.ReplaceAll(pretty, " GNU/Linux", "")
	if m := systemVersion.FindStringSubmatch(name); m != nil {
		return m[1] + " " + m[2]
	}
	return name
}

// resultOf is what a failure says about the VPS, and false when it says nothing.
func resultOf(err error) (domain.VPSResult, bool) {
	var u unfit
	if err == nil {
		return domain.VPSReady, true
	}
	if errors.As(err, &u) {
		return domain.VPSResult(u), true
	}
	for _, m := range []struct {
		kind error
		is   domain.VPSResult
	}{
		{agentops.ErrHostKeyChanged, domain.VPSHostKeyChanged},
		{agentops.ErrLoginFailed, domain.VPSLoginFailed},
		{agentops.ErrNoLogin, domain.VPSLoginFailed},
		{agentops.ErrNeedsRoot, domain.VPSNeedsRoot},
		{agentops.ErrUnsupportedHost, domain.VPSUnsupported},
		{agentops.ErrServerHasXray, domain.VPSHasXray},
		{agentops.ErrServerHasAgent, domain.VPSHasAgent},
		{agentops.ErrServerIsNode, domain.VPSHasAgent},
		{agentops.ErrOtherHub, domain.VPSHasAgent},
		{agentops.ErrUnreachable, domain.VPSUnreachable},
		{agentops.ErrConnectionLost, domain.VPSUnreachable},
		{context.DeadlineExceeded, domain.VPSUnreachable},
	} {
		if errors.Is(err, m.kind) {
			return m.is, true
		}
	}
	return "", false
}

// tame keeps what a VPS says short in the log. The kinds of errors stay.
func tame(err error) error {
	var p *domain.Problem
	if errors.As(err, &p) {
		p.Cause = tame(p.Cause)
	}
	if err == nil || agentops.Said(err.Error(), maxLogged) == err.Error() {
		return err
	}
	return short{err}
}

const maxLogged = 1000

type short struct{ error }

func (s short) Error() string { return agentops.Said(s.error.Error(), maxLogged) }
func (s short) Unwrap() error { return s.error }

// whys go into "This VPS can't be used: …".
var whys = map[domain.VPSResult]string{
	domain.VPSForeign:     "its address is not in Iran",
	domain.VPSNeedsRoot:   "this login has no root rights",
	domain.VPSUnsupported: "its system is not supported",
	domain.VPSHasXray:     "another VPN server runs on it",
	domain.VPSNoSpace:     "no room left",
	domain.VPSMissingTool: "a tool the install needs is missing",
}

// problem gives a failure its code. at is where the install stopped, empty before it started.
func problem(ctx context.Context, err error, at string) error {
	var known *domain.Problem
	switch {
	case ctx.Err() != nil:
		return ctx.Err()
	case errors.As(err, &known):
		return known
	case errors.Is(err, agentops.ErrFirewall) && at == "":
		return domain.Fail(domain.CodeVPSUnfit, domain.Params{"why": "its firewall can't be opened"}, err)
	}
	result, ok := resultOf(err)
	var s stopped
	if errors.As(err, &s) && result == domain.VPSUnreachable {
		ok = false // it did answer: the install was taken back
	}
	switch {
	case ok && result == domain.VPSUnreachable:
		return domain.Fail(domain.CodeVPSUnreachable, nil, err)
	case ok && result == domain.VPSLoginFailed:
		return domain.Fail(domain.CodeVPSLogin, nil, err)
	case ok && result == domain.VPSHostKeyChanged:
		return domain.Fail(domain.CodeVPSHostKey, nil, err)
	case ok && result == domain.VPSHasAgent:
		return domain.Fail(domain.CodeVPSInUse, nil, err)
	case ok:
		return domain.Fail(domain.CodeVPSUnfit, domain.Params{"why": whys[result]}, err)
	case at == "":
		return err
	}
	return domain.Fail(domain.CodeInstallFailed, domain.Params{"what": at}, err)
}
