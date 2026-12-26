package usecase

import (
	"context"
	"encoding/json"
	"errors"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/nasnet-community/nasnet-panel-linux/internal/network/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/network/repository"
	"github.com/nasnet-community/nasnet-panel-linux/internal/network/system"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/dnsforward"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/netmark"
)

const (
	foreignMark  = uint32(0x20000)
	domesticMark = uint32(0x10000)
)

// asked notes every question the checks put to a server.
type asked struct {
	mu   sync.Mutex
	list []string
	dead map[string]string // server -> why
}

func (a *asked) ask(_ context.Context, s dnsforward.Server, mark uint32, name string) dnsforward.Reply {
	a.mu.Lock()
	defer a.mu.Unlock()
	way := s.IfName
	switch mark {
	case foreignMark:
		way = "vpn"
	case domesticMark:
		way = "home"
	}
	a.list = append(a.list, name+" at "+s.ID+" by "+way)
	if why := a.dead[s.ID]; why != "" {
		return dnsforward.Reply{Code: why, Addrs: []string{}}
	}
	return dnsforward.Reply{OK: true, Code: "ok", Addrs: []string{"192.0.2.1"}, Ms: 7}
}

func (a *asked) all() string {
	a.mu.Lock()
	defer a.mu.Unlock()
	slices.Sort(a.list)
	return strings.Join(a.list, ", ")
}

// newDNSBox is a home that is set up, with a VPN.
func newDNSBox(t *testing.T) (*setupBox, *asked) {
	b := newSetupBox(t)
	if err := b.db.AutoMigrate(&domain.DNSSettings{}, &domain.DNSRecord{}); err != nil {
		t.Fatal(err)
	}
	b.deps.DNSRepo = repository.NewDNSRepository(b.db)
	a := &asked{dead: map[string]string{}}
	b.uc = b.start()
	b.withDNS(a)
	b.keep(b.request())
	b.until("the VPN answers for foreign names", func(*domain.SetupRun) bool { return servers(b.conf()) == automatic })
	return b, a
}

func (b *setupBox) withDNS(a *asked) {
	b.uc.dns.ask = a.ask
	b.uc.dns.local = func(ctx context.Context, ip, name string) dnsforward.Reply {
		return a.ask(ctx, dnsforward.Server{ID: ip, IfName: "device"}, 0, name)
	}
}

// listening is a forwarder that is up as soon as it's started.
func (b *setupBox) listening() *system.DNSForward {
	b.t.Helper()
	f := system.NewDNSForward(b.deps.Paths)
	// A short path: macOS allows no more than 104 letters for a socket.
	dir, err := os.MkdirTemp("", "dns")
	if err != nil {
		b.t.Fatal(err)
	}
	f.Socket, f.Bin, f.Wait = filepath.Join(dir, "s"), "/opt/nasnet/bin/nasnet-panel", time.Second
	ln, err := net.Listen("unix", f.Socket)
	if err != nil {
		b.t.Fatal(err)
	}
	b.t.Cleanup(func() { ln.Close(); os.RemoveAll(dir) })
	return f
}

func (b *setupBox) conf() string {
	c, _ := os.ReadFile(b.deps.Paths.DNSMasqConf)
	return string(c)
}

func (b *setupBox) forwardConf() dnsforward.Config {
	var c dnsforward.Config
	body, _ := os.ReadFile(b.uc.dnsForward().ConfPath())
	_ = json.Unmarshal(body, &c)
	return c
}

// servers are the lines that say who dnsmasq asks.
func servers(conf string) string {
	var out []string
	for l := range strings.Lines(conf) {
		if strings.HasPrefix(l, "server=") {
			out = append(out, strings.TrimSpace(l))
		}
	}
	return strings.Join(out, " ")
}

const automatic = "server=/ir/xn--mgba3a4f16a/217.218.127.127@home0 server=/ir/xn--mgba3a4f16a/217.218.155.155@home0 " +
	"server=1.1.1.1@nasnet-wg0 server=8.8.8.8@nasnet-wg0"

