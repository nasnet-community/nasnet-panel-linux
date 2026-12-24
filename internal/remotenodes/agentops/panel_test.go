// SPDX-License-Identifier: AGPL-3.0-or-later

package agentops

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/nasnet-community/mtproto-remote-plugin/installer"
	"golang.org/x/crypto/ssh"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"

	"github.com/nasnet-community/nasnet-panel-linux/internal/setup/system"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/agent"
	pb "github.com/nasnet-community/nasnet-panel-linux/pkg/agent/pb"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/agent/wanted"
)

// Firewalls that keep their rules in a file, one rule a line.
const (
	fakeUFW = `R="$ROOT/fw.rules"; touch "$R"
case "$1 $2" in
 "status ") echo "Status: active";;
 "show added") echo "Added user rules (see 'ufw status' for running firewall):"; cat "$R";;
 allow*) grep -qF "ufw allow $2 " "$R" && echo "Skipping adding existing rule" || echo "ufw allow $2 comment '$4'" >> "$R";;
 "delete allow") grep -vF "ufw allow $3 " "$R" > "$R.t"; mv "$R.t" "$R";;
esac; exit 0`
	fakeFirewalld = `[ "$1" = --state ] && { echo running; exit 0; }
R="$ROOT/fw.rules"; touch "$R"; saved=now
[ "$1" = --permanent ] && { saved=saved; shift; }
case "$1" in
 --list-rich-rules) ;;
 --query-port=*) grep -qx "$saved ${1#*=}" "$R" && echo yes || { echo no; exit 1; };;
 --add-port=*) echo "$saved ${1#*=}" >> "$R";;
 --remove-port=*) grep -vx "$saved ${1#*=}" "$R" > "$R.t"; mv "$R.t" "$R";;
esac; exit 0`
	fakeNft = `R="$ROOT/fw.rules"; touch "$R"
apply() { while read -r verb _ fam tab ch a b c d e said; do case "$verb" in
 insert) n=$(( $(cat "$ROOT/nft.n" 2>/dev/null || echo 10) + 1 )); echo $n > "$ROOT/nft.n"; echo "$n $c $said" >> "$R";;
 delete) grep -v "^$b " "$R" > "$R.t"; mv "$R.t" "$R";;
esac; done; }
case "$*" in
 "-j -a list chains") echo '{"nftables":[{"chain":{"family":"inet","table":"filter","name":"input","type":"filter","hook":"input","policy":"drop"}}]}';;
 "-j -a list chain inet filter input") printf '{"nftables":[{"metainfo":{}}'
  while read -r n p said; do printf ',{"rule":{"family":"inet","table":"filter","chain":"input","handle":%s,"comment":%s,"expr":[{"match":{"op":"==","left":{"payload":{"protocol":"tcp","field":"dport"}},"right":%s}},{"accept":null}]}}' "$n" "$said" "$p"; done < "$R"
  echo ']}';;
 *"list ruleset"|"list chain inet filter input") echo 'table inet filter { # handle 1'; printf '\tchain input { # handle 1\n'
  while read -r n p said; do printf '\t\ttcp dport %s accept comment %s # handle %s\n' "$p" "$said" "$n"; done < "$R";;
 "-f -") apply;;
 delete*) echo "$*" | apply;;
esac; exit 0`
)

