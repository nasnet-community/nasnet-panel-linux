package system

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/nasnet-community/nasnet-panel-linux/internal/network/domain"
)

func TestRenderDNSMasq_NamesOfTheHome(t *testing.T) {
	c := lanDNSConfig()
	before := RenderDNSMasq(c)
	c.Records = []LocalName{{Name: "nas.home", Address: "10.77.0.20"}, {Name: "lab.home", Address: "10.77.0.21", Below: true}}
	c.HostsFiles = []string{"/var/lib/nasnet-dns/ads.hosts"}
	got := RenderDNSMasq(c)
	for _, want := range []string{"\nhost-record=nas.home,10.77.0.20\n", "\naddress=/lab.home/10.77.0.21\n",
		"\naddn-hosts=/var/lib/nasnet-dns/ads.hosts\n"} {
		if !strings.Contains(got, want) {
			t.Errorf("no %q in\n%s", want, got)
		}
	}
	// Nothing of its own, nothing new in the file.
	if strings.Contains(before, "answered right here") {
		t.Errorf("an empty list leaves a trace:\n%s", before)
	}
}

func TestDNSForwardUnit_KeepsOddPathsWhole(t *testing.T) {
	u := RenderDNSForwardUnit("/home/me 100%/nas\"net", "/var/lib/nasnet-dns/forward.json", "/run/nasnet-dns/status.sock", "1-2")
	if !strings.Contains(u, `ExecCondition="/home/me 100%%/nas\"net" dns-forward --config "/var/lib/nasnet-dns/forward.json" --check`) {
		t.Errorf("an older panel would restart it forever:\n%s", u)
	}
	if !strings.Contains(u, `ExecStart="/home/me 100%%/nas\"net" dns-forward --config "/var/lib/nasnet-dns/forward.json"`) {
		t.Errorf("unit:\n%s", u)
	}
}

// A snapshot of an older panel knows nothing about the forwarder, so it says
// nothing about it either.
func TestRestore_DNSForwarder(t *testing.T) {
	ctx := context.Background()
	s, _, host, p := hostSnapshotter(t)
	p.DNSDir, p.DNSUnit = filepath.Join(filepath.Dir(p.StateDir), "dns"), filepath.Join(filepath.Dir(p.StateDir), "nasnet-dns.service")
	s.Paths = p
	row := domain.DNSSettings{Foreign: []string{"9.9.9.9"}}
	s.CaptureDNS = func(context.Context) (*domain.DNSSettings, error) { c := row; return &c, nil }
	s.RestoreDNS = func(_ context.Context, was *domain.DNSSettings) error { row = *was; return nil }
	host.on = map[string]bool{"dnsmasq": true, DNSForwardUnit: true}
	put(t, p.DNSUnit, "old unit", 0o644)
	put(t, DNSForwardConf(p.DNSDir), "old conf", 0o644)
	snap, err := s.Capture(ctx, nil)
	if err != nil {
		t.Fatal(err)
	}

	row.Foreign = []string{"8.8.8.8"}
	put(t, p.DNSUnit, "new unit", 0o644)
	put(t, DNSForwardConf(p.DNSDir), "new conf", 0o644)
	host.did = nil
	if err := s.Restore(ctx, snap); err != nil {
		t.Fatal(err)
	}
	if got := strings.Join(host.did, ", "); got != "daemon-reload , restart nasnet-dns, restart dnsmasq" {
		t.Errorf("did %s", got)
	}
	body, _ := os.ReadFile(DNSForwardConf(p.DNSDir))
	if string(body) != "old conf" || row.Foreign[0] != "9.9.9.9" {
		t.Errorf("conf %q, row %v", body, row.Foreign)
	}

	delete(snap.Host.Services, DNSForwardUnit)
	delete(snap.Host.Files, p.DNSUnit)
	delete(snap.Host.Files, DNSForwardConf(p.DNSDir))
	snap.DNS, host.did = nil, nil
	if err := s.Restore(ctx, snap); err != nil {
		t.Fatal(err)
	}
	if !host.on[DNSForwardUnit] || strings.Contains(strings.Join(host.did, ","), DNSForwardUnit) {
		t.Errorf("an old snapshot touched it: %v", host.did)
	}
}