func (b *setupBox) setDNS(req DNSChange) {
	b.t.Helper()
	req.Confirmed = true
	err := whenFree(context.Background(), func() error {
		vs, view, err := b.uc.SetDNSServers(context.Background(), req)
		if err == nil && view == nil {
			b.t.Fatalf("refused: %+v", vs)
		}
		return err
	})
	if err != nil {
		b.t.Fatal(err)
	}
}

// Whoever never opens the page gets a second server, with no new service.
func TestDNS_AutomaticHasABackupOnTheSameWay(t *testing.T) {
	b, _ := newDNSBox(t)
	if err := b.uc.Reconcile(t.Context()); err != nil {
		t.Fatal(err)
	}
	if got := servers(b.conf()); got != automatic {
		t.Errorf("servers = %s", got)
	}
	// Or a silent server costs every device a wait.
	if !strings.Contains(b.conf(), "\nall-servers\n") {
		t.Error("the servers aren't asked together")
	}
	if b.running("nasnet-dns") {
		t.Error("the forwarder runs with nothing chosen")
	}
	if _, err := os.Stat(b.deps.Paths.DNSUnit); err == nil {
		t.Error("there is a unit with nothing chosen")
	}
}

func TestDNS_BackupStaysOnTheLineOfItsServer(t *testing.T) {
	pair := [2]string{"1.1.1.1", "8.8.8.8"}
	for _, c := range []struct {
		in, want string
		ordered  bool
	}{
		{"", "", false},
		{"1.1.1.1@wg0", "1.1.1.1@wg0 8.8.8.8@wg0", false},
		{"8.8.8.8@wg0", "8.8.8.8@wg0 1.1.1.1@wg0", false},
		{"10.64.0.1@wg0", "10.64.0.1@wg0 1.1.1.1@wg0", true},
		{"1.1.1.1@wg0 10.64.0.1@wg1", "1.1.1.1@wg0 10.64.0.1@wg1 8.8.8.8@wg0 1.1.1.1@wg1", true},
		// Two of the owner's own are enough, in their order.
		{"10.2.0.53@eth0 10.2.0.54@eth0", "10.2.0.53@eth0 10.2.0.54@eth0", true},
	} {
		var in []autoServer
		for _, s := range strings.Fields(c.in) {
			server, line, _ := strings.Cut(s, "@")
			in = append(in, autoServer{Server: server, IfName: line})
		}
		all, ordered := withBackup(in, pair)
		var got []string
		for _, s := range all {
			got = append(got, s.Server+"@"+s.IfName)
		}
		if strings.Join(got, " ") != c.want || ordered != c.ordered {
			t.Errorf("%s: got %v, ordered %v", c.in, got, ordered)
		}
	}
}

func (b *setupBox) lineDNS(card, server string) {
	b.t.Helper()
	if err := b.db.Model(&domain.NetworkInterface{}).Where("if_name = ?", card).Update("dns_server", server).Error; err != nil {
		b.t.Fatal(err)
	}
	if err := b.uc.Reconcile(b.t.Context()); err != nil {
		b.t.Fatal(err)
	}
}

// dnsmasq would ask the owner's server and the backup in any order.
func TestDNS_TheOwnersServerComesFirst(t *testing.T) {
	b, a := newDNSBox(t)
	b.lineDNS("home0", "10.202.10.10")
	if got := servers(b.conf()); got != "server=/ir/xn--mgba3a4f16a/127.53.0.2 server=1.1.1.1@nasnet-wg0 server=8.8.8.8@nasnet-wg0" {
		t.Errorf("servers = %s", got)
	}
	c := b.forwardConf()
	if !b.running("nasnet-dns") || len(c.Groups) != 1 || c.Groups[0].Mark != domesticMark {
		t.Fatalf("groups = %+v", c.Groups)
	}
	if s := c.Groups[0].Servers; len(s) != 2 || s[0].Addrs[0] != "10.202.10.10" || s[0].IfName != "home0" ||
		s[1].Addrs[0] != DefaultDomesticDNS || s[1].IfName != "home0" {
		t.Errorf("servers = %+v", s)
	}
	direct, _ := os.ReadFile(system.DNSDirectConf(b.deps.Paths.DNSDir))
	if got := servers(string(direct)); !strings.HasPrefix(got, "server=/ir/xn--mgba3a4f16a/10.202.10.10@home0 server=1.1.1.1") {
		t.Errorf("without the forwarder: %s", got)
	}
	// Nobody listens behind the socket here, and the page must not say all is well.
	v, err := b.uc.DNSStatus(t.Context())
	if err != nil || len(v.Domestic) != 2 || v.Domestic[0].Up || v.Domestic[0].Why != "stopped" || len(v.Foreign) != 2 || !v.Foreign[0].InUse {
		t.Errorf("%v %+v", err, v)
	}
	if got := a.all(); got != "com at 1.1.1.1 by nasnet-wg0, com at 8.8.8.8 by nasnet-wg0" {
		t.Errorf("asked: %s", got)
	}
	b.lineDNS("home0", "")
	if got := servers(b.conf()); got != automatic || b.running("nasnet-dns") {
		t.Errorf("without it again: %s", got)
	}
}

