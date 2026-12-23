package usecase

import (
	"context"
	"errors"
	"reflect"
	"runtime"
	"slices"
	"strings"
	"testing"

	coreDomain "github.com/nasnet-community/nasnet-panel-linux/internal/core/domain"
	nodeDomain "github.com/nasnet-community/nasnet-panel-linux/internal/node/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/setup/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/setup/system"
)

var (
	theConnection = domain.OpenPortRequest{InboundID: 12}
	theProxy      = domain.OpenPortRequest{TunnelID: 3}
)

// added is a server with a connection and a Telegram proxy from after the setup.
func added(t *testing.T) (*ServerSetup, *fakePanel, *auditLog) {
	t.Helper()
	s, f, log := newServer(t, domain.RoleServer)
	f.open = []string{"22/tcp"}
	f.inbounds[12] = &nodeDomain.Inbound{ID: 12, NodeID: 1, Protocol: "shadowsocks", Port: 8388}
	f.tunnels[3] = &coreDomain.CoreInbound{ID: 3, NodeID: 1, Protocol: coreDomain.CoreProtoMTProto, Port: 8443}
	return s, f, log
}

func openPort(t *testing.T, s *ServerSetup, req domain.OpenPortRequest) domain.OpenPortResult {
	t.Helper()
	out, err := s.OpenPort(context.Background(), req, admin)
	if err != nil {
		t.Fatal(err)
	}
	return *out
}