// panelRig is an install as the panel wants it: the full profile, through any firewall.
func panelRig(t *testing.T, tool system.Tool) *installRig {
	t.Helper()
	r := newInstallRig(t)
	r.env.Profile, r.env.AnyFirewall = ProfileFull, true
	// the real SSH client: package system goes by the exit status, which it brings
	h := newSSHD(t, r.sb, "root", r.login.Password)
	r.env.connectSSH, r.node.SSHHostKey = nil, h.fp
	r.env.DialContext = func(ctx context.Context, network, _ string) (net.Conn, error) {
		var d net.Dialer
		return d.DialContext(ctx, network, h.ln.Addr().String())
	}
	for _, name := range []string{"awk", "mktemp", "wc"} {
		p, err := exec.LookPath(name)
		if err != nil {
			t.Fatal(err)
		}
		os.Symlink(p, filepath.Join(r.sb.bin, name))
	}
	b64, err := exec.LookPath("base64")
	if err != nil {
		t.Fatal(err)
	}
	r.sb.addScript("base64", `[ "$1" = -w0 ] && shift; cat "$@" | `+b64+` | tr -d '\n'`)
	r.sb.addScript("ss", `case "$*" in *u*) sed 's/^/tcp /' "$ROOT/listening" 2>/dev/null; exit 0;; esac
`+scripts["ss"])
	switch tool {
	case system.ToolUFW:
		r.sb.addScript("ufw", fakeUFW)
		r.sb.put("/fw.rules", "ufw allow 22/tcp\n", 0o644)
	case system.ToolFirewalld:
		r.sb.addScript("firewall-cmd", fakeFirewalld)
		r.sb.put("/fw.rules", "saved 8080/tcp\nnow 8080/tcp\n", 0o644)
	case system.ToolNftables:
		r.sb.addScript("nft", fakeNft)
		r.sb.put("/fw.rules", "4 22 \"theirs\"\n", 0o644)
	}
	return r
}

// sandboxAgent is the client of an agent that runs in the sandbox.
type sandboxAgent struct {
	r    *installRig
	gone bool
	fail func(cmd string) error
}

func (a *sandboxAgent) ExecuteCommand(_ context.Context, cmd string, _ int) (*pb.ExecuteCommandResponse, error) {
	if a.fail != nil {
		if err := a.fail(cmd); err != nil {
			return nil, err
		}
	}
	var out, errb bytes.Buffer
	code := a.r.sb.exec(true, cmd, nil, &out, &errb)
	return &pb.ExecuteCommandResponse{Success: code == 0, ExitCode: int32(code), Stdout: out.String()[:min(out.Len(), 4096)], Stderr: errb.String()}, nil
}

// Uninstall takes what the real agent's takes, and leaves what that leaves.
func (a *sandboxAgent) Uninstall(context.Context) error {
	a.r.sb.exec(true, strings.Join([]string{"systemctl disable --now xray", "systemctl disable --now nasnet-agent", cmdRmAgent, cmdRmDirs, cmdRmData, cmdRmXray, "rm -rf " + quoted(xrayConfDir, xrayDropInDir, xrayUnitPath)}, "; "), nil, &bytes.Buffer{}, &bytes.Buffer{})
	a.gone = true
	return nil
}

func (a *sandboxAgent) GetVersion(context.Context) (*agent.VersionInfo, error) {
	if a.gone {
		return nil, status.Error(codes.Unavailable, "connection refused")
	}
	return &agent.VersionInfo{AgentVersion: "v1.3.0"}, nil
}

