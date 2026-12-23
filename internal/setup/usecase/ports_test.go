package usecase

import (
	"context"
	"errors"
	"slices"
	"strings"
	"testing"
	"time"

	nodeDomain "github.com/nasnet-community/nasnet-panel-linux/internal/node/domain"
	nodeUC "github.com/nasnet-community/nasnet-panel-linux/internal/node/usecase"
	"github.com/nasnet-community/nasnet-panel-linux/internal/setup/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/setup/system"
	sniDomain "github.com/nasnet-community/nasnet-panel-linux/internal/sni/domain"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/acme"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/xray/realitydest"
)

// made is a server the setup has finished on.
func made(t *testing.T, req domain.ServerSetupRequest) (*ServerSetup, *fakePanel) {
	t.Helper()
	s, f, _ := newServer(t, domain.RoleServer)
	f.open = []string{"22/tcp"}
	if r := apply(t, s, req); r.Phase != domain.PhaseDone {
		t.Fatalf("%+v %+v", r, r.Error)
	}
	return s, f
}

func changed(t *testing.T, s *ServerSetup) {
	t.Helper()
	if err := s.InboundsChanged(context.Background()); err != nil {
		t.Fatal(err)
	}
}

func wantOpen(t *testing.T, f *fakePanel, when string, want ...string) {
	t.Helper()
	if want = append([]string{"22/tcp"}, want...); !slices.Equal(f.open, want) {
		t.Errorf("%s: open %v, want %v", when, f.open, want)
	}
}

func TestADeletedConnectionClosesItsPort(t *testing.T) {
	for _, tool := range []system.Tool{system.ToolUFW, system.ToolFirewalld, system.ToolNftables} {
		s, f, _ := newServer(t, domain.RoleServer)
		f.tool, f.open = tool, []string{"22/tcp"}
		apply(t, s, request(domain.TypeShadowsocks, 0))
		changed(t, s)
		wantOpen(t, f, string(tool)+", in use", "8388/tcp", "8388/udp")
		f.inbounds[7].IsDisabled = true
		changed(t, s)
		wantOpen(t, f, string(tool)+", turned off", "8388/tcp", "8388/udp")
		delete(f.inbounds, 7)
		changed(t, s)
		wantOpen(t, f, string(tool)+", deleted")
		did := len(f.log)
		if changed(t, s); len(f.log) != did {
			t.Errorf("%s: closed again: %v", tool, f.log[did:])
		}
	}
}

func TestAMovedConnectionClosesItsOldPort(t *testing.T) {
	s, f := made(t, request(domain.TypeVLESSReality, 0))
	// Another connection on the same number, but over UDP.
	f.inbounds[8] = &nodeDomain.Inbound{ID: 8, NodeID: 1, Protocol: "hysteria2", Port: 443}
	f.inbounds[7].Port = 8443
	changed(t, s)
	wantOpen(t, f, "moved")
}

func TestPortsTheSetupLeavesAlone(t *testing.T) {
	gone := func(t *testing.T, s *ServerSetup, f *fakePanel) {
		t.Helper()
		delete(f.inbounds, 7)
		changed(t, s)
	}

	s, f, _ := newServer(t, domain.RoleServer)
	f.open = []string{"22/tcp", "443/tcp"}
	apply(t, s, request(domain.TypeVLESSReality, 0))
	gone(t, s, f)
	wantOpen(t, f, "a rule that was there before", "443/tcp")

	for _, program := range []string{"sshd", "nginx", ""} {
		s, f = made(t, request(domain.TypeVLESSReality, 0))
		f.held["443/tcp"] = program
		gone(t, s, f)
		wantOpen(t, f, "taken over by "+program, "443/tcp")
		delete(f.held, "443/tcp")
		changed(t, s)
		wantOpen(t, f, program+" is gone too")
	}

	// Right after a start the panel doesn't listen on its own port yet.
	s, f = made(t, request(domain.TypeVLESSReality, 0))
	s.KeepOpen(443, 9762)
	gone(t, s, f)
	wantOpen(t, f, "the panel's own port", "443/tcp")
}

func TestPort80StaysWhileACertificateRenewsItself(t *testing.T) {
	for _, end := range []string{"deleted", "renewal turned off"} {
		s, f := made(t, withDomain(request(domain.TypeHysteria2, 0), "vpn.example.com"))
		wantOpen(t, f, "done", "443/udp", "80/tcp")
		delete(f.inbounds, 7)
		changed(t, s)
		wantOpen(t, f, "the connection is gone", "80/tcp")
		if end == "deleted" {
			delete(f.certs, "vpn.example.com")
		} else {
			f.certs["vpn.example.com"].AutoRenew = false
		}
		changed(t, s)
		wantOpen(t, f, "the certificate: "+end)
	}
}

