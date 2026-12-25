package vps

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"net/netip"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"golang.org/x/crypto/ssh"

	"github.com/nasnet-community/nasnet-panel-linux/internal/homevpn/domain"
	homevpnUC "github.com/nasnet-community/nasnet-panel-linux/internal/homevpn/usecase"
	nodeDomain "github.com/nasnet-community/nasnet-panel-linux/internal/node/domain"
	nodeUC "github.com/nasnet-community/nasnet-panel-linux/internal/node/usecase"
	"github.com/nasnet-community/nasnet-panel-linux/internal/remotenodes/agentops"
	"github.com/nasnet-community/nasnet-panel-linux/internal/remotenodes/model"
	"github.com/nasnet-community/nasnet-panel-linux/internal/setup/system"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/agent"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/agent/certs"
)

var (
	_       homevpnUC.VPSInstaller = (*Installer)(nil)
	_       Certs                  = (nodeUC.CertificateUsecase)(nil)
	_       server                 = (*agentops.Env)(nil)
	inIran                         = netip.MustParseAddr("203.0.113.7")
	abroad                         = netip.MustParseAddr("198.51.100.7")
	errDown                        = &agentops.UnreachableError{What: "ssh", Host: "203.0.113.7", Port: 22, Err: errors.New("no route to host")}
	errLost                        = fmt.Errorf("cut: %w", agentops.ErrConnectionLost)
)

const (
	pass   = "correct-horse-battery"
	hostFP = "SHA256:pinned"
)

// bench is an Installer whose VPS says what a test wants.
type bench struct {
	*Installer
	t     *testing.T
	calls []string
	dials int
	log   bytes.Buffer
	ca    *certs.CertificateInfo
	node  nodeDomain.Node
	says  agentops.Inspection
	fail  map[string]error // by call
	stop  string           // the step an install fails at
	link  error
	undo  func(context.Context)
	seen  model.Node
}