func TestPanelInstall_EveryFirewallOpensAndClosesAgain(t *testing.T) {
	opened := map[system.Tool]string{
		system.ToolNone:      "",
		system.ToolUFW:       "ufw allow 22/tcp\nufw allow 9090/tcp comment 'nasnet-setup'\nufw allow 443/tcp comment 'nasnet-setup'\n",
		system.ToolFirewalld: "saved 8080/tcp\nnow 8080/tcp\nsaved 9090/tcp\nnow 9090/tcp\nsaved 443/tcp\nnow 443/tcp\n",
		system.ToolNftables:  "4 22 \"theirs\"\n11 9090 \"nasnet-setup 9090/tcp\"\n12 443 \"nasnet-setup 443/tcp\"\n",
	}
	for tool, want := range opened {
		for name, remove := range map[string]func(*installRig, InstallResult) error{
			"over SSH": func(r *installRig, _ InstallResult) error { return r.uninstall() },
			"with the agent": func(r *installRig, res InstallResult) error {
				return r.env.RemoveWithAgent(context.Background(), &sandboxAgent{r: r}, r.node, res.Took, nil)
			},
			"without its marker": func(r *installRig, res InstallResult) error {
				os.Remove(r.sb.path(markerPath))
				return r.env.RemoveWithAgent(context.Background(), &sandboxAgent{r: r}, r.node, res.Took, nil)
			},
			// never as a file: only a command's paths are moved into the sandbox
			"by hand": func(r *installRig, _ InstallResult) error {
				var said bytes.Buffer
				if code := r.sb.exec(true, r.sb.read(cleanPath), nil, &said, &said); code != 0 || said.String() != "Done.\n" {
					return fmt.Errorf("exit %d: %s", code, said.String())
				}
				return nil
			},
		} {
			t.Run(string(tool)+" "+name, func(t *testing.T) {
				r := panelRig(t, tool)
				r.sb.decoys()
				before, rules := r.sb.snapshot(), r.sb.read("/fw.rules")
				res, err := r.install()
				if err != nil {
					t.Fatal(err)
				}
				if got := r.sb.read("/fw.rules"); got != want {
					t.Errorf("the firewall has\n%s\nwant\n%s", got, want)
				}
				if res, err = r.install(); err != nil {
					t.Fatalf("a second install: %v", err)
				}
				if got := r.sb.read("/fw.rules"); got != want {
					t.Errorf("a second install left the firewall with\n%s", got)
				}
				r.sb.put(xrayBin, "#!/bin/sh\n", 0o755)
				r.sb.put(xrayConfPath, "{}", 0o644)
				for _, bin := range []string{agentBin, xrayBin} { // an update is being tried
					for _, end := range []string{OldBuild, OldBuild + ".2", wanted.Suffix} {
						r.sb.put(bin+end, "", 0o755)
					}
				}
				os.Remove(r.sb.path("/systemctl.log"))
				if err := remove(r, res); err != nil {
					t.Fatal(err)
				}
				stops := slices.DeleteFunc(strings.Split(r.sb.read("/systemctl.log"), "\n"), func(s string) bool {
					return !strings.HasPrefix(s, "stop ") && !strings.HasPrefix(s, "disable --now ")
				})
				if len(stops) < 2 || stops[0] != "stop nasnet-put-back" {
					t.Errorf("the old build could have come back, stopped were %q", stops)
				}
				if d := diff(before, r.sb.snapshot()); len(d) > 0 && !(name == "with the agent" || name == "without its marker") {
					t.Errorf("the server isn't as it was: %q", d)
				} else if slices.ContainsFunc(d, func(s string) bool { return strings.HasPrefix(s, "left: ") || strings.HasPrefix(s, "changed: ") }) {
					t.Errorf("something stayed: %q", d)
				}
				if got := r.sb.read("/fw.rules"); got != rules {
					t.Errorf("the firewall was left with\n%s\nwant\n%s", got, rules)
				}
			})
		}
	}
}

// The server loads its own chains at boot, and they don't have our rules.
func TestPanelInstall_NftablesRulesComeBackAtBoot(t *testing.T) {
	r := panelRig(t, system.ToolNftables)
	if _, err := r.install(); err != nil {
		t.Fatal(err)
	}
	if unit := r.sb.read(agentUnitPath); !strings.Contains(unit, "ExecStartPre=-/bin/sh /etc/nasnet-agent/firewall.sh\nExecStart=/usr/local/bin/nasnet-agent ") {
		t.Errorf("the agent's service doesn't run it:\n%s", unit)
	}
	boot := func() {
		if code := r.sb.exec(true, r.sb.read(bootPath), nil, &bytes.Buffer{}, &bytes.Buffer{}); code != 0 {
			t.Errorf("exit %d", code)
		}
	}
	open := r.sb.read("/fw.rules")
	boot() // the agent starts again, and nothing was lost
	if got := r.sb.read("/fw.rules"); got != open {
		t.Errorf("rules were added twice:\n%s", got)
	}
	r.sb.put("/fw.rules", "4 22 \"theirs\"\n", 0o644)
	boot()
	if got := r.sb.read("/fw.rules"); !strings.Contains(got, " 443 \"nasnet-setup 443/tcp\"") || !strings.Contains(got, " 9090 \"nasnet-setup 9090/tcp\"") {
		t.Errorf("after a restart the firewall has\n%s", got)
	}
	u := panelRig(t, system.ToolUFW)
	if _, err := u.install(); err != nil {
		t.Fatal(err)
	}
	if u.sb.exists(bootPath) || u.sb.read(agentUnitPath) != agentUnitText {
		t.Error("ufw keeps its rules itself, and got a script")
	}
}