func TestDNS_TheVPNsOwnServerComesFirst(t *testing.T) {
	b, _ := newDNSBox(t)
	pool := vpnPool{Tunnels: []tunnel{{Profile: &domain.VPNProfile{ID: 1}, Config: &domain.WireGuardConfig{DNS: "10.64.0.1"}, IfName: "nasnet-wg0"}}}
	n, err := b.uc.homeDNS(t.Context(), testLAN(), nil, pool, true)
	if err != nil {
		t.Fatal(err)
	}
	if len(n.Fwd.Groups) != 1 || n.Fwd.Groups[0].Mark != foreignMark {
		t.Fatalf("groups = %+v", n.Fwd.Groups)
	}
	s := n.Fwd.Groups[0].Servers
	if len(s) != 2 || s[0].Addrs[0] != "10.64.0.1" || s[1].Addrs[0] != DefaultForeignDNS || s[0].IfName != "nasnet-wg0" || s[1].IfName != "nasnet-wg0" {
		t.Errorf("servers = %+v", s)
	}
	if got := servers(system.RenderDNSMasq(n.Conf)); got != "server=127.53.0.1" {
		t.Errorf("dnsmasq asks %s", got)
	}
	if got := servers(system.RenderDNSMasq(n.Direct)); got != "server=10.64.0.1@nasnet-wg0" {
		t.Errorf("without the forwarder: %s", got)
	}
}

// Nobody chose the service in Automatic, so a home can't lose its names over it.
func TestDNS_AutomaticDoesWithoutTheForwarder(t *testing.T) {
	b, _ := newDNSBox(t)
	if err := os.WriteFile(filepath.Join(b.dir, "units", "nasnet-dns.broken"), nil, 0o644); err != nil {
		t.Fatal(err)
	}
	b.lineDNS("home0", "10.202.10.10")
	if got := servers(b.conf()); got != "server=/ir/xn--mgba3a4f16a/10.202.10.10@home0 server=1.1.1.1@nasnet-wg0 server=8.8.8.8@nasnet-wg0" {
		t.Errorf("servers = %s", got)
	}
}

func TestDNS_ChosenServersAreAskedByTheRightWay(t *testing.T) {
	b, _ := newDNSBox(t)
	b.setDNS(DNSChange{Foreign: []string{"https://DNS.quad9.net/dns-query", "8.8.8.8", "vpn"},
		Domestic: []string{"178.22.122.100"}})
	if got := servers(b.conf()); got != "server=/ir/xn--mgba3a4f16a/127.53.0.2 server=127.53.0.1" {
		t.Errorf("servers = %s", got)
	}
	if !b.running("nasnet-dns") {
		t.Fatal("the forwarder doesn't run")
	}
	c := b.forwardConf()
	if len(c.Groups) != 2 {
		t.Fatalf("groups = %+v", c.Groups)
	}
	f, d := c.Groups[0], c.Groups[1]
	if f.Name != "foreign" || f.Mark != foreignMark || f.Listen != "127.53.0.1:53" ||
		d.Name != "domestic" || d.Mark != domesticMark || d.Listen != "127.53.0.2:53" {
		t.Errorf("groups = %+v", c.Groups)
	}
	if len(f.Servers) != 3 || f.Servers[0].Host != "dns.quad9.net" || !slices.Contains(f.Servers[0].Addrs, "9.9.9.9") ||
		f.Servers[2].IfName != system.WGLinkName {
		t.Errorf("foreign = %+v", f.Servers)
	}
	if c.Finder.Foreign.Mark != foreignMark || c.Finder.Domestic.Mark != domesticMark {
		t.Errorf("finder = %+v", c.Finder)
	}
	// An uninstall takes the forwarder away, and the home still needs names.
	direct, _ := os.ReadFile(system.DNSDirectConf(b.deps.Paths.DNSDir))
	if servers(string(direct)) != automatic {
		t.Errorf("without the forwarder: %s", direct)
	}
	// dnsmasq must find somebody there.
	calls := b.calls()
	if strings.LastIndex(calls, "restart nasnet-dns") > strings.LastIndex(calls, "restart dnsmasq") {
		t.Errorf("dnsmasq started before the forwarder:\n%s", calls)
	}

	if err := b.uc.Confirm(t.Context(), 0); err != nil {
		t.Fatal(err)
	}
	b.setDNS(DNSChange{})
	if got := servers(b.conf()); got != automatic {
		t.Errorf("back to Automatic: %s", got)
	}
	if b.running("nasnet-dns") {
		t.Error("the forwarder still runs")
	}
}

