package usecase

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/nasnet-community/nasnet-panel-linux/internal/network/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/network/repository"
	"github.com/nasnet-community/nasnet-panel-linux/internal/network/system"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/netmark"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/nft"
)

// views reads what the extra resolvers are told, by name.
func (b *setupBox) views() map[string]string {
	out := map[string]string{}
	files, _ := filepath.Glob(filepath.Join(b.deps.Paths.NamesDir, "*"))
	for _, f := range files {
		body, _ := os.ReadFile(f)
		out[strings.TrimSuffix(filepath.Base(f), ".conf")] = string(body)
	}
	return out
}

func (b *setupBox) viewNames() []string {
	var out []string
	for name := range b.views() {
		out = append(out, name)
	}
	slices.Sort(out)
	return out
}

func (b *setupBox) withRecords() {
	b.t.Helper()
	if err := b.db.AutoMigrate(&domain.DNSSettings{}, &domain.DNSRecord{}); err != nil {
		b.t.Fatal(err)
	}
	b.deps.DNSRepo = repository.NewDNSRepository(b.db)
	b.uc = b.start()
	b.withDNS(&asked{dead: map[string]string{}})
}

func TestNames_EachNetworkByItsTypeAndGuestsWithoutTheHome(t *testing.T) {
	b := wifiHome(t, 4)
	b.withRecords()
	ctx := context.Background()
	if v := b.viewNames(); len(v) != 0 || len(b.deps.Nft.Snapshot().Names) != 0 {
		t.Fatalf("resolvers nobody needs: %v", v)
	}
	if rule := b.save(visitors(domain.WifiSplit)); rule != "" {
		t.Fatal(rule)
	}
	b.keepWifi()
	if got := b.deps.Nft.Snapshot().Names; !slices.Equal(got, []nft.NamesView{{BridgeName: domain.GuestBridgeName, Port: 5401}}) {
		t.Errorf("rules = %+v", got)
	}
	if v := b.views(); len(v) != 1 || servers(v["guest"]) != servers(b.conf()) || !strings.Contains(v["guest"], "local=//") {
		t.Errorf("views = %v", v)
	}
	// A name at home is one that doesn't exist for them
	if err := b.uc.SaveDNSRecord(ctx, domain.DNSRecord{Name: "nas.home", Address: "10.77.0.20", Enabled: true}); err != nil {
		t.Fatal(err)
	}
	if v := b.views()["guest"]; !strings.Contains(v, "address=/nas.home/\n") || strings.Contains(v, "10.77.0.20") || !strings.Contains(b.conf(), "nas.home,10.77.0.20") {
		t.Errorf("guest:\n%s\nhome:\n%s", v, b.conf())
	}

	lamp := domain.WifiNetwork{SSID: "Tablets", PSK: guestPSK, Band: "both", Route: domain.WifiDomestic, Enabled: true}
	if rule := b.save(lamp); rule != "" {
		t.Fatal(rule)
	}
	b.keepWifi()
	at := b.views()["home-domestic"]
	if got := servers(at); strings.Contains(got, "wg0") || !strings.Contains(got, "server=217.218.127.127@home0") || !strings.Contains(got, "server=//10.77.0.1") {
		t.Errorf("Domestic only asks %s", got)
	}
	if !strings.Contains(at, "nas.home,10.77.0.20") {
		t.Errorf("the home lost its names:\n%s", at)
	}
}

func TestNames_ComeAndGoWithTheUndo(t *testing.T) {
	b := wifiHome(t, 4)
	b.withRecords()
	if rule := b.save(visitors(domain.WifiVPN)); rule != "" {
		t.Fatal(rule)
	}
	b.keepWifi()
	was := b.views()
	if got := servers(was["guest-vpn"]); len(was) != 1 || got != "server=1.1.1.1@nasnet-wg0 server=8.8.8.8@nasnet-wg0" {
		t.Fatalf("VPN only asks %q of %v", got, b.viewNames())
	}
	b.uc = b.start()
	other := visitors(domain.WifiDomestic)
	other.ID = 1
	if rule := b.save(other); rule != "" || !slices.Equal(b.viewNames(), []string{"guest-domestic"}) {
		t.Fatalf("%q, %v", rule, b.viewNames())
	}
	if did, err := b.timer(time.Now().Add(95 * time.Second)); err != nil || !did {
		t.Fatalf("timer: %v %v", did, err)
	}
	if now := b.views(); len(now) != 1 || now["guest-vpn"] != was["guest-vpn"] {
		t.Errorf("after the undo: %v", b.viewNames())
	}
}

