package vps

import (
	"bytes"
	"compress/gzip"
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"google.golang.org/grpc/metadata"

	"github.com/nasnet-community/nasnet-panel-linux/internal/homevpn/domain"
	nodeDomain "github.com/nasnet-community/nasnet-panel-linux/internal/node/domain"
	nodeUC "github.com/nasnet-community/nasnet-panel-linux/internal/node/usecase"
	"github.com/nasnet-community/nasnet-panel-linux/internal/remotenodes/agentops"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/agent"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/agent/pb"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/agent/wanted"
)

// How the VPS takes a build. Every one is a file with a word in it.
const (
	oldXray, goodXray = "xray 26.11.9", "xray 26.12.1"
	noTunnel          = "xray 26.12.1 without a tunnel"
	noStart           = "broken"
	oldAgent          = "agent v1.4.0"
)

var errGone = errors.New("the VPS doesn't answer")

// box is a VPS: its two programs are files, and its shell is a real one with
// the few tools of a server that this Mac has not.
type box struct {
	*bench
	dir string

	mu        sync.Mutex
	pid       int64
	runs      map[domain.VPSPart]string // what was in the files at the last start
	restarts  int                       // by the VPS itself
	scripts   []string
	arch      string                        // as the VPS says
	xray      string                        // the build the store gives
	agent     string                        // the build AutoUpdateAgent brings
	refuse    error                         // of a push that never begins
	halfway   func(push context.Context)    // while a build is sent
	during    func(script string)           // while the VPS runs it
	sent      func(swap func() error) error // once all of a build is there
	gone      bool                          // out of reach
	cutOff    bool                          // out of reach once a build arrived
	noSystemd bool
	older     bool // its agent knows nothing of the third file
}

func newBox(t *testing.T) *box {
	t.Helper()
	v := &box{bench: newBench(t), dir: t.TempDir(), arch: "arm64", xray: goodXray, agent: "agent v1.5.0"}
	shims := map[string]string{
		// The minute ends with a sign, see ExecuteCommand, or with the test.
		"sleep":   "[ $1 != 60 ] || while [ -e " + v.at("bin") + " ] && [ ! -e " + v.at("minute") + " ]; do /bin/sleep 0.01; done\nexec /bin/sleep 0.01",
		"timeout": "shift\nexec \"$@\"",
		"systemd-run": "[ ! -e " + v.at("no-systemd") + " ] || { echo no bus >&2; exit 1; }\nshift 2\n\"$@\" >/dev/null 2>&1 &\n" +
			"echo $! > " + v.at("guard"),
		"systemctl": "case \"$*\" in\n\"stop nasnet-put-back\") [ -e " + v.at("guard") + " ] && kill $(cat " + v.at("guard") + ") 2>/dev/null; rm -f " + v.at("guard") + ";;\n" +
			"\"restart nasnet-agent\") echo again >> " + v.at("restarts") + ";;\nesac\nexit 0",
	}
	for name, body := range shims {
		v.put(filepath.Join("bin", name), "#!/bin/sh\n"+body+"\n")
	}
	v.put("xray", oldXray)
	v.put("nasnet-agent", oldAgent)
	v.Installer.waits = waits{every: 5 * time.Millisecond, back: 3 * time.Second, settle: 5 * time.Millisecond}
	v.Installer.whereIs = map[domain.VPSPart]string{domain.PartXray: v.at("xray"), domain.PartAgent: v.at("nasnet-agent")}
	v.Installer.d.Nodes, v.Installer.d.Xray = v, v
	v.start()
	// The guard ends by itself: nothing may be left of it after the test.
	t.Cleanup(func() { _ = os.Remove(before(v.at("xray"))); _ = os.Remove(before(v.at("nasnet-agent"))) })
	return v
}

func (v *box) at(name string) string { return filepath.Join(v.dir, name) }

// put swaps a file in, as the agent does.
func (v *box) put(name, body string) {
	v.t.Helper()
	path := v.at(name)
	if err := errors.Join(os.MkdirAll(filepath.Dir(path), 0o755), os.WriteFile(path+".new", []byte(body), 0o755), os.Rename(path+".new", path)); err != nil {
		v.t.Fatal(err)
	}
}

