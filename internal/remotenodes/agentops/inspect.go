// SPDX-License-Identifier: AGPL-3.0-or-later

package agentops

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"net/netip"
	"os/exec"
	"slices"
	"strconv"
	"strings"

	"github.com/nasnet-community/mtproto-remote-plugin/installer"

	"github.com/nasnet-community/nasnet-panel-linux/internal/remotenodes/model"
	"github.com/nasnet-community/nasnet-panel-linux/internal/setup/system"
)

// Listener is a port something on the server listens on.
type Listener struct {
	Proto   string // "tcp" or "udp"
	Addr    string // as the server writes it, "0.0.0.0", "[::]", "127.0.0.53%lo"
	Port    int
	Process string // empty when the server won't say
}

// FreeSpace is the room on the disk that holds a path.
type FreeSpace struct {
	Path  string
	Mount string
	Bytes int64
}

// AgentFound says whose agent is on a server.
type AgentFound string

const (
	AgentNone  AgentFound = ""
	AgentOurs  AgentFound = "ours"  // of this hub, so an install is a repair
	AgentOther AgentFound = "other" // of another hub, or of nobody we know
)

// Inspection is what a server is and has, before an install.
type Inspection struct {
	OS      string   // "Debian GNU/Linux 13 (trixie)"
	Machine string   // as uname says, "x86_64"
	Arch    string   // "amd64" or "arm64", empty where there is no build for it
	Missing []string // what the install needs and the server lacks: "linux", "systemd", "gzip", "sha256sum"

	Agent     AgentFound
	AgentNode uint                // the node our own marker names
	Xray      *ServerHasXrayError // an Xray of the server's own; nil for none

	Listeners []Listener
	Free      []FreeSpace
	Firewall  system.Tool  // the one that is on
	Ports     []int        // the choice from each list that was asked about, 0 for none
	Addrs     []netip.Addr // the server's public addresses, as far as it knows them itself
}

// Taken says whether something listens on a TCP port, and what.
func (i *Inspection) Taken(port int) (process string, taken bool) {
	for _, l := range i.Listeners {
		if l.Proto == "tcp" && l.Port == port {
			if l.Process != "" {
				return l.Process, true
			}
			taken = true
		}
	}
	return "", taken
}

// FreeAt is the room where path is, -1 when the server didn't say.
func (i *Inspection) FreeAt(path string) int64 {
	for _, f := range i.Free {
		if f.Path == path {
			return f.Bytes
		}
	}
	return -1
}

const (
	// ufw is Python, which looks at LANGUAGE before LC_ALL
	cmdEnglish      = "PATH=\"$PATH:/usr/sbin:/sbin\"; export PATH LC_ALL=C LANG=C LANGUAGE=C; "
	cmdAllListeners = "ss -H -ltunp 2>/dev/null"
	cmdAddrs        = cmdEnglish + "ip -o addr show 2>/dev/null || hostname -I 2>/dev/null; true"
	maxAddrs        = 500
)

// spacePaths is where an install writes: the binaries, the config, the data.
var spacePaths = []string{"/usr/local/bin", "/usr/local/etc", "/etc", "/var/lib", "/var/log"}

var cmdDf = "for p in " + quoted(spacePaths...) + "; do [ -d \"$p\" ] && echo \"$p $(LC_ALL=C df -Pk \"$p\" | tail -n 1)\"; done; true"

// Inspect signs in and reads what the server is and has. It changes nothing
// there. want are lists of TCP ports, the best first; of each it picks one that
// is free and that the firewall lets in or can be told to.
func (e *Env) Inspect(ctx context.Context, node model.Node, login Login, want ...[]int) (_ *Inspection, err error) {
	defer func() { err = scrub(err, login.secrets()) }()
	if e.CA == nil {
		return nil, ErrNoCA
	}
	s, err := e.openSession(ctx, node, login)
	if err != nil {
		return nil, err
	}
	defer s.close()
	if err := s.canRoot(ctx); err != nil {
		return nil, err
	}
	i := &Inspection{}
	for _, look := range []func(context.Context, *session) error{i.system, i.owner(e), i.room, i.sockets, i.addrs, i.ports(want)} {
		if err := look(ctx, s); err != nil {
			return nil, err
		}
	}
	return i, nil
}