// The undo puts the files, the service and the page back.
func TestDNS_AnUndoBringsTheOldServersBack(t *testing.T) {
	for _, how := range []string{"by hand", "by the timer"} {
		t.Run(how, func(t *testing.T) {
			b, _ := newDNSBox(t)
			b.setDNS(DNSChange{Foreign: []string{"203.0.113.9"}, Family: false})
			if !b.running("nasnet-dns") {
				t.Fatal("it didn't start")
			}
			if how == "by hand" {
				if err := b.uc.Rollback(t.Context()); err != nil {
					t.Fatal(err)
				}
			} else if did, err := b.timer(time.Now().Add(5 * time.Minute)); err != nil || !did {
				t.Fatalf("timer: %v %v", did, err)
			}
			if got := servers(b.conf()); got != automatic {
				t.Errorf("servers = %s", got)
			}
			if b.running("nasnet-dns") {
				t.Error("the forwarder still runs")
			}
			s, err := b.deps.DNSRepo.Settings(t.Context())
			if err != nil || len(s.Foreign) != 0 {
				t.Errorf("the page still says %v, %v", s.Foreign, err)
			}
		})
	}
}

func TestDNS_AServiceThatWontStartLeavesTheOldServers(t *testing.T) {
	b, _ := newDNSBox(t)
	if err := os.WriteFile(filepath.Join(b.dir, "units", "nasnet-dns.broken"), nil, 0o644); err != nil {
		t.Fatal(err)
	}
	err := whenFree(t.Context(), func() error {
		_, _, err := b.uc.SetDNSServers(t.Context(), DNSChange{Foreign: []string{"9.9.9.9"}, Confirmed: true})
		return err
	})
	if err == nil {
		t.Fatal("it says it worked")
	}
	if got := servers(b.conf()); got != automatic {
		t.Errorf("servers = %s", got)
	}
	if s, _ := b.deps.DNSRepo.Settings(t.Context()); len(s.Foreign) != 0 {
		t.Errorf("the page still says %v", s.Foreign)
	}
}

func TestDNS_ChecksEveryNewServerFirst(t *testing.T) {
	b, a := newDNSBox(t)
	a.dead["9.9.9.9"] = dnsforward.WhySilent
	vs, view, err := b.uc.SetDNSServers(t.Context(), DNSChange{
		Foreign: []string{"9.9.9.9", "tls://dns.google"}, Domestic: []string{"178.22.122.100"}})
	if !errors.Is(err, ErrConfirmRequired) || view != nil {
		t.Fatalf("err = %v, view = %+v", err, view)
	}
	if len(vs) != 1 || vs[0].Message != "9.9.9.9 didn't answer." || vs[0].Field != "foreign" {
		t.Errorf("verdicts = %+v", vs)
	}
	if got := a.all(); got != "example.com at 9.9.9.9 by vpn, example.com at tls://dns.google by vpn, nic.ir at 178.22.122.100 by home" {
		t.Errorf("asked: %s", got)
	}
	if got := servers(b.conf()); got != automatic {
		t.Errorf("changed before the yes: %s", got)
	}
}