func (v *box) has(name string) string {
	b, err := os.ReadFile(v.at(name))
	if err != nil {
		return ""
	}
	return string(b)
}

func (v *box) start() {
	v.pid++
	v.runs = map[domain.VPSPart]string{domain.PartXray: v.has("xray"), domain.PartAgent: v.has("nasnet-agent")}
}

// now looks at the VPS as it is. The caller has the lock.
func (v *box) now() error {
	if n := strings.Count(v.has("restarts"), "again"); n > v.restarts {
		v.restarts, v.gone = n, false
		v.start()
	}
	if v.gone {
		return errGone
	}
	return nil
}

func (v *box) arrives(name, body string) error {
	v.mu.Lock()
	defer v.mu.Unlock()
	v.put(name, body)
	v.start()
	v.gone = v.cutOff
	return v.now()
}

func (v *box) guarded() bool { return v.has("guard") != "" }

// takes is what the VPS does with a build that is all there. The panel may have
// hung up by then.
func (v *box) takes(ctx context.Context, name, body string) error {
	md, _ := metadata.FromOutgoingContext(ctx)
	asked := metadata.NewIncomingContext(context.Background(), md)
	swap := func() error {
		if !v.older && wanted.Gone(asked, v.at(name)) {
			return errors.New("taken back")
		}
		return v.arrives(name, body)
	}
	if v.sent != nil {
		return v.sent(swap)
	}
	return swap()
}

// clean fails the test if anything of an update is left.
func (v *box) clean() {
	v.t.Helper()
	for _, name := range []string{"xray", "nasnet-agent"} {
		for _, end := range []string{".before", ".before.2", ".wanted"} {
			if _, err := os.Lstat(v.at(name + end)); err == nil {
				v.t.Errorf("%s%s is left", name, end)
			}
		}
	}
	if v.guarded() {
		v.t.Error("the guard still runs")
	}
}

func (v *box) GetNodeClient(context.Context, uint) (agent.NodeClient, error) {
	return &onBox{v: v}, nil
}

func (v *box) EnsureAndLoad(version, arch string) ([]byte, string, error) {
	if arch != "arm64" {
		v.t.Errorf("asked for Xray for %q", arch)
	}
	return []byte(v.xray), "sum of " + version, v.fail["store"]
}

func (v *box) AutoUpdateAgent(ctx context.Context, _ uint, _ chan<- nodeUC.UpdateProgress) error {
	if v.refuse != nil {
		return v.refuse
	}
	return v.takes(ctx, "nasnet-agent", v.agent)
}

type onBox struct {
	agent.NodeClient
	v *box
}

func (c *onBox) Close() error { return nil }

func (c *onBox) ask(get func()) error {
	c.v.mu.Lock()
	defer c.v.mu.Unlock()
	if err := c.v.now(); err != nil {
		return err
	}
	get()
	return nil
}

func (c *onBox) GetVersion(context.Context) (out *agent.VersionInfo, _ error) {
	return out, c.ask(func() {
		out = &agent.VersionInfo{Arch: c.v.arch, XrayVersion: "Xray " + strings.TrimPrefix(c.v.runs[domain.PartXray], "xray "),
			AgentVersion: strings.TrimPrefix(c.v.runs[domain.PartAgent], "agent ")}
	})
}

func (c *onBox) GetSelfChecksum(context.Context) (out *agent.ChecksumResult, _ error) {
	return out, c.ask(func() { out = &agent.ChecksumResult{Checksum: sum([]byte(c.v.runs[domain.PartAgent]))} })
}

func (c *onBox) GetStatus(context.Context) (out *pb.NodeStatus, _ error) {
	return out, c.ask(func() {
		runs := c.v.runs[domain.PartXray]
		out = &pb.NodeStatus{XrayRunning: runs != noStart, XrayPid: c.v.pid, XrayVersion: strings.TrimSuffix(strings.TrimPrefix(runs, "xray "), " without a tunnel")}
	})
}