// The forwarder's domestic side follows the home into the VPN, so a network that may
// never use it has one of its own.
func TestNames_DomesticOnlyWithChosenServers(t *testing.T) {
	b := wifiHome(t, 4)
	b.withRecords()
	b.setDNS(DNSChange{Domestic: []string{"178.22.122.100"}})
	b.keepWifi()
	if len(b.forwardConf().Groups) != 1 {
		t.Errorf("a side nobody needs: %+v", b.forwardConf().Groups)
	}
	if rule := b.save(visitors(domain.WifiDomestic)); rule != "" {
		t.Fatal(rule)
	}
	b.keepWifi()
	if got := servers(b.views()["guest-domestic"]); got != "server=127.53.0.3" {
		t.Errorf("guests ask %s", got)
	}
	if !strings.Contains(servers(b.conf()), "/127.53.0.2") {
		t.Errorf("the home asks %s", servers(b.conf()))
	}
	g := b.forwardConf().Groups
	if len(g) != 2 || g[1].Listen != "127.53.0.3:53" || g[1].Mark != 0x30000 || g[1].Servers[0].ID != "178.22.122.100" {
		t.Errorf("groups = %+v", g)
	}
	if r := b.deps.Nft.Snapshot().WifiRoutes; r == nil || !slices.Equal(r.DomesticLines, []string{"home0"}) {
		t.Errorf("routes = %+v", r)
	}
	// With Starlink alone every name goes to the VPN's servers, and theirs to nobody
	for _, n := range namesFrom([]nameView{{"guest-domestic", true, netmark.GroupHomeLine, 5403}}, testLAN(),
		system.DNSMasqConfig{Foreign: []system.ForeignServer{{Server: "1.1.1.1", IfName: system.WGLinkName}}}) {
		if len(n.Servers.Foreign)+len(n.Servers.Domestic) != 0 {
			t.Errorf("asks %+v", n.Servers)
		}
	}
}

// A helper that doesn't start is no reason for a home without Wi-Fi and VPN.
func TestReconcile_ABrokenResolverStopsOnlyItself(t *testing.T) {
	for _, broken := range []string{"nasnet-names@guest.service", "nasnet-dns", "dnsmasq"} {
		b := wifiHome(t, 4)
		b.withRecords()
		ctx := context.Background()
		if rule := b.save(visitors(domain.WifiSplit)); rule != "" {
			t.Fatal(rule)
		}
		b.keepWifi()
		b.setDNS(DNSChange{Foreign: []string{"9.9.9.9"}})
		b.keepWifi()

		// After a restart nothing runs yet
		units, _ := filepath.Glob(filepath.Join(b.dir, "units", "*"))
		for _, u := range units {
			os.Remove(u)
		}
		os.RemoveAll(b.deps.Paths.NamesDir)
		if err := os.WriteFile(filepath.Join(b.dir, "units", broken+".broken"), nil, 0o644); err != nil {
			t.Fatal(err)
		}
		b.deps.Nft = nft.NewManager(&pickyNft{})
		b.uc = b.start()
		b.withDNS(&asked{dead: map[string]string{}})
		if err := b.uc.Reconcile(ctx); err == nil {
			t.Errorf("%s: nobody hears of it", broken)
		}
		if on := b.running("hostapd"); on != (broken != "dnsmasq") {
			t.Errorf("%s broken: Wi-Fi on is %v", broken, on)
		}
		if broken == "dnsmasq" {
			continue
		}
		if !b.running("dnsmasq") {
			t.Errorf("%s: the home has no DHCP", broken)
		}
		v, err := b.uc.DNSStatus(ctx)
		if err != nil {
			t.Fatal(err)
		}
		if want := broken == "nasnet-names@guest.service"; v.GuestNamesDown != want || v.WifiNamesDown {
			t.Errorf("%s: the page says %+v", broken, v)
		}
		if broken == "nasnet-dns" && (len(v.Foreign) != 1 || v.Foreign[0].Why != "stopped") {
			t.Errorf("the page says %+v", v.Foreign)
		}
	}
}

// The server that came with a VPN goes with it, from the page and from every file.
func TestDNS_ADeletedVPNLeavesNoServerBehind(t *testing.T) {
	b, _ := newDNSBox(t)
	ctx := context.Background()
	const theirs = "10.64.9.53"
	p, err := b.uc.CreateVPNProfile(ctx, CreateVPNProfileRequest{Name: "Mine", Raw: strings.Replace(ownVPN("192.0.2.50:51820"), "[Peer]", "DNS = "+theirs+"\n[Peer]", 1)})
	if err != nil {
		t.Fatal(err)
	}
	b.chooseVPN(p.ID)
	onPage := func() bool {
		v, err := b.uc.DNS(ctx)
		if err != nil {
			t.Fatal(err)
		}
		return strings.Contains(fmt.Sprintf("%+v", v), theirs)
	}
	if !onPage() || len(b.filesWith(theirs)) == 0 {
		t.Fatalf("the VPN's own server isn't used: %v", b.filesWith(theirs))
	}
	view, err := b.uc.DeleteVPNProfile(ctx, p.ID)
	if err != nil {
		t.Fatal(err)
	}
	if err := b.uc.Confirm(ctx, view.PlanID); err != nil {
		t.Fatal(err)
	}
	if got := b.filesWith(theirs); got != nil || onPage() {
		t.Errorf("still in %v, on the page: %v", got, onPage())
	}
}