func TestPanelInstall_WhatItTookHasNoLogin(t *testing.T) {
	r := panelRig(t, system.ToolUFW)
	r.login.Passphrase = "open-sesame"
	res, err := r.install()
	if err != nil {
		t.Fatal(err)
	}
	if string(res.Took) != r.sb.read(markerPath) {
		t.Errorf("Took isn't the marker:\n%s", res.Took)
	}
	for _, p := range r.sb.tree("/etc", "/var", "/usr", "/run") {
		if s := r.sb.read(p); strings.Contains(s, r.login.Password) || strings.Contains(s, "open-sesame") {
			t.Errorf("the login is in %s", p)
		}
	}
}

func TestInstall_TheManagedProfileGetsNoneOfIt(t *testing.T) {
	r := newInstallRig(t)
	if _, err := r.install(); err != nil {
		t.Fatal(err)
	}
	if r.sb.exists(cleanPath) || r.sb.exists(bootPath) || r.sb.read(agentUnitPath) != agentUnitText {
		t.Error("the plugin's install writes what only the panel's needs")
	}
}

func TestRemoveWithAgent_StopsWhereItShould(t *testing.T) {
	down := status.Error(codes.Unavailable, "no route to host")
	for _, c := range []struct {
		name   string
		marker string
		fail   func(string) error
		took   bool
		want   error
	}{
		{"nobody answers", "", func(string) error { return down }, true, ErrUnreachable},
		{"another hub's", `{"ca_sha256":"other","agent":true,"xray_binary":true,"xray_unit":true,"xray_config":true}`, nil, true, ErrOtherHub},
		{"no marker and nothing kept", "-", nil, false, ErrOtherHub},
	} {
		r := panelRig(t, system.ToolNone)
		res, err := r.install()
		if err != nil {
			t.Fatal(err)
		}
		if c.marker != "" {
			r.sb.put(markerPath, strings.Trim(c.marker, "-"), 0o644)
		}
		if !c.took {
			res.Took = nil
		}
		a := &sandboxAgent{r: r, fail: c.fail}
		if err := r.env.RemoveWithAgent(context.Background(), a, r.node, res.Took, nil); !errors.Is(err, c.want) {
			t.Errorf("%s: %v", c.name, err)
		}
		if a.gone || !r.sb.exists(agentBin) {
			t.Errorf("%s: the agent was removed", c.name)
		}
	}
}