func (c *onBox) GetUserOnlineIPs(_ context.Context, email string) (out map[string]int64, _ error) {
	if email != (&nodeDomain.ReverseTunnel{ID: 5}).Email() {
		c.v.t.Errorf("asked for %s", email)
	}
	return out, c.ask(func() {
		if c.v.runs[domain.PartXray] != noTunnel && c.v.runs[domain.PartAgent] != "agent without a tunnel" {
			out = map[string]int64{"203.0.113.57": 1}
		}
	})
}

func (c *onBox) ExecuteCommand(ctx context.Context, script string, _ int) (*pb.ExecuteCommandResponse, error) {
	if c.v.during != nil {
		c.v.during(script)
	}
	if strings.HasPrefix(script, "[ ! -e ") && c.v.has("minute") == "" {
		c.v.put("minute", "over") // the panel gave up on the new build, and the minute is longer than that
	}
	if err := c.ask(func() { c.v.scripts = append(c.v.scripts, script) }); err != nil {
		return nil, err
	}
	cmd := exec.Command("/bin/sh", "-c", script)
	cmd.Env = []string{"PATH=" + c.v.at("bin") + ":/bin:/usr/bin"}
	var said bytes.Buffer
	cmd.Stderr = &said
	err := cmd.Run()
	var exit *exec.ExitError
	if err != nil && !errors.As(err, &exit) {
		return nil, err
	}
	if ctx.Err() != nil {
		return nil, ctx.Err() // it ran, and nobody heard
	}
	return &pb.ExecuteCommandResponse{Success: err == nil, ExitCode: int32(cmd.ProcessState.ExitCode()), Stderr: said.String()}, nil
}

func (c *onBox) PushXrayBinary(ctx context.Context, version, hash string, r io.Reader, restart, gzipped bool) error {
	if c.v.refuse != nil {
		return c.v.refuse
	}
	if hash != "sum of "+version || !restart || !gzipped {
		c.v.t.Errorf("sent as %s %s, restart %v, gzip %v", version, hash, restart, gzipped)
	}
	if !c.v.guarded() {
		c.v.t.Error("the VPS couldn't help itself")
	}
	if c.v.halfway != nil {
		c.v.halfway(ctx)
	}
	if ctx.Err() != nil {
		return ctx.Err()
	}
	z, err := gzip.NewReader(r)
	if err != nil {
		return err
	}
	plain, err := io.ReadAll(z)
	if err != nil {
		return err
	}
	// All of it is here, and now nobody may hang up.
	if _, err := io.Copy(io.Discard, r); err != nil || ctx.Err() != nil {
		return errors.Join(err, ctx.Err())
	}
	return c.v.takes(ctx, "xray", string(plain))
}

var (
	toXray  = domain.VPSUpdate{Part: domain.PartXray, From: "26.11.9", To: "26.12.1"}
	toAgent = domain.VPSUpdate{Part: domain.PartAgent, From: "v1.4.0", To: "v1.5.0", Build: sum([]byte("agent v1.5.0"))}
	onVPS   = domain.VPSInstalled{Address: inIran, NodeID: 12, AgentPort: 9090}
)