func ledgerPorts(t *testing.T, s *ServerSetup) []string {
	t.Helper()
	l, err := s.readLedger(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	var out []string
	for _, r := range l.Ports {
		out = append(out, r.Port.String())
	}
	return out
}

func TestOpenPort(t *testing.T) {
	for _, tool := range []system.Tool{system.ToolUFW, system.ToolFirewalld, system.ToolNftables} {
		s, f, log := added(t)
		f.tool = tool
		want := domain.OpenPortResult{State: domain.PortOpened, Port: 8388, Protos: []string{"tcp", "udp"}}
		if got := openPort(t, s, theConnection); !reflect.DeepEqual(got, want) {
			t.Fatalf("%s: %+v, want %+v", tool, got, want)
		}
		wantOpen(t, f, string(tool), "8388/tcp", "8388/udp")
		want = domain.OpenPortResult{State: domain.PortOpened, Port: 8443, Protos: []string{"tcp"}}
		if got := openPort(t, s, theProxy); !reflect.DeepEqual(got, want) {
			t.Fatalf("%s: %+v, want %+v", tool, got, want)
		}
		wantOpen(t, f, string(tool), "8388/tcp", "8388/udp", "8443/tcp")
		if want.State = domain.PortAlreadyOpen; !reflect.DeepEqual(openPort(t, s, theProxy), want) {
			t.Errorf("%s: not told that it is open already", tool)
		}
		if got := ledgerPorts(t, s); !slices.Equal(got, []string{"8388/tcp", "8388/udp", "8443/tcp"}) {
			t.Errorf("%s: on record %v", tool, got)
		}
		if got := log.actions(); !slices.Equal(got, []string{"setup.open_port", "setup.open_port"}) {
			t.Fatalf("%s: activity log %v", tool, got)
		}
		if e := log.entries[0]; e.NewValues != "8388/tcp, 8388/udp" || e.ActorName != admin.Name || e.EntityType != "setup" {
			t.Errorf("%s: %+v", tool, e)
		}
	}
}

func TestOpenPortWithARange(t *testing.T) {
	s, f, _ := added(t)
	f.inbounds[12] = &nodeDomain.Inbound{ID: 12, NodeID: 1, Protocol: "hysteria2", Port: 443, PortRange: "80, 20000-30000"}
	want := domain.OpenPortResult{State: domain.PortOpened, Port: 443, Protos: []string{"udp"}}
	if got := openPort(t, s, theConnection); !reflect.DeepEqual(got, want) {
		t.Fatalf("%+v, want %+v", got, want)
	}
	all := []string{"443/udp", "80/udp", "20000-30000/udp"}
	changed(t, s)
	wantOpen(t, f, "in use", all...)
	// Somebody's own UDP in the range is no reason to keep it.
	f.held["20000-30000/udp"] = "chronyd"
	f.inbounds[12].PortRange = "20000-25000"
	changed(t, s)
	wantOpen(t, f, "a smaller range", "443/udp")

	s, f, _ = added(t)
	f.inbounds[12].PortRange = "9000-9100"
	openPort(t, s, theConnection)
	s.KeepOpen(9050)
	delete(f.inbounds, 12)
	changed(t, s)
	wantOpen(t, f, "the panel's own port is in it", "9000-9100/tcp", "9000-9100/udp")

	// A port inside the range isn't asked for twice.
	f.inbounds[12] = &nodeDomain.Inbound{ID: 12, NodeID: 1, Protocol: "vless", Port: 9001, PortRange: "9000-9100"}
	if got := openPort(t, s, theConnection); got.State != domain.PortAlreadyOpen {
		t.Errorf("%+v", got)
	}
}

func TestOpenPortThatDoesNothing(t *testing.T) {
	cases := []struct {
		name   string
		change func(*fakePanel)
		want   domain.PortState
		detail string
	}{
		{"open already", func(f *fakePanel) { f.open = append(f.open, "8388/tcp", "8388/udp") }, domain.PortAlreadyOpen, ""},
		{"no firewall", func(f *fakePanel) { f.tool = system.ToolNone }, domain.PortNoFirewall, ""},
		{"the owner says no", func(f *fakePanel) { f.denied = []string{"8388/udp"} }, domain.PortDenied, "ufw on this server has a rule that refuses port 8388."},
		{"no answer", func(f *fakePanel) { f.failOpen = errors.New("/etc/ufw/user.rules: broken") }, domain.PortFailed, "The rules of ufw couldn't be read."},
		{"can't be read", func(f *fakePanel) { f.failOpen = system.ErrUnreadable }, domain.PortFailed, "ufw on this server couldn't be read, so the panel can't open the port. Open it by hand: sudo ufw allow 8388/tcp && sudo ufw allow 8388/udp"},
		{"open in part", func(f *fakePanel) { f.failOpen = system.ErrPartlyOpen }, domain.PortFailed, "ufw already has a rule for a part of port 8388. Open the rest there."},
		{"refused", func(f *fakePanel) { f.failAdd = "8388/udp" }, domain.PortFailed, "ufw didn't accept the rule for port 8388."},
	}
	for _, c := range cases {
		s, f, log := added(t)
		c.change(f)
		before := slices.Clone(f.open)
		got := openPort(t, s, theConnection)
		if got.State != c.want || got.Detail != c.detail || got.Port != 8388 || !slices.Equal(got.Protos, []string{"tcp", "udp"}) {
			t.Errorf("%s: %+v", c.name, got)
		}
		if !slices.Equal(f.open, before) || ledgerPorts(t, s) != nil || len(log.entries) != 0 {
			t.Errorf("%s: open %v, on record %v, activity log %v", c.name, f.open, ledgerPorts(t, s), log.actions())
		}
	}

	// A router's own firewall opens it.
	s, f, _ := newServer(t, domain.RoleRouter)
	f.tunnels[3] = &coreDomain.CoreInbound{ID: 3, NodeID: 1, Port: 8443}
	if got := openPort(t, s, theProxy); got.State != domain.PortAlreadyOpen || len(f.open) != 0 {
		t.Errorf("router: %+v, open %v", got, f.open)
	}
}

// What can't be closed again stays on record, so it is closed later.
func TestARefusedPortThatCantBeClosed(t *testing.T) {
	s, f, _ := added(t)
	f.failAdd, f.failClose = "8388/udp", errors.New("busy")
	if got := openPort(t, s, theConnection); got.State != domain.PortFailed {
		t.Fatalf("%+v", got)
	}
	f.failAdd, f.failClose = "", nil
	delete(f.inbounds, 12)
	changed(t, s)
	wantOpen(t, f, "deleted")
}

func TestOpenPortErrors(t *testing.T) {
	s, f, _ := added(t)
	f.inbounds[13] = &nodeDomain.Inbound{ID: 13, NodeID: 2, Protocol: "vless", Port: 443}
	f.tunnels[4] = &coreDomain.CoreInbound{ID: 4, NodeID: 2, Port: 443}
	for want, reqs := range map[error][]domain.OpenPortRequest{
		domain.ErrNoSuchPort:  {{InboundID: 99}, {TunnelID: 99}},
		domain.ErrOtherServer: {{InboundID: 13}, {TunnelID: 4}},
	} {
		for _, req := range reqs {
			if _, err := s.OpenPort(context.Background(), req, admin); !errors.Is(err, want) {
				t.Errorf("%+v: %v, want %v", req, err, want)
			}
		}
	}
	f.onAdd = func() {
		if _, err := s.OpenPort(context.Background(), theProxy, admin); !errors.Is(err, domain.ErrRunning) {
			t.Errorf("while the setup runs: %v", err)
		}
	}
	if r := apply(t, s, request(domain.TypeWireGuard, 0)); r.Phase != domain.PhaseDone {
		t.Fatalf("%+v", r.Error)
	}
	wantOpen(t, f, "after the setup", "51820/udp")
}

func TestAnAddedPortClosesWithWhatNeededIt(t *testing.T) {
	s, f, _ := added(t)
	openPort(t, s, theConnection)
	openPort(t, s, theProxy)
	f.inbounds[12].IsDisabled, f.tunnels[3].IsDisabled = true, true
	changed(t, s)
	wantOpen(t, f, "turned off", "8388/tcp", "8388/udp", "8443/tcp")
	f.tunnels[3].Port = 9443
	changed(t, s)
	wantOpen(t, f, "the proxy moved", "8388/tcp", "8388/udp")
	openPort(t, s, theProxy)
	wantOpen(t, f, "and is opened again", "8388/tcp", "8388/udp", "9443/tcp")
	delete(f.inbounds, 12)
	changed(t, s)
	wantOpen(t, f, "the connection is gone", "9443/tcp")
	delete(f.tunnels, 3)
	changed(t, s)
	wantOpen(t, f, "the proxy is gone")

	// The proxy took over the port of a connection the setup made.
	s, f = made(t, request(domain.TypeVLESSReality, 0))
	delete(f.inbounds, 7)
	f.tunnels[3] = &coreDomain.CoreInbound{ID: 3, NodeID: 1, Port: 443, IsDisabled: true}
	changed(t, s)
	wantOpen(t, f, "taken over", "443/tcp")
}

func TestAnAddedPortComesBackAfterAReboot(t *testing.T) {
	s, f, _ := added(t)
	f.tool = system.ToolNftables
	openPort(t, s, theProxy)
	f.open = []string{"22/tcp"}
	s.reopenPorts(context.Background())
	wantOpen(t, f, "after a reboot", "8443/tcp")
}

// Whatever the power cut leaves open is on record.
func TestAPowerCutWhileAPortIsOpened(t *testing.T) {
	for _, after := range []bool{false, true} {
		for cut := 1; ; cut++ {
			s, f, _ := added(t)
			f.cutAt, f.cutAfter = f.ops+cut, after
			finished, over := false, make(chan struct{})
			go func() {
				defer close(over)
				if _, err := s.OpenPort(context.Background(), theConnection, admin); err != nil {
					t.Error(err)
				}
				finished = true
				runtime.Goexit()
			}()
			<-over
			if finished {
				if cut < 4 {
					t.Fatalf("only %d places to cut", cut-1)
				}
				break
			}
			f.cutAt = 0
			delete(f.inbounds, 12)
			changed(t, s)
			wantOpen(t, f, "cut and deleted")
		}
	}
}

func TestTheSetupSaysWhichPortIsRefused(t *testing.T) {
	s, f, _ := newServer(t, domain.RoleServer)
	f.denied = []string{"7443/tcp", "443/tcp"}
	r := apply(t, s, request(domain.TypeVLESSReality, 7443))
	want := &domain.RunError{
		Step: "port", Key: "portDenied", Params: map[string]any{"port": 7443}, FreePort: 8443,
		Message: "This server's firewall has a rule that refuses port 7443. Allow port 7443 in the firewall, or pick another port.",
	}
	if r.Phase != domain.PhaseFailed || !reflect.DeepEqual(r.Error, want) {
		t.Fatalf("%+v", r.Error)
	}

	s, f, _ = newServer(t, domain.RoleServer)
	f.denied = []string{"80/tcp"}
	r = apply(t, s, withDomain(request(domain.TypeHysteria2, 0), "vpn.example.com"))
	want = &domain.RunError{
		Step: "certificate", Key: "portDeniedCertificate", Params: map[string]any{"port": 80, "domain": "vpn.example.com"},
		Message: "Making the certificate for vpn.example.com needs port 80, and this server's firewall has a rule that refuses it. Allow port 80 in the firewall, then try again.",
	}
	if r.Phase != domain.PhaseFailed || !reflect.DeepEqual(r.Error, want) {
		t.Fatalf("%+v", r.Error)
	}
	if len(f.open) != 0 {
		t.Errorf("left open: %v", f.open)
	}
}

func TestAPickedPortIsOneTheFirewallAllows(t *testing.T) {
	s, f, _ := newServer(t, domain.RoleServer)
	port := func() int {
		t.Helper()
		p, err := s.Plan(context.Background(), request(domain.TypeVLESSReality, 0))
		if err != nil {
			t.Fatal(err)
		}
		return p.Connection.Port
	}
	f.denied = []string{"443/tcp"}
	if got := port(); got != 8443 {
		t.Errorf("443 is refused: picked %d", got)
	}
	// All of them: the run says what to do.
	for _, p := range slices.Concat(connections[domain.TypeVLESSReality].ports, []int{20443, 20444, 20445, 20446, 20447}) {
		f.denied = append(f.denied, system.Port{Number: p, Proto: "tcp"}.String())
	}
	if got := port(); got != 443 {
		t.Errorf("all are refused: picked %d", got)
	}
	if strings.Contains(strings.Join(f.log, " "), "open") {
		t.Errorf("planning changed something: %v", f.log)
	}
}