func TestInspect_PicksPortsAndChangesNothing(t *testing.T) {
	people := []int{443, 8443, 2053}
	for _, c := range []struct {
		name  string
		rules string
		busy  map[int]string
		ours  bool
		want  []int
	}{
		{name: "all free", want: []int{443, 9090}},
		{name: "a web server", busy: map[int]string{443: "nginx"}, want: []int{8443, 9090}},
		{name: "a holder without a name", busy: map[int]string{443: ""}, want: []int{8443, 9090}},
		{name: "closed on purpose", rules: "ufw deny 443/tcp\nufw deny 8443\n", want: []int{2053, 9090}},
		{name: "nothing left", busy: map[int]string{443: "nginx", 8443: "nginx", 2053: "nginx"}, want: []int{0, 9090}},
		{name: "our own", ours: true, want: []int{443, 9090}},
	} {
		r := panelRig(t, system.ToolUFW)
		if c.ours {
			if _, err := r.install(); err != nil {
				t.Fatal(err)
			}
			r.sb.listening(443, "xray")
		}
		if c.rules != "" {
			r.sb.put("/fw.rules", c.rules, 0o644)
		}
		for p, who := range c.busy {
			r.sb.listening(p, who)
		}
		before, rules := r.sb.snapshot(), r.sb.read("/fw.rules")
		i, err := r.env.Inspect(context.Background(), r.node, r.login, people, []int{9090, 9190})
		if err != nil {
			t.Errorf("%s: %v", c.name, err)
			continue
		}
		if !slices.Equal(i.Ports, c.want) || i.Firewall != system.ToolUFW || i.Arch != "amd64" || (i.Agent == AgentOurs) != c.ours {
			t.Errorf("%s: %+v", c.name, i)
		}
		if who, taken := i.Taken(443); taken && who != c.busy[443] && !c.ours {
			t.Errorf("%s: 443 is held by %q", c.name, who)
		}
		if d := diff(before, r.sb.snapshot()); len(d) > 0 || r.sb.read("/fw.rules") != rules {
			t.Errorf("%s: looking changed %q", c.name, d)
		}
	}
}

func TestInspect_ReadsThePublicAddresses(t *testing.T) {
	want := fmt.Sprint([]string{"203.0.113.7", "198.51.100.20", "2001:db8::7"})
	for name, ip := range map[string]string{
		"with ip": `[ "$*" = "-o addr show" ] && cat <<'END'
1: lo    inet 127.0.0.1/8 scope host lo\       valid_lft forever preferred_lft forever
1: lo    inet6 ::1/128 scope host noprefixroute \       valid_lft forever preferred_lft forever
2: eth0    inet 203.0.113.7/24 brd 203.0.113.255 scope global eth0\       valid_lft forever preferred_lft forever
2: eth0    inet 198.51.100.20/32 scope global eth0:1\       valid_lft forever preferred_lft forever
2: eth0    inet 203.0.113.7/24 scope global secondary eth0\       valid_lft forever preferred_lft forever
2: eth0    inet6 2001:db8::7/64 scope global \       valid_lft forever preferred_lft forever
2: eth0    inet6 fe80::1/64 scope link \       valid_lft forever preferred_lft forever
3: tun0    inet 10.8.0.2 peer 203.0.113.99/32 scope global tun0\       valid_lft forever preferred_lft forever
END`,
		"without": "exit 127",
	} {
		r := panelRig(t, system.ToolNone)
		r.sb.addScript("ip", ip)
		r.sb.addScript("hostname", `[ "$1" = -I ] && echo "203.0.113.7 10.8.0.2 198.51.100.20 2001:db8::7 "`)
		i, err := r.env.Inspect(context.Background(), r.node, r.login)
		if err != nil {
			t.Fatal(err)
		}
		if got := fmt.Sprint(i.Addrs); got != want {
			t.Errorf("%s: %s, want %s", name, got, want)
		}
	}
	var many strings.Builder
	for n := range 2000 {
		fmt.Fprintf(&many, "2001:db8::%x\n", n+1)
	}
	if got := len(parseAddrs(many.String())); got != maxAddrs {
		t.Errorf("%d addresses", got)
	}
}

func TestInspect_AServerThatNeverStopsTalking(t *testing.T) {
	r := panelRig(t, system.ToolNone)
	r.sb.addScript("uname", "head -c 6000000 /dev/zero | tr '\\0' x")
	if _, err := r.env.Inspect(context.Background(), r.node, r.login); !errors.Is(err, ErrConnectionLost) || len(err.Error()) > 1000 {
		t.Errorf("%v", err)
	}
}

// liar is an agent that says what it likes.
type liar struct {
	sandboxAgent
	says  []string
	calls int
}

func (l *liar) ExecuteCommand(context.Context, string, int) (*pb.ExecuteCommandResponse, error) {
	l.calls++
	return &pb.ExecuteCommandResponse{Success: true, Stdout: l.says[min(l.calls, len(l.says))-1]}, nil
}