func (i *Inspection) system(ctx context.Context, s *session) error {
	out, err := s.run(ctx, "Couldn't read what the server is", cmdUname)
	if err != nil {
		return err
	}
	var name string
	name, i.Machine = parseUname(out)
	i.Arch, _ = archOf(i.Machine)
	if name != "Linux" {
		i.Missing = append(i.Missing, "linux")
	}
	for _, t := range neededTools {
		ok, err := s.ask(ctx, t.cmd)
		if err != nil {
			return err
		}
		if !ok {
			i.Missing = append(i.Missing, t.name)
		}
	}
	if out, err := s.run(ctx, "", cmdOSRelease); err == nil {
		i.OS = Said(out, 80)
	}
	return nil
}

// owner looks for an agent and an Xray that are there already.
func (i *Inspection) owner(e *Env) func(context.Context, *session) error {
	return func(ctx context.Context, s *session) error {
		st, err := s.readState(ctx)
		if err != nil {
			return err
		}
		mine, other := st.ownership(e.CA.Certificate())
		switch {
		case other, !mine && (st.present[agentBin] || st.present[agentUnitPath]):
			i.Agent = AgentOther
		case mine:
			i.Agent = AgentOurs
		}
		if mine && st.marker != nil { // our own Xray is no surprise
			i.AgentNode = st.marker.NodeID
			return nil
		}
		fx, err := (&install{e: e, s: s, state: st, res: &InstallResult{Arch: i.Arch}}).lookForXray(ctx)
		if fx != nil {
			i.Xray = &fx.ServerHasXrayError
		}
		return err
	}
}

func (i *Inspection) room(ctx context.Context, s *session) (err error) {
	i.Free, err = s.freeSpace(ctx)
	return err
}

func (i *Inspection) sockets(ctx context.Context, s *session) error {
	out, err := s.look(ctx, "", cmdAllListeners)
	if err == nil {
		i.Listeners = parseAllListeners(out)
		return nil
	}
	used, err := s.listeners(ctx) // no ss, so no names and no UDP either
	for p, names := range used {
		i.Listeners = append(i.Listeners, Listener{Proto: "tcp", Port: p, Process: strings.Join(names, ", ")})
	}
	return err
}

func (i *Inspection) addrs(ctx context.Context, s *session) error {
	out, err := s.run(ctx, "Couldn't read the server's addresses", cmdAddrs)
	i.Addrs = parseAddrs(out)
	return err
}

func (i *Inspection) ports(want [][]int) func(context.Context, *session) error {
	return func(ctx context.Context, s *session) error {
		fw := system.NewFirewall(s.runner())
		i.Firewall = fw.Detect(ctx)
		for _, list := range want {
			p, err := i.pick(ctx, s, fw, list)
			if err != nil {
				return err
			}
			i.Ports = append(i.Ports, p)
		}
		return s.lost()
	}
}

// pick is the first port that nothing else holds and that nobody closed on purpose.
func (i *Inspection) pick(ctx context.Context, s *session, fw *system.Firewall, list []int) (int, error) {
	for _, p := range list {
		who, taken := i.Taken(p)
		if taken && !(i.Agent == AgentOurs && (who == "xray" || who == agentUnit)) {
			continue
		}
		_, err := fw.Missing(ctx, i.Firewall, system.Port{Number: p, Proto: "tcp"})
		if err == nil {
			return p, nil
		}
		if !errors.Is(err, system.ErrDenied) {
			return 0, s.firewallErr(fmt.Sprintf("Port %d can't be opened", p), err)
		}
	}
	return 0, nil
}

// canRoot says early, and in one sentence, that a login can't act as root.
func (s *session) canRoot(ctx context.Context) error {
	if err := s.needSudo(ctx); err != nil {
		return err
	}
	_, err := s.look(ctx, "Couldn't act as root", "true")
	return err
}

func (s *session) needSudo(ctx context.Context) error {
	if s.shell().IsRoot() {
		return nil
	}
	ok, err := s.ask(ctx, cmdSudo)
	if err == nil && !ok {
		return newErr(ErrNeedsRoot, nil, "This login isn't root, and the server has no sudo. Sign in as root, or as a user that can use sudo.")
	}
	return err
}

// neededTools is what an install can't do without.
var neededTools = []struct{ name, cmd, without string }{
	{"systemd", cmdSystemd, "This server doesn't run systemd, which the agent needs to start at boot."},
	{"gzip", cmdGzip, "This server has no gzip, which the agent is unpacked with."},
	{"sha256sum", cmdSHA256, "This server has no sha256sum, which the upload is checked with."},
}