func TestAFirewallThatDoesntAnswerIsAskedAgain(t *testing.T) {
	s, f := made(t, request(domain.TypeVLESSReality, 0))
	f.failClose = errors.New("busy")
	delete(f.inbounds, 7)
	if err := s.InboundsChanged(context.Background()); err == nil {
		t.Fatal("no word about the port that stays open")
	}
	wantOpen(t, f, "busy", "443/tcp")
	f.failClose = nil

	// No connection changes any more: the panel looks again on its own.
	ctx, cancel := context.WithCancel(context.Background())
	over := make(chan struct{})
	s.portsEvery = time.Millisecond
	go func() { defer close(over); s.watchPorts(ctx) }()
	for range 500 {
		if l, err := s.readLedger(ctx); err == nil && len(l.Ports) == 0 {
			break
		}
		time.Sleep(5 * time.Millisecond)
	}
	cancel()
	<-over
	wantOpen(t, f, "later")
}

// The port is open before its connection exists, and any other change of a
// connection in between must not close it.
func TestARunKeepsItsPorts(t *testing.T) {
	s, f, _ := newServer(t, domain.RoleServer)
	f.onAdd = func() { changed(t, s) }
	if r := apply(t, s, everything()); r.Phase != domain.PhaseDone || !slices.Equal(f.open, []string{"51820/udp", "80/tcp"}) {
		t.Fatalf("%+v, open %v", r, f.open)
	}
}

// Links would go on with the address set by hand if the one picked last,
// this server's own, wasn't saved.
func TestThePickedAddressBeatsOneSetByHand(t *testing.T) {
	for hand, want := range map[string]string{"192.168.1.10": "203.0.113.24", "127.0.0.1": "", "203.0.113.24": ""} {
		s, f, _ := newServer(t, domain.RoleServer)
		f.nodeIP = hand
		apply(t, s, request(domain.TypeWireGuard, 0))
		if v, _ := s.d.Settings.GetByKey(context.Background(), "public_address"); v != want {
			t.Errorf("%s set by hand: saved %q, want %q", hand, v, want)
		}
	}
}

// Xray restarts even for a port it can't have, so the panel asks first.
func TestAConnectionAsksBeforeItTakesAPort(t *testing.T) {
	s, f := made(t, request(domain.TypeShadowsocks, 0))
	f.held["22/tcp"], f.held["8443/tcp"] = "sshd", "xray"
	renews := &sniDomain.SNI{ID: 3, IsAutoIssued: true, AutoRenew: true, ChallengeType: acme.ChallengeHTTP01}
	for _, c := range []struct {
		name, protocol, listen string
		port                   int
		cert                   *sniDomain.SNI
		want                   string
	}{
		{"free", "trojan", "", 2083, nil, ""},
		{"another program's", "trojan", "", 22, nil, "Port 22 is already used by another program on this server: sshd."},
		{"the same number over UDP", "hysteria2", "", 22, nil, ""},
		{"on one address only", "trojan", "10.0.0.5", 22, nil, ""},
		{"Xray's own", "trojan", "0.0.0.0", 8443, nil, ""},
		{"80 with nothing to renew", "trojan", "", 80, nil, ""},
		{"80 for the certificate", "trojan", "", 80, renews, "Port 80 has to stay free: this server's certificate renews itself over it."},
	} {
		clear(f.certs)
		if c.cert != nil {
			f.certs["vpn.example.com"] = c.cert
		}
		got := ""
		if err := s.PortFree(context.Background(), &nodeDomain.Inbound{Protocol: c.protocol, Network: "tcp", Listen: c.listen, Port: c.port}); err != nil {
			got = err.Error()
		}
		if got != c.want {
			t.Errorf("%s: %q, want %q", c.name, got, c.want)
		}
	}
}

func TestAnUnreadableFirewallIsSaidAtTheEnd(t *testing.T) {
	s, f, _ := newServer(t, domain.RoleServer)
	f.failOpen = system.ErrUnreadable
	r := apply(t, s, request(domain.TypeShadowsocks, 0))
	want := "ufw on this server couldn't be read, so the panel can't open the port. Open it by hand: sudo ufw allow 8388/tcp && sudo ufw allow 8388/udp"
	if r.Phase != domain.PhaseDone || r.Result.Warning != want {
		t.Errorf("%+v, want the warning %q", r, want)
	}
}

func TestACoverSiteGoneSinceThePlanIsNamed(t *testing.T) {
	s, f, _ := newServer(t, domain.RoleServer)
	f.failInbound = &nodeUC.RealityDestError{Report: &realitydest.Report{}}
	r := apply(t, s, request(domain.TypeVLESSReality, 0))
	if r.Phase != domain.PhaseFailed || !strings.Contains(r.Error.Message, "the site this connection borrows its look from, stopped answering") {
		t.Errorf("%+v %+v", r, r.Error)
	}
}