func TestUpdateVPS(t *testing.T) {
	lost := errors.New("the line broke")
	for _, c := range []struct {
		name string
		u    domain.VPSUpdate
		set  func(v *box)
		runs string // afterwards, of the part that is updated
		back bool   // it says that the old build came back
		err  error
	}{
		{name: "a new Xray", u: toXray, runs: goodXray},
		{name: "a new agent", u: toAgent, runs: "agent v1.5.0"},
		{name: "people don't come back", u: toXray, set: func(v *box) { v.xray = noTunnel }, runs: oldXray, back: true},
		{name: "it doesn't start", u: toXray, set: func(v *box) { v.xray = noStart }, runs: oldXray, back: true},
		{name: "another version than it says", u: toXray, set: func(v *box) { v.xray = "xray 26.12.0" }, runs: oldXray, back: true},
		{name: "the agent cuts people off", u: toAgent, set: func(v *box) { v.agent = "agent without a tunnel" }, runs: oldAgent, back: true},
		{name: "the new agent never answers", u: toAgent, set: func(v *box) { v.cutOff = true }, runs: oldAgent, back: true},
		{name: "refused", u: toXray, set: func(v *box) { v.refuse = lost }, runs: oldXray, err: lost},
		{name: "the agent is refused", u: toAgent, set: func(v *box) { v.refuse = lost }, runs: oldAgent, err: lost},
		{name: "nothing to send", u: toXray, set: func(v *box) { v.fail["store"] = lost }, runs: oldXray, err: lost},
	} {
		t.Run(c.name, func(t *testing.T) {
			t.Parallel()
			v := newBox(t)
			if c.set != nil {
				c.set(v)
			}
			err := v.UpdateVPS(t.Context(), onVPS, c.u, 5)
			if back := errors.Is(err, domain.ErrWentBack); back != c.back || c.err != nil && !errors.Is(err, c.err) || c.err == nil && !c.back && err != nil {
				t.Errorf("%v", err)
			}
			v.mu.Lock()
			defer v.mu.Unlock()
			if err := v.now(); err != nil || v.runs[c.u.Part] != c.runs {
				t.Errorf("the VPS runs %q, want %q: %v", v.runs[c.u.Part], c.runs, err)
			}
			if c.back {
				_ = os.Remove(v.at("guard")) // it did its work, and ends by itself
			}
			v.clean()
			if c.err != nil && v.pid != 1 {
				t.Error("people were cut off for nothing")
			}
		})
	}
}

// Xray that has no tunnel yet, because the router was off, is no worse later.
func TestUpdateVPS_NobodyWasConnected(t *testing.T) {
	v := newBox(t)
	v.xray = noTunnel
	v.put("xray", noTunnel)
	v.start()
	if err := v.UpdateVPS(t.Context(), onVPS, toXray, 5); err != nil {
		t.Error(err)
	}
}

// Without the guard a bad build could lock us out, so nothing is sent.
func TestUpdateVPS_NoGuardNoUpdate(t *testing.T) {
	v := newBox(t)
	v.put("no-systemd", "x")
	if err := v.UpdateVPS(t.Context(), onVPS, toXray, 5); err == nil || errors.Is(err, domain.ErrWentBack) || !strings.Contains(err.Error(), "no bus") {
		t.Errorf("%v", err)
	}
	if v.pid != 1 || v.has("xray") != oldXray {
		t.Errorf("the VPS has %q", v.has("xray"))
	}
	v.clean()
}

// The VPS sets its guard up when somebody clicks. A guard that stays would undo
// the next update from the server's own page.
func TestUpdateVPS_AClickWhileTheGuardIsSetUp(t *testing.T) {
	for _, u := range []domain.VPSUpdate{toXray, toAgent} {
		v := newBox(t)
		ctx, cancel := context.WithCancel(t.Context())
		v.during = func(script string) {
			if strings.Contains(script, "systemd-run") {
				cancel()
			}
		}
		if err := v.UpdateVPS(ctx, onVPS, u, 5); !errors.Is(err, context.Canceled) || errors.Is(err, domain.ErrWentBack) {
			t.Errorf("%s: %v", u.Part, err)
		}
		if v.pid != 1 {
			t.Errorf("%s: a build was sent after the click", u.Part)
		}
		v.clean()
	}
}

// An agent from before takes a build all the same, and nothing is left there.
func TestUpdateVPS_AnOlderAgent(t *testing.T) {
	for _, u := range []domain.VPSUpdate{toXray, toAgent} {
		v := newBox(t)
		v.older = true
		if err := v.UpdateVPS(t.Context(), onVPS, u, 5); err != nil || v.pid != 2 {
			t.Errorf("%s: %v", u.Part, err)
		}
		v.clean()
	}
}