func TestDNS_SaysWhenAServerIsOnTheOtherSide(t *testing.T) {
	b, _ := newDNSBox(t)
	if _, _, err := b.uc.domesticSets(t.Context()); err != nil {
		skipWithoutGeoIP(t, err)
	}
	vs, _, err := b.uc.SetDNSServers(t.Context(), DNSChange{Foreign: []string{"178.22.122.100"}, Domestic: []string{"8.8.8.8"}})
	if !errors.Is(err, ErrConfirmRequired) || len(vs) != 2 || vs[0].Rule != "DNS_PLACE" || vs[1].Rule != "DNS_PLACE" {
		t.Errorf("err = %v, verdicts = %+v", err, vs)
	}
}

func TestDNS_RefusesWhatCantBeAServer(t *testing.T) {
	b, a := newDNSBox(t)
	for _, req := range []DNSChange{
		{Foreign: []string{"10.77.0.5"}},
		{Domestic: []string{"10.77.0.5"}},
		{Foreign: []string{"9.9.9.9\nserver=1.2.3.4"}},
		{Domestic: []string{"vpn"}},
	} {
		req.Confirmed = true
		vs, _, err := b.uc.SetDNSServers(t.Context(), req)
		if !errors.Is(err, ErrValidationFailed) || len(vs) != 1 || vs[0].Level != domain.LevelReject {
			t.Errorf("%+v: %v %+v", req, err, vs)
		}
	}
	if got := a.all(); got != "" {
		t.Errorf("asked all the same: %s", got)
	}
}