func newBench(t *testing.T) *bench {
	t.Helper()
	b := &bench{
		t: t, fail: map[string]error{},
		node: nodeDomain.Node{ID: 12, UUID: "0b0c", Name: "VPS in Iran", IP: inIran.String(), AgentPort: 9090},
		says: agentops.Inspection{
			OS: "Debian GNU/Linux 13 (trixie)", Machine: "aarch64", Arch: "arm64", Firewall: system.ToolUFW,
			Free: []agentops.FreeSpace{{Path: "/usr/local/bin", Bytes: 4 << 30}},
		},
	}
	dir := t.TempDir()
	for name, body := range map[string]string{"nasnet-agent-linux-arm64": strings.Repeat("agent", 1000), "VERSION": "v1.5.0\n"} {
		if err := os.WriteFile(filepath.Join(dir, name), []byte(body), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	b.Installer = New(Deps{
		Certs: b, Nodes: b, Xray: b, AgentDir: dir, Log: slog.New(slog.NewTextHandler(&b.log, nil)),
		InIran: func(_ context.Context, a netip.Addr) bool { return a == inIran },
	})
	b.open = func(*agentops.Env) server { return b }
	return b
}

func (b *bench) access() domain.VPSAccess {
	return domain.VPSAccess{Address: inIran, HostKey: hostFP, Login: domain.Login{Password: pass}, Dial: func(context.Context, string, string) (net.Conn, error) {
		b.dials++
		return nil, errors.New("no route to host")
	}}
}

func (b *bench) did(what string) error {
	b.calls = append(b.calls, what)
	return b.fail[what]
}

// the panel's side

func (b *bench) HasCA(context.Context) bool { return b.ca != nil }
func (b *bench) InitializeCA(context.Context, *certs.CAConfig) (*nodeDomain.AgentCertificate, error) {
	ca, err := certs.GenerateCA(certs.DefaultCAConfig())
	b.ca = ca
	return nil, err
}
func (b *bench) GetCA(context.Context) (*nodeDomain.AgentCertificate, error) {
	return &nodeDomain.AgentCertificate{Certificate: b.ca.Certificate}, nil
}
func (b *bench) GetCertificateBundle(_ context.Context, id uint) (*nodeUC.CertBundle, error) {
	c, err := certs.GenerateAgentCert(&certs.AgentCertConfig{NodeID: id, NodeName: b.node.Name, IPAddresses: []string{b.node.IP}, ValidMonths: 12}, b.ca.Certificate, b.ca.PrivateKey)
	if err != nil {
		return nil, err
	}
	return &nodeUC.CertBundle{AgentCert: c.Certificate, AgentKey: c.PrivateKey}, nil
}
func (b *bench) GenerateEphemeralClientCert(context.Context) (*nodeDomain.AgentCertificate, error) {
	return nil, errors.New("not here")
}
func (b *bench) GetNode(_ context.Context, id uint) (*nodeDomain.Node, error) {
	if id != b.node.ID {
		return nil, errors.New("record not found")
	}
	return &b.node, nil
}
func (b *bench) AutoUpdateAgent(context.Context, uint, chan<- nodeUC.UpdateProgress) error {
	return errors.New("not here")
}
func (b *bench) GetNodeClient(context.Context, uint) (agent.NodeClient, error) {
	if b.link != nil {
		return nil, b.link
	}
	return &closer{b: b}, nil
}

type closer struct {
	agent.NodeClient
	b *bench
}

func (c *closer) Close() error { return c.b.did("close") }

func (b *bench) Pinned() string { return "26.11.9" }
func (b *bench) EnsureAndLoad(version, arch string) ([]byte, string, error) {
	return bytes.Repeat([]byte("xray"), 1000), "sum", b.did("xray " + version + " " + arch)
}

// the VPS's side

func (b *bench) Probe(context.Context, string, int) (string, error) {
	return "SHA256:first", b.did("probe")
}

// Inspect picks ports the way the real one does, with no firewall in the way.
func (b *bench) Inspect(_ context.Context, n model.Node, l agentops.Login, want ...[]int) (*agentops.Inspection, error) {
	b.seen = n
	if l.Password != pass {
		b.t.Error("the login didn't arrive")
	}
	if err := b.did("inspect"); err != nil {
		return nil, err
	}
	i := b.says
	i.Ports = nil
	for _, list := range want {
		at := slices.IndexFunc(list, func(p int) bool { _, taken := i.Taken(p); return !taken })
		i.Ports = append(i.Ports, append(list, 0)[max(at, 0)])
		if at < 0 {
			i.Ports[len(i.Ports)-1] = 0
		}
	}
	return &i, nil
}

func (b *bench) InstallAgent(_ context.Context, n model.Node, _ agentops.Login, o agentops.InstallOptions, p agentops.Progress) (agentops.InstallResult, error) {
	b.seen = n
	err := b.did("install")
	changed := false
	for _, step := range agentops.InstallPlan() {
		p(agentops.Step{Name: step, State: agentops.StateRunning})
		changed = changed || step == agentops.StepPrepareServer
		if step == b.stop {
			return agentops.InstallResult{Changed: changed}, err
		}
	}
	return agentops.InstallResult{Changed: true, NodeUUID: o.NodeUUID, Took: []byte(`{"agent":true}`)}, nil
}

func (b *bench) InstallXray(_ context.Context, _ model.Node, p agentops.Progress) error {
	p(agentops.Step{Name: agentops.StepUploadXray, State: agentops.StateRunning})
	return b.did("push")
}

func (b *bench) UndoInstall(ctx context.Context, _ model.Node, l agentops.Login, _ agentops.Progress) error {
	if l.Password != pass {
		b.t.Error("the clean-up has no login")
	}
	if b.undo != nil {
		b.undo(ctx)
	}
	return b.did("undo")
}

func (b *bench) RemoveWithAgent(_ context.Context, _ agentops.FullAgent, n model.Node, took []byte, _ agentops.Progress) error {
	b.seen = n
	return b.did("remove " + string(took))
}

func TestLook_EveryResult(t *testing.T) {
	on443 := []agentops.Listener{{Proto: "tcp", Addr: "0.0.0.0", Port: 443, Process: "nginx"}}
	for _, c := range []struct {
		name string
		set  func(b *bench, a *domain.VPSAccess)
		want domain.VPSCheck
		none bool // nothing may leave the router
		port int  // the one somebody asks for
	}{
		{name: "ready", want: domain.VPSCheck{Result: domain.VPSReady, Port: 443}},
		{name: "another port", port: 2053, want: domain.VPSCheck{Result: domain.VPSReady, Port: 2053}},
		{name: "another port, taken", port: 2053, set: func(b *bench, _ *domain.VPSAccess) {
			b.says.Listeners = []agentops.Listener{{Proto: "tcp", Port: 2053, Process: "x-ui"}}
		}, want: domain.VPSCheck{Result: domain.VPSReady, Port: 443, PortTakenBy: "x-ui"}},
		{name: "a web server", set: func(b *bench, _ *domain.VPSAccess) { b.says.Listeners = on443 }, want: domain.VPSCheck{Result: domain.VPSReady, Port: 8443, PortTakenBy: "nginx"}},
		{name: "somebody on 443", set: func(b *bench, _ *domain.VPSAccess) {
			b.says.Listeners = []agentops.Listener{{Proto: "tcp", Port: 443}}
		}, want: domain.VPSCheck{Result: domain.VPSReady, Port: 8443, PortTakenBy: "another program"}},
		{name: "the first time", set: func(_ *bench, a *domain.VPSAccess) { a.HostKey = "" }, want: domain.VPSCheck{Result: domain.VPSReady, Port: 443, HostKey: "SHA256:first"}},
		{name: "ours from before", set: func(b *bench, _ *domain.VPSAccess) { b.says.Agent, b.says.AgentNode = agentops.AgentOurs, 12 }, want: domain.VPSCheck{Result: domain.VPSReady, Port: 443}},
		{name: "abroad", set: func(_ *bench, a *domain.VPSAccess) { a.Address = abroad }, want: domain.VPSCheck{Result: domain.VPSForeign}, none: true},
		{name: "no login", set: func(_ *bench, a *domain.VPSAccess) { a.Login = domain.Login{KeyPassphrase: "x"} }, want: domain.VPSCheck{Result: domain.VPSLoginFailed}, none: true},
		{name: "silent", set: failing("inspect", errDown), want: domain.VPSCheck{Result: domain.VPSUnreachable}},
		{name: "silent at the host key", set: func(b *bench, a *domain.VPSAccess) { a.HostKey, b.fail["probe"] = "", errDown }, want: domain.VPSCheck{Result: domain.VPSUnreachable, HostKey: "-"}},
		{name: "cut off", set: failing("inspect", errLost), want: domain.VPSCheck{Result: domain.VPSUnreachable}},
		{name: "too slow", set: failing("inspect", context.DeadlineExceeded), want: domain.VPSCheck{Result: domain.VPSUnreachable}},
		{name: "wrong password", set: failing("inspect", agentops.ErrLoginFailed), want: domain.VPSCheck{Result: domain.VPSLoginFailed}},
		{name: "no root", set: failing("inspect", agentops.ErrNeedsRoot), want: domain.VPSCheck{Result: domain.VPSNeedsRoot}},
		{name: "another host key", set: failing("inspect", agentops.ErrHostKeyChanged), want: domain.VPSCheck{Result: domain.VPSHostKeyChanged}},
		{name: "the key it shows instead", set: failing("inspect", &agentops.HostKeyChangedError{Pinned: hostFP, Got: "SHA256:other"}), want: domain.VPSCheck{Result: domain.VPSHostKeyChanged, HostKey: "SHA256:other"}},
		{name: "no build for it", set: func(b *bench, _ *domain.VPSAccess) { b.says.Arch = "amd64" }, want: domain.VPSCheck{Result: domain.VPSUnsupported}},
		{name: "no systemd", set: missing("systemd", "gzip"), want: domain.VPSCheck{Result: domain.VPSUnsupported}},
		{name: "no gzip", set: missing("gzip"), want: domain.VPSCheck{Result: domain.VPSMissingTool}},
		{name: "another panel's", set: func(b *bench, _ *domain.VPSAccess) { b.says.Agent = agentops.AgentOther }, want: domain.VPSCheck{Result: domain.VPSHasAgent}},
		{name: "a server added here by hand", set: func(b *bench, _ *domain.VPSAccess) { b.says.Agent = agentops.AgentOurs }, want: domain.VPSCheck{Result: domain.VPSHasAgent}},
		{name: "its own Xray", set: func(b *bench, _ *domain.VPSAccess) { b.says.Xray = &agentops.ServerHasXrayError{} }, want: domain.VPSCheck{Result: domain.VPSHasXray}},
		{name: "full", set: func(b *bench, _ *domain.VPSAccess) { b.says.Free[0].Bytes = 90 << 20 }, want: domain.VPSCheck{Result: domain.VPSNoSpace}},
		{name: "full where the settings go", set: func(b *bench, _ *domain.VPSAccess) {
			b.says.Free = append(b.says.Free, agentops.FreeSpace{Path: "/etc", Bytes: 1 << 20})
		}, want: domain.VPSCheck{Result: domain.VPSNoSpace}},
	} {
		b := newBench(t)
		a := b.access()
		if c.set != nil {
			c.set(b, &a)
		}
		got, err := b.LookAtVPS(context.Background(), a, c.port)
		if err != nil {
			t.Errorf("%s: %v", c.name, err)
			continue
		}
		if got.Result != c.want.Result || got.Port != c.want.Port || got.PortTakenBy != c.want.PortTakenBy || got.LoginID != "" {
			t.Errorf("%s: %+v", c.name, got)
		}
		if want := map[string]string{"": hostFP, "-": ""}[c.want.HostKey] + strings.TrimPrefix(c.want.HostKey, "-"); got.HostKey != want {
			t.Errorf("%s: host key %q, want %q", c.name, got.HostKey, want)
		}
		if got.Result == domain.VPSReady && (got.System != "Debian 13" || got.Arch != "arm64" || got.Firewall != "ufw") {
			t.Errorf("%s: %+v", c.name, got)
		}
		if c.none && (len(b.calls) > 0 || b.dials > 0) {
			t.Errorf("%s: %q", c.name, b.calls)
		}
	}
}

func failing(call string, err error) func(*bench, *domain.VPSAccess) {
	return func(b *bench, _ *domain.VPSAccess) { b.fail[call] = err }
}

func missing(tools ...string) func(*bench, *domain.VPSAccess) {
	return func(b *bench, _ *domain.VPSAccess) { b.says.Missing = tools }
}

func TestLook_ACancelIsNoResult(t *testing.T) {
	b := newBench(t)
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	b.fail["inspect"] = context.Canceled
	if got, err := b.LookAtVPS(ctx, b.access(), 0); !errors.Is(err, context.Canceled) || got.Result != "" {
		t.Errorf("%+v, %v", got, err)
	}
}

func TestLook_AFirewallNobodyCanRead(t *testing.T) {
	b := newBench(t)
	b.fail["inspect"] = agentops.ErrFirewall
	_, err := b.LookAtVPS(context.Background(), b.access(), 0)
	if p := domain.ProblemOf(err); p == nil || p.Code != domain.CodeVPSUnfit || p.Params["why"] != "its firewall can't be opened" {
		t.Errorf("%v", err)
	}
}

func TestInstall_PeopleAndThePanelNeverShareAPort(t *testing.T) {
	b := newBench(t)
	got, err := b.InstallOnVPS(context.Background(), domain.VPSInstall{Access: b.access(), NodeID: 12, Port: 9090}, nil)
	if err != nil || got.AgentPort != 9190 {
		t.Errorf("%+v, %v", got, err)
	}
}

func TestInstall_BringsBothBuildsAndSaysWhatItDid(t *testing.T) {
	b := newBench(t)
	b.says.Listeners = []agentops.Listener{{Proto: "tcp", Port: 9090, Process: "prometheus"}}
	second, third := netip.MustParseAddr("203.0.113.8"), netip.MustParseAddr("2001:db8::7")
	b.says.Addrs = []netip.Addr{second, inIran, third}
	a := b.access()
	a.SSHPort, a.User = 2222, "ops"
	got, err := b.InstallOnVPS(context.Background(), domain.VPSInstall{Access: a, NodeID: 12, Port: 443}, nil)
	if err != nil {
		t.Fatal(err)
	}
	if want := []string{"inspect", "xray 26.11.9 arm64", "install", "push"}; !slices.Equal(b.calls, want) {
		t.Errorf("did %q, want %q", b.calls, want)
	}
	if got.Address != inIran || got.SSHPort != 2222 || got.User != "ops" || got.HostKey != hostFP || got.NodeID != 12 || got.AgentPort != 9190 || string(got.Took) != `{"agent":true}` {
		t.Errorf("%+v", got)
	}
	if !slices.Equal(got.OwnAddrs, []netip.Addr{inIran, second, third}) {
		t.Errorf("its addresses are %v", got.OwnAddrs)
	}
	if b.seen.EntryPort != 443 || b.seen.AgentPort != 9190 || b.seen.ID != 12 {
		t.Errorf("installed as %+v", b.seen)
	}
	if cmd := b.CleanCommand(got); cmd != "sudo sh /etc/nasnet-agent/remove.sh" {
		t.Errorf("clean with %q", cmd)
	}
	got.User = "root"
	if cmd := b.CleanCommand(got); cmd != "sh /etc/nasnet-agent/remove.sh" {
		t.Errorf("clean with %q", cmd)
	}
}

func TestInstall_RefusesBeforeAnythingChanges(t *testing.T) {
	for _, c := range []struct {
		name   string
		set    func(b *bench, a *domain.VPSAccess)
		code   domain.Code
		params domain.Params
	}{
		{"abroad", func(_ *bench, a *domain.VPSAccess) { a.Address = abroad }, domain.CodeVPSUnfit, domain.Params{"why": "its address is not in Iran"}},
		{"no login", func(_ *bench, a *domain.VPSAccess) { a.Login = domain.Login{} }, domain.CodeVPSLogin, nil},
		{"wrong password", failing("inspect", agentops.ErrLoginFailed), domain.CodeVPSLogin, nil},
		{"another host key", failing("inspect", agentops.ErrHostKeyChanged), domain.CodeVPSHostKey, nil},
		{"no root", failing("inspect", agentops.ErrNeedsRoot), domain.CodeVPSUnfit, domain.Params{"why": "this login has no root rights"}},
		{"silent", failing("inspect", errDown), domain.CodeVPSUnreachable, nil},
		{"cut off", failing("inspect", errLost), domain.CodeVPSUnreachable, nil},
		{"full", func(b *bench, _ *domain.VPSAccess) { b.says.Free[0].Bytes = 1 << 20 }, domain.CodeVPSUnfit, domain.Params{"why": "no room left"}},
		{"another panel's", func(b *bench, _ *domain.VPSAccess) { b.says.Agent = agentops.AgentOther }, domain.CodeVPSInUse, nil},
		{"another node here", failing("install", &agentops.ServerIsNodeError{NodeID: 3, Name: "Other"}), domain.CodeVPSInUse, nil},
		{"no firewall we can read", failing("inspect", agentops.ErrFirewall), domain.CodeVPSUnfit, domain.Params{"why": "its firewall can't be opened"}},
		{"443 is taken", func(b *bench, _ *domain.VPSAccess) {
			b.says.Listeners = []agentops.Listener{{Proto: "tcp", Port: 443, Process: "nginx"}}
		}, domain.CodePortTaken, domain.Params{"port": 443, "holder": "nginx", "free": 8443}},
		{"443 went just now", failing("install", &agentops.PortInUseError{Port: 443, Role: "entry", Process: "nginx"}), domain.CodePortTaken, domain.Params{"port": 443, "holder": "nginx", "free": 8443}},
		{"443 went just now and was the last one", func(b *bench, _ *domain.VPSAccess) {
			for _, p := range peoplePorts()[1:] {
				b.says.Listeners = append(b.says.Listeners, agentops.Listener{Proto: "tcp", Port: p, Process: "nginx"})
			}
			b.fail["install"] = &agentops.PortInUseError{Port: 443, Role: "entry", Process: "nginx"}
		}, domain.CodeInstallFailed, domain.Params{"what": "the first look"}},
		{"the panel's port went just now", failing("install", &agentops.PortInUseError{Port: 9090, Role: "agent", Process: "nginx"}), domain.CodeInstallFailed, domain.Params{"what": "the first look"}},
		{"no port at all", func(b *bench, _ *domain.VPSAccess) {
			for _, p := range peoplePorts() {
				b.says.Listeners = append(b.says.Listeners, agentops.Listener{Proto: "tcp", Port: p, Process: "nginx"})
			}
		}, domain.CodeVPSUnfit, domain.Params{"why": "its system is not supported"}},
		{"no Xray build", failing("xray 26.11.9 arm64", errors.New("github doesn't answer")), domain.CodeInstallFailed, domain.Params{"what": "the files it needs"}},
	} {
		b := newBench(t)
		b.stop = agentops.StepCheckServer
		a := b.access()
		c.set(b, &a)
		_, err := b.InstallOnVPS(context.Background(), domain.VPSInstall{Access: a, NodeID: 12, Port: 443}, nil)
		p := domain.ProblemOf(err)
		if p == nil || p.Code != c.code || fmt.Sprint(p.Params) != fmt.Sprint(c.params) {
			t.Errorf("%s: %v, %+v", c.name, err, p)
		}
		if slices.Contains(b.calls, "undo") || slices.Contains(b.calls, "push") {
			t.Errorf("%s: did %q", c.name, b.calls)
		}
		if !errors.Is(err, domain.ErrUntouched) {
			t.Errorf("%s: says something may be there: %v", c.name, err)
		}
	}
}

func TestInstall_EveryFailureIsTakenBack(t *testing.T) {
	boom := errors.New("boom")
	for _, c := range []struct {
		at, call string
		err      error
		undo     error
		code     domain.Code
		what     string
	}{
		{agentops.StepPrepareServer, "install", boom, nil, domain.CodeInstallFailed, "the first files"},
		{agentops.StepUploadAgent, "install", errLost, nil, domain.CodeInstallFailed, "the upload"},
		{agentops.StepUploadAgent, "install", errLost, errDown, domain.CodeVPSUnreachable, ""},
		{agentops.StepStartAgent, "install", agentops.ErrAgentNotStarted, nil, domain.CodeInstallFailed, "the start"},
		{agentops.StepCheckAgent, "install", &agentops.UnreachableError{What: "agent", Port: 9090}, nil, domain.CodeInstallFailed, "the call to port 9090"},
		{"", "push", errors.New("the build was refused"), nil, domain.CodeInstallFailed, "the upload"},
		{"", "push", errDown, errDown, domain.CodeVPSUnreachable, ""},
		{"", "push", boom, boom, domain.CodeInternal, ""},
	} {
		b := newBench(t)
		b.stop, b.fail[c.call], b.fail["undo"] = c.at, c.err, c.undo
		_, err := b.InstallOnVPS(context.Background(), domain.VPSInstall{Access: b.access(), NodeID: 12, Port: 443}, nil)
		p := domain.ProblemOf(err)
		if p == nil || p.Code != c.code || c.what != "" && p.Params["what"] != c.what || !errors.Is(err, c.err) {
			t.Errorf("%s %s: %v, %+v", c.at, c.call, err, p)
		}
		if n := len(b.calls); b.calls[n-1] != "undo" {
			t.Errorf("%s %s: did %q", c.at, c.call, b.calls)
		}
		if errors.Is(err, domain.ErrUntouched) {
			t.Errorf("%s %s: says nothing was changed", c.at, c.call)
		}
	}
}

func TestInstall_ACancelledJobIsTakenBackToo(t *testing.T) {
	b := newBench(t)
	ctx, cancel := context.WithCancel(context.Background())
	b.stop, b.fail["install"] = agentops.StepUploadAgent, context.Canceled
	b.undo = func(ctx context.Context) {
		if d, ok := ctx.Deadline(); ctx.Err() != nil || !ok || time.Until(d) > undoLimit {
			t.Errorf("the clean-up has no time of its own: %v", ctx.Err())
		}
	}
	tell := func(_ string, _ int) { cancel() }
	_, err := b.InstallOnVPS(ctx, domain.VPSInstall{Access: b.access(), NodeID: 12, Port: 443}, tell)
	if !errors.Is(err, context.Canceled) || !slices.Contains(b.calls, "undo") {
		t.Errorf("%v, did %q", err, b.calls)
	}
}

func TestSteps_OnePercentageForBothUploads(t *testing.T) {
	var told []string
	s := &steps{total: 32 << 20, tell: func(d string, p int) { told = append(told, fmt.Sprintf("%s %d", d, p)) }}
	run := func(name string) { s.hear(agentops.Step{Name: name, State: agentops.StateRunning}) }
	run(agentops.StepUploadAgent)
	s.bytes(7<<20, 14<<20)
	run(agentops.StepUploadAgent)
	s.bytes(14<<20, 14<<20)
	run(agentops.StepUploadXray)
	s.bytes(5<<20, 18<<20)
	s.bytes(18<<20, 18<<20)
	want := []string{" -1", "7 of 32 MB 21", "14 of 32 MB 43", " -1", "19 of 32 MB 59", "32 of 32 MB 100"}
	if !slices.Equal(told, want) {
		t.Errorf("told %q, want %q", told, want)
	}
}

func TestRemove(t *testing.T) {
	was := domain.VPSInstalled{Address: inIran, NodeID: 12, AgentPort: 9190, Took: []byte(`{"agent":true}`)}
	b := newBench(t)
	if err := b.RemoveFromVPS(context.Background(), was); err != nil {
		t.Fatal(err)
	}
	if want := []string{`remove {"agent":true}`, "close"}; !slices.Equal(b.calls, want) || b.seen.AgentPort != 9190 || b.seen.Host != inIran.String() {
		t.Errorf("did %q to %+v", b.calls, b.seen)
	}
	for _, c := range []struct {
		link, err error
		want      domain.Code
	}{
		{errors.New("context deadline exceeded"), nil, domain.CodeVPSUnreachable},
		{nil, errDown, domain.CodeVPSUnreachable},
		{nil, agentops.ErrOtherHub, domain.CodeVPSInUse},
		{nil, errors.New("disk on fire"), domain.CodeInternal},
	} {
		b := newBench(t)
		b.link, b.fail[`remove {"agent":true}`] = c.link, c.err
		if p := domain.ProblemOf(b.RemoveFromVPS(context.Background(), was)); p == nil || p.Code != c.want {
			t.Errorf("%v %v: %+v", c.link, c.err, p)
		}
	}
}

func TestAuthority_OnlySignsForTheNodesOwnAddress(t *testing.T) {
	b := newBench(t)
	ca, err := newAuthority(context.Background(), b)
	if err != nil {
		t.Fatal(err)
	}
	is, err := ca.IssueNodeCert(12, "", inIran.String(), time.Now())
	if err != nil || is.Serial == "" || len(is.KeyPEM) == 0 || !is.NotAfter.After(time.Now().AddDate(0, 11, 0)) {
		t.Errorf("%+v, %v", is, err)
	}
	if _, err := ca.IssueNodeCert(12, "", "203.0.113.8", time.Now()); err == nil {
		t.Error("a certificate for another address was taken")
	}
}

func TestSystemName(t *testing.T) {
	for pretty, want := range map[string]string{
		"Debian GNU/Linux 13 (trixie)": "Debian 13", "Ubuntu 24.04.1 LTS": "Ubuntu 24.04",
		"AlmaLinux 9.4 (Seafoam Ocelot)": "AlmaLinux 9.4", "Arch Linux": "Arch Linux", "": "",
	} {
		if got := systemName(pretty); got != want {
			t.Errorf("%q: %q, want %q", pretty, got, want)
		}
	}
}

// Through the real SSH client, to a server that turns every login down.
func TestThePasswordShowsNowhere(t *testing.T) {
	b := newBench(t)
	b.open = func(e *agentops.Env) server { return e }
	_, key, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	signer, err := ssh.NewSignerFromKey(key)
	if err != nil {
		t.Fatal(err)
	}
	cfg := &ssh.ServerConfig{PasswordCallback: func(_ ssh.ConnMetadata, p []byte) (*ssh.Permissions, error) {
		return nil, fmt.Errorf("%s is wrong", p)
	}}
	cfg.AddHostKey(signer)
	a := b.access()
	a.HostKey = ""
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	go func() {
		for {
			c, err := ln.Accept()
			if err != nil {
				return
			}
			go ssh.NewServerConn(c, cfg)
		}
	}()
	a.Dial = func(ctx context.Context, _, _ string) (net.Conn, error) {
		var d net.Dialer
		return d.DialContext(ctx, "tcp", ln.Addr().String())
	}
	check, err := b.LookAtVPS(context.Background(), a, 0)
	if err != nil || check.Result != domain.VPSLoginFailed || check.HostKey != ssh.FingerprintSHA256(signer.PublicKey()) {
		t.Errorf("%+v, %v", check, err)
	}
	in := domain.VPSInstall{Access: a, NodeID: 12, Port: 443}
	_, err = b.InstallOnVPS(context.Background(), in, nil)
	if domain.ProblemOf(err).Code != domain.CodeVPSLogin {
		t.Errorf("%v", err)
	}
	v, verr := b.visit(context.Background(), a)
	if verr != nil {
		t.Fatal(verr)
	}
	for e := err; e != nil; e = errors.Unwrap(e) {
		if strings.Contains(fmt.Sprintf("%v %+v %#v", e, e, e), pass) {
			t.Errorf("the password is in %T", e)
		}
	}
	for what, s := range map[string]string{"the log": b.log.String(), "the check": fmt.Sprintf("%+v", check), "the order": fmt.Sprintf("%+v %#v", in, in), "the visit": fmt.Sprintf("%+v", v.secret)} {
		if strings.Contains(s, pass) {
			t.Errorf("the password is in %s", what)
		}
	}
}