// All of a build is there when the call ends, and a slow VPS gets to it later.
func TestUpdateVPS_ABuildTheVPSGetsToLate(t *testing.T) {
	lost := errors.New("the line broke")
	for _, u := range []domain.VPSUpdate{toXray, toAgent} {
		bin := map[domain.VPSPart]string{domain.PartXray: "xray", domain.PartAgent: "nasnet-agent"}[u.Part]
		for _, inTime := range []bool{false, true} {
			v := newBox(t)
			ctx, cancel := context.WithCancel(t.Context())
			var late func() error
			v.sent = func(swap func() error) error {
				if late = swap; inTime {
					if err := swap(); err != nil || !v.guarded() {
						t.Errorf("%s: %v, guard %v", u.Part, err, v.guarded())
					}
				}
				if u.Part == domain.PartXray {
					return lost
				}
				cancel()
				return ctx.Err()
			}
			v.during = func(script string) {
				if late != nil && !inTime && strings.HasPrefix(script, "systemctl stop") {
					_ = late() // the panel has looked, and is about to take the guard away
				}
			}
			err := v.UpdateVPS(ctx, onVPS, u, 5)
			if inTime {
				if err != nil || v.pid != 2 {
					t.Errorf("%s: it came in time: %v", u.Part, err)
				}
				v.clean()
				continue
			}
			if !errors.Is(err, lost) && !errors.Is(err, context.Canceled) || errors.Is(err, domain.ErrWentBack) {
				t.Errorf("%s: %v", u.Part, err)
			}
			v.clean()
			if err := late(); err == nil || v.pid != 1 || !strings.HasPrefix(v.has(bin), map[string]string{"xray": oldXray, "nasnet-agent": oldAgent}[bin]) {
				t.Errorf("%s: a build came in with nobody to watch it: %v, %q", u.Part, err, v.has(bin))
			}
		}
	}
}

// The VPS says itself which processor it has.
func TestAProcessorIsNoWayToOtherFiles(t *testing.T) {
	v := newBox(t)
	v.arch = "arm64/../../secret"
	if err := os.WriteFile(filepath.Join(filepath.Dir(v.Installer.d.AgentDir), "secret"), []byte("private"), 0o600); err != nil {
		t.Fatal(err)
	}
	got, err := v.NewerForVPS(t.Context(), onVPS, "")
	if err != nil || len(got) != 0 {
		t.Errorf("%+v, %v", got, err)
	}
	if err := v.UpdateVPS(t.Context(), onVPS, toXray, 5); err == nil || v.pid != 1 {
		t.Errorf("%v", err)
	}
	v.clean()
	for _, arch := range []string{"", "arm64/../../secret", "ARM64", "riscv64"} {
		if v.hasAgent(arch) {
			t.Errorf("there is an agent for %q", arch)
		}
	}
}

// What a VPS says goes into the log.
func TestWhatTheVPSSaysIsKeptShort(t *testing.T) {
	loud := fmt.Errorf("%w: %s", errGone, strings.Repeat("all\nmine\n", 5000))
	quiet := func(what string, err error) {
		t.Helper()
		if err == nil || !errors.Is(err, errGone) || len(err.Error()) > maxLogged+10 || strings.ContainsAny(err.Error(), "\n\r\x1b") {
			t.Errorf("%s: %.200v", what, err)
		}
	}
	v := newBox(t)
	v.refuse = loud
	quiet("an update", v.UpdateVPS(t.Context(), onVPS, toXray, 5))
	b := newBench(t)
	b.fail["install"], b.stop = loud, agentops.StepStartAgent
	_, err := b.InstallOnVPS(t.Context(), domain.VPSInstall{Access: b.access(), NodeID: 12, Port: 443}, nil)
	if p := domain.ProblemOf(err); p == nil {
		t.Errorf("an install: %.200v", err)
	} else {
		quiet("an install", p.Cause)
	}

	v = newBox(t)
	v.put("nasnet-agent", oldAgent+"-1-g"+strings.Repeat("a", 5000))
	v.start()
	if got, err := v.NewerForVPS(t.Context(), onVPS, ""); err != nil || len(got) != 1 || len(got[0].From) > maxVersion+3 {
		t.Errorf("%.200v, %v", got, err)
	}
}