// Without a VPN nobody may answer foreign names, chosen servers or not.
func TestDNS_WithoutAVPNNobodyIsAskedForForeignNames(t *testing.T) {
	b, _ := newDNSBox(t)
	b.setDNS(DNSChange{Foreign: []string{"9.9.9.9"}, Domestic: []string{"178.22.122.100"}})
	uplinks, err := b.uc.uplinks(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	names, err := b.uc.homeDNS(t.Context(), testLAN(), uplinks, vpnPool{}, true)
	if err != nil {
		t.Fatal(err)
	}
	cfg, fwd := names.Conf, names.Fwd
	if got := servers(system.RenderDNSMasq(cfg)); got != "server=/ir/xn--mgba3a4f16a/127.53.0.2" {
		t.Errorf("servers = %s", got)
	}
	if len(fwd.Groups) != 1 || fwd.Groups[0].Name != "domestic" {
		t.Errorf("groups = %+v", fwd.Groups)
	}
}

// Family DNS steps in front of the person's own list and out of the way again.
func TestDNS_FamilyKeepsTheOwnList(t *testing.T) {
	b, _ := newDNSBox(t)
	b.setDNS(DNSChange{Foreign: []string{"9.9.9.9"}, Family: true})
	f := b.forwardConf().Groups[0]
	if len(f.Servers) != 4 || f.Servers[0].Host != "family.cloudflare-dns.com" {
		t.Errorf("servers = %+v", f.Servers)
	}
	if err := b.uc.Confirm(t.Context(), 0); err != nil {
		t.Fatal(err)
	}
	b.setDNS(DNSChange{Foreign: []string{"9.9.9.9"}})
	if f := b.forwardConf().Groups[0]; len(f.Servers) != 1 || f.Servers[0].ID != "9.9.9.9" {
		t.Errorf("servers = %+v", f.Servers)
	}
}

func TestDNS_RecordsApplyAtOnce(t *testing.T) {
	b, _ := newDNSBox(t)
	ctx := t.Context()
	free := func(do func() error) {
		t.Helper()
		if err := whenFree(ctx, do); err != nil {
			t.Fatal(err)
		}
	}
	free(func() error {
		return b.uc.SaveDNSRecord(ctx, domain.DNSRecord{Name: "NAS.home.", Address: "10.77.0.20", Enabled: true})
	})
	free(func() error {
		return b.uc.SaveDNSRecord(ctx, domain.DNSRecord{Name: "*.lab.home", Address: "10.77.0.21", Enabled: true})
	})
	free(func() error {
		return b.uc.SaveDNSRecord(ctx, domain.DNSRecord{Name: "off.home", Address: "10.77.0.22"})
	})
	c := b.conf()
	if !strings.Contains(c, "host-record=nas.home,10.77.0.20\n") || !strings.Contains(c, "address=/lab.home/10.77.0.21\n") ||
		strings.Contains(c, "off.home") {
		t.Errorf("conf:\n%s", c)
	}
	for _, bad := range []domain.DNSRecord{
		{Name: "nas.home", Address: "10.77.0.30"}, // twice
		{Name: "a.b\nserver=1.1.1.1", Address: "10.77.0.30"},
		{Name: "a/b", Address: "10.77.0.30"},
		{Name: "a.b", Address: "10.77.0.30\nserver=1.1.1.1"},
		{Name: "a.b", Address: "::1"},
	} {
		if err := b.uc.SaveDNSRecord(ctx, bad); !errors.Is(err, ErrValidationFailed) {
			t.Errorf("%+v: %v", bad, err)
		}
	}
	v, err := b.uc.DNS(ctx)
	if err != nil || len(v.Records) != 3 {
		t.Fatalf("%v %+v", err, v)
	}
	for _, r := range v.Records {
		free(func() error { return b.uc.DeleteDNSRecord(ctx, r.ID) })
	}
	if strings.Contains(b.conf(), "nas.home") {
		t.Error("a deleted name is still answered")
	}
}

// An undo would take the new name along without a word.
func TestDNS_NothingElseMovesWhileAChangeWaits(t *testing.T) {
	b, _ := newDNSBox(t)
	b.setDNS(DNSChange{Foreign: []string{"9.9.9.9"}})
	if err := b.uc.SaveDNSRecord(t.Context(), domain.DNSRecord{Name: "nas.home", Address: "10.77.0.20", Enabled: true}); err == nil {
		t.Error("saved in the middle of a change")
	}
}

func TestDNS_StatusAsksEachServerByItsOwnWay(t *testing.T) {
	b, a := newDNSBox(t)
	a.dead["217.218.127.127"] = dnsforward.WhySilent
	v, err := b.uc.DNSStatus(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	if len(v.Foreign) != 2 || !v.Foreign[0].InUse || v.Foreign[0].IfName != system.WGLinkName || v.Foreign[1].IfName != system.WGLinkName ||
		len(v.Domestic) != 2 || v.Domestic[0].Up || v.Domestic[0].InUse || v.Domestic[0].Why != dnsforward.WhySilent || !v.Domestic[1].InUse {
		t.Errorf("status = %+v", v)
	}
	if got := a.all(); got != "com at 1.1.1.1 by nasnet-wg0, com at 8.8.8.8 by nasnet-wg0, ir at 217.218.127.127 by home0, ir at 217.218.155.155 by home0" {
		t.Errorf("asked: %s", got)
	}
}

// The test button must not be the leak itself.
func TestDNS_TestNeverAsksAForeignNameAtHome(t *testing.T) {
	b, a := newDNSBox(t)
	v, err := b.uc.TestDNS(t.Context(), "Example.COM.")
	if err != nil || v.Group != domain.DNSForeign || len(v.Servers) != 2 {
		t.Fatalf("%v %+v", err, v)
	}
	if got := a.all(); got != "example.com at 1.1.1.1 by nasnet-wg0, example.com at 10.77.0.1 by device, example.com at 8.8.8.8 by nasnet-wg0" {
		t.Errorf("asked: %s", got)
	}
	a.list = nil
	if v, err = b.uc.TestDNS(t.Context(), "nic.ir"); err != nil || v.Group != domain.DNSDomestic {
		t.Fatalf("%v %+v", err, v)
	}
	if got := a.all(); got != "nic.ir at 10.77.0.1 by device, nic.ir at 217.218.127.127 by home0, nic.ir at 217.218.155.155 by home0" {
		t.Errorf("asked: %s", got)
	}
	for _, bad := range []string{"", "a b.com", "*.com", "1.2.3.4", "x\ny.com"} {
		if _, err := b.uc.TestDNS(t.Context(), bad); !errors.Is(err, ErrValidationFailed) {
			t.Errorf("%q: %v", bad, err)
		}
	}
}

func TestDNS_AdListIsRewrittenFromNamesOnly(t *testing.T) {
	var list strings.Builder
	list.WriteString("127.0.0.1 localhost\n255.255.255.255 broadcasthost\n::1 localhost\n0.0.0.0 0.0.0.0\n")
	list.WriteString("6.6.6.6 bank.example\n0.0.0.0 two names.example\n0.0.0.0 bad;name.example\n")
	for i := range 1200 {
		list.WriteString("0.0.0.0 ads" + string(rune('a'+i%26)) + strings.Repeat("x", i/26%50) + ".example # note\n")
	}
	list.WriteString("0.0.0.0 ADS.Tracker.example\n")
	n, body, err := parseAdList(strings.NewReader(list.String()))
	if err != nil {
		t.Fatal(err)
	}
	if n < 1000 || strings.Contains(string(body), "6.6.6.6") || strings.Contains(string(body), "bank") ||
		strings.Contains(string(body), ";") || strings.Contains(string(body), "localhost") ||
		!strings.Contains(string(body), "\n0.0.0.0 ads.tracker.example\n") {
		t.Errorf("%d names", n)
	}
	for l := range strings.Lines(string(body)) {
		if !strings.HasPrefix(l, "#") && !strings.HasPrefix(l, "0.0.0.0 ") {
			t.Fatalf("line %q", l)
		}
	}
	if _, _, err := parseAdList(strings.NewReader("<html>nope</html>")); err == nil {
		t.Error("an error page passes for a list")
	}
}

type toServer struct{ to string }

func (s toServer) RoundTrip(r *http.Request) (*http.Response, error) {
	r = r.Clone(r.Context())
	r.URL.Scheme, r.URL.Host = "http", s.to
	return http.DefaultTransport.RoundTrip(r)
}

func TestDNS_AdBlockNeverSaysOnWithoutAList(t *testing.T) {
	b, _ := newDNSBox(t)
	var fails bool
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		if fails {
			w.WriteHeader(http.StatusBadGateway)
			return
		}
		for i := range 1500 {
			_, _ = w.Write([]byte("0.0.0.0 a" + strings.Repeat("b", i%50) + "." + strings.Repeat("c", i/50+1) + ".example\n"))
		}
	}))
	defer srv.Close()
	b.uc.RangesClient = &http.Client{Transport: toServer{strings.TrimPrefix(srv.URL, "http://")}}
	ctx := t.Context()

	fails = true
	if err := b.uc.SetAdBlock(ctx, true); err == nil {
		t.Fatal("on with no list")
	}
	if v, _ := b.uc.DNS(ctx); v.AdBlock || v.Ads.Error == "" {
		t.Errorf("view = %+v", v.Ads)
	}
	fails = false
	if err := whenFree(ctx, func() error { return b.uc.SetAdBlock(ctx, true) }); err != nil {
		t.Fatal(err)
	}
	path := b.uc.dnsForward().AdListPath()
	if !strings.Contains(b.conf(), "addn-hosts="+path+"\n") {
		t.Errorf("conf:\n%s", b.conf())
	}
	if st, err := os.Stat(path); err != nil || st.Mode().Perm() != 0o644 {
		t.Errorf("dnsmasq can't read it: %v %v", st, err)
	}
	// A bad day upstream costs nothing.
	fails = true
	if err := b.uc.RefreshAdList(ctx); err == nil {
		t.Error("a failed refresh says nothing")
	}
	if v, _ := b.uc.DNS(ctx); !v.AdBlock || v.Ads.Names != 1500 || v.Ads.Error == "" {
		t.Errorf("view = %+v", v.Ads)
	}
	if err := whenFree(ctx, func() error { return b.uc.SetAdBlock(ctx, false) }); err != nil {
		t.Fatal(err)
	}
	if strings.Contains(b.conf(), "addn-hosts") {
		t.Error("still blocking")
	}
}

func TestDNS_MarksAreTheRoutingPolicysOwn(t *testing.T) {
	if foreignMark != netmark.GroupMark(netmark.GroupForeign) || domesticMark != netmark.GroupMark(netmark.GroupDomestic) {
		t.Error("the marks moved")
	}
}