func (s *session) freeSpace(ctx context.Context) ([]FreeSpace, error) {
	out, err := s.look(ctx, "Couldn't read how full the disk is", cmdDf)
	return parseDf(out), err
}

// parseDf reads "PATH FILESYSTEM BLOCKS USED AVAILABLE CAPACITY MOUNT".
func parseDf(out string) []FreeSpace {
	var all []FreeSpace
	for _, line := range strings.Split(out, "\n") {
		f := strings.Fields(line)
		if len(f) < 7 {
			continue
		}
		if kb, err := strconv.ParseInt(f[4], 10, 64); err == nil {
			all = append(all, FreeSpace{Path: f[0], Mount: f[6], Bytes: kb * 1024})
		}
	}
	return all
}

// parseAddrs reads "2: eth0 inet 192.0.2.45/24 brd …" of `ip -o addr`, or the bare
// addresses of `hostname -I`. Private ones are left out.
func parseAddrs(out string) []netip.Addr {
	var all []netip.Addr
	for _, line := range strings.Split(out, "\n") {
		words := strings.Fields(line)
		if len(words) > 3 && strings.HasPrefix(words[2], "inet") {
			words = words[3:4]
		}
		for _, w := range words {
			w, _, _ = strings.Cut(w, "/")
			a, err := netip.ParseAddr(w)
			if a = a.Unmap(); err != nil || !a.IsGlobalUnicast() || a.IsPrivate() || slices.Contains(all, a) {
				continue
			}
			if all = append(all, a); len(all) == maxAddrs {
				return all
			}
		}
	}
	return all
}

// parseAllListeners reads `ss -H -ltunp`.
func parseAllListeners(out string) []Listener {
	var all []Listener
	for _, line := range strings.Split(out, "\n") {
		f := strings.Fields(line)
		if len(f) < 6 || (f[0] != "tcp" && f[0] != "udp") {
			continue
		}
		at := strings.LastIndexByte(f[4], ':')
		if at < 0 {
			continue
		}
		port, err := strconv.Atoi(f[4][at+1:])
		if err != nil {
			continue
		}
		names := addNames(nil, strings.Join(f[6:], " "))
		all = append(all, Listener{Proto: f[0], Addr: f[4][:at], Port: port, Process: strings.Join(names, ", ")})
	}
	return all
}

// remoteCommand is a program as one shell command, in English. 127 says it isn't there.
func remoteCommand(name string, args ...string) string {
	return cmdEnglish + "command -v " + shq(name) + " >/dev/null 2>&1 || exit 127; " + quoted(append([]string{name}, args...)...) + " 2>&1"
}

// runner runs programs on the server for package system.
func (s *session) runner() system.Runner {
	return func(ctx context.Context, stdin, name string, args ...string) (string, error) {
		cmd := remoteCommand(name, args...)
		var out string
		var err error
		if stdin == "" {
			out, err = s.look(ctx, "", cmd) // nothing here minds running twice
		} else {
			out, err = s.root(ctx, "", cmd, strings.NewReader(stdin))
		}
		var ce *installer.CommandError
		var code interface{ ExitStatus() int }
		if !errors.As(err, &ce) || !errors.As(ce.Err, &code) {
			return out, err
		}
		return out, exitError(name, code.ExitStatus(), out)
	}
}

func exitError(name string, code int, out string) error {
	if code == 127 {
		return fmt.Errorf("%s: %w", name, exec.ErrNotFound)
	}
	return fmt.Errorf("%s: exit status %d: %s", name, code, Said(out, maxSaid))
}

// firewallErr words what package system said, which hides why a command didn't run.
func (s *session) firewallErr(what string, err error) error {
	return cmp.Or(s.lost(), firewallErr(what, err))
}

func firewallErr(what string, err error) error {
	if ctxDone(err) || errors.Is(err, ErrNeedsRoot) {
		return err
	}
	return newErr(ErrFirewall, err, "%s", sentence(what+": "+err.Error()))
}

func unionRules(a, b []system.Rule) []system.Rule {
	out := slices.Clone(a)
	for _, r := range b {
		if !slices.Contains(out, r) {
			out = append(out, r)
		}
	}
	return out
}