func TestAgentRunner_ReadsNoMoreThanItShould(t *testing.T) {
	page := strings.Repeat("QUFB", 2000)
	for name, c := range map[string]struct {
		says  []string
		calls int
	}{
		"a size nobody sends": {[]string{"0 /run/x 999999999", ""}, 1},
		"less than nothing":   {[]string{"0 /run/x -4", ""}, 1},
		"more than was asked": {[]string{"0 /run/x 8000", page}, 2},
	} {
		l := &liar{says: c.says}
		if _, err := agentRunner(l)(context.Background(), "", "nft", "list"); !errors.Is(err, errTooMuch) || l.calls != c.calls {
			t.Errorf("%s: %v after %d calls", name, err, l.calls)
		}
	}
}

func TestInspect_ReadsTheRoomOnTheDisk(t *testing.T) {
	r := panelRig(t, system.ToolNone)
	r.sb.addScript("df", `echo "Filesystem 1024-blocks Used Available Capacity Mounted on"; echo "/dev/vda1 2000000 1960000 40000 98% /"`)
	i, err := r.env.Inspect(context.Background(), r.node, r.login)
	if err != nil {
		t.Fatal(err)
	}
	if got := i.FreeAt("/usr/local/bin"); got != 40000<<10 || i.FreeAt("/nowhere") != -1 {
		t.Errorf("%d bytes free, %+v", got, i.Free)
	}
}

// A question cut off in the middle was once taken for a no: "this server has no gzip".
func TestInstall_AQuestionThatWasCutOffIsAskedAgain(t *testing.T) {
	for _, cmd := range []string{cmdUname, cmdSystemd, cmdGzip, cmdSHA256, cmdMarker, cmdListeners, cmdUFW, cmdReadRetries2, cmdJournal} {
		for _, back := range []bool{true, false} {
			r := newInstallRig(t)
			if cmd == cmdJournal {
				r.sb.env["FAKE_NO_START"] = "1"
			}
			r.shell.failOn = func(c string) error {
				if c == cmd {
					return &installer.CommandError{Cmd: c, Err: &ssh.ExitMissingError{}}
				}
				return nil
			}
			r.connectFn = func(context.Context, installer.Target) (Shell, error) {
				if len(r.targets) == 1 {
					return r.shell, nil
				}
				if !back {
					return nil, errors.New("no route to host")
				}
				return &fakeShell{sb: r.sb, root: true}, nil
			}
			res, err := r.install()
			switch {
			case !back:
				if !errors.Is(err, ErrConnectionLost) {
					t.Errorf("%s: the cut was taken for an answer: %v", cmd, err)
				}
			case cmd == cmdJournal:
				if !errors.Is(err, ErrAgentNotStarted) {
					t.Errorf("%s: %v", cmd, err)
				}
			case err != nil || res.Arch != "amd64" || !r.sb.exists(sysctlPath):
				t.Errorf("%s: %+v %v", cmd, res, err)
			}
		}
	}
}

// With the real SSH client, whose errors say it in several ways.
func TestInstall_ACutConnectionHasItsOwnKind(t *testing.T) {
	r, c := lineRig(t)
	r.files.padding = 24 << 20
	r.sb.decoys()
	c.after(4<<20, c.cut)
	before := r.sb.snapshot()
	res, err := r.install()
	if !errors.Is(err, ErrConnectionLost) || !strings.Contains(err.Error(), "Couldn't upload the agent: the connection to the server was lost") || !res.Changed {
		t.Fatalf("%v, %+v", err, res)
	}
	if err := r.env.UndoInstall(context.Background(), r.node, r.login, nil); err != nil {
		t.Fatal(err)
	}
	if d := diff(before, r.sb.snapshot()); len(d) > 0 {
		t.Errorf("left on the server: %q", d)
	}
	if _, err := r.install(); err != nil {
		t.Errorf("the second try: %v", err)
	}
}