func TestUpdateVPS_GivesWay(t *testing.T) {
	// In the middle of the upload the VPS keeps what it has.
	v := newBox(t)
	ctx, cancel := context.WithCancel(t.Context())
	v.halfway = func(push context.Context) {
		cancel()
		select {
		case <-push.Done(): // it hears of that a moment later
		case <-time.After(20 * time.Second):
			t.Error("the upload never heard of it")
		}
	}
	if err := v.UpdateVPS(ctx, onVPS, toXray, 5); !errors.Is(err, context.Canceled) || errors.Is(err, domain.ErrWentBack) {
		t.Errorf("%v", err)
	}
	if v.pid != 1 || v.has("xray") != oldXray || v.has("xray.before") != "" || v.guarded() {
		t.Errorf("the VPS has %q, before %q, guard %v", v.has("xray"), v.has("xray.before"), v.guarded())
	}
}

// The line goes right after the build came. The VPS takes the old one again
// without us.
func TestUpdateVPS_TheVPSHelpsItself(t *testing.T) {
	v := newBox(t)
	v.cutOff = true
	v.Installer.waits.back = 20 * time.Millisecond // we don't wait for it
	if err := v.UpdateVPS(t.Context(), onVPS, toXray, 5); err == nil {
		t.Error("nobody saw it work")
	}
	for range 2000 { // the second name goes last
		if v.has("xray.before") == "" {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	if v.has("xray") != oldXray || v.has("xray.before") != "" || strings.Count(v.has("restarts"), "again") != 1 {
		t.Errorf("the VPS has %q, before %q, restarted %q", v.has("xray"), v.has("xray.before"), v.has("restarts"))
	}
}

func TestNewerForVPS(t *testing.T) {
	for _, c := range []struct {
		name   string
		picked string // on this router, empty for the shipped one
		xray   string // on the VPS
		agent  string
		set    func(v *box)
		want   []domain.VPSUpdate
	}{
		{name: "both are the same", xray: oldXray, agent: strings.Repeat("agent", 1000)},
		{name: "both are older", xray: "xray 26.10.10", agent: oldAgent, want: []domain.VPSUpdate{
			{Part: domain.PartXray, From: "26.10.10", To: "26.11.9"}, {Part: domain.PartAgent, From: "v1.4.0", To: "v1.5.0", Build: "-"}}},
		{name: "the VPS is ahead", xray: goodXray, agent: "agent v1.6.0"},
		{name: "somebody picked a newer one", picked: "26.12.1", xray: oldXray, agent: "agent v1.6.0", want: []domain.VPSUpdate{toXray}},
		{name: "somebody picked an older one", picked: "26.10.10", xray: oldXray, agent: "agent v1.6.0"},
		{name: "nobody can tell", xray: "xray unknown", agent: "agent v1.6.0"},
		{name: "no agent for that processor", xray: oldXray, agent: oldAgent, set: func(v *box) { v.Installer.d.AgentDir = v.dir }},
	} {
		v := newBox(t)
		v.put("xray", c.xray)
		v.put("nasnet-agent", c.agent)
		v.start()
		if c.set != nil {
			c.set(v)
		}
		got, err := v.NewerForVPS(t.Context(), onVPS, c.picked)
		if err != nil || len(got) != len(c.want) {
			t.Errorf("%s: %+v %v", c.name, got, err)
			continue
		}
		for i, want := range c.want {
			if want.Build == "-" {
				want.Build = sum([]byte(strings.Repeat("agent", 1000)))
			}
			if got[i] != want {
				t.Errorf("%s: %+v, want %+v", c.name, got[i], want)
			}
		}
	}
	v := newBox(t)
	v.gone = true
	if got, err := v.NewerForVPS(t.Context(), onVPS, ""); !errors.Is(err, errGone) {
		t.Errorf("a silent VPS: %+v %v", got, err)
	}
}
