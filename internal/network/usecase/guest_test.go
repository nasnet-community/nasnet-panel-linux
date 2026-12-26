package usecase

import (
	"context"
	"os"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/nasnet-community/nasnet-panel-linux/internal/network/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/network/system"
)

const guestCIDR = "10.79.0.1/24"

func visitors(route string) domain.WifiNetwork {
	return domain.WifiNetwork{SSID: "Visitors", PSK: guestPSK, Band: "both", Route: route, Guest: true, Enabled: true}
}

func (b *setupBox) guestsUp() bool {
	b.t.Helper()
	addrs, _ := b.be.Addrs(context.Background())
	links, _ := b.be.Links(context.Background())
	up := slices.Contains(links, domain.GuestBridgeName)
	if up != system.HasAddr(addrs, domain.GuestBridgeName, guestCIDR) && up {
		b.t.Errorf("a guest bridge without its address: %+v", addrs)
	}
	return up
}

func TestGuestWifi_AddedKeptChangedAndUndone(t *testing.T) {
	b := wifiHome(t, 4)
	ctx := context.Background()
	dns := func() string { body, _ := os.ReadFile(b.deps.Paths.DNSMasqConf); return string(body) }
	before := dns()
	if b.guestsUp() || b.deps.Nft.Snapshot().Guest != nil {
		t.Fatal("a guest network nobody asked for")
	}
	if rule := b.save(visitors(domain.WifiVPN)); rule != "" {
		t.Fatal(rule)
	}
	g := b.deps.Nft.Snapshot().Guest
	if g == nil || g.CIDR() != guestCIDR || !b.guestsUp() {
		t.Fatalf("guest rules = %+v", g)
	}
	for _, file := range []string{"nasnet-ap.conf", "nasnet-ap-2.conf"} {
		if home, guests, ok := strings.Cut(b.wifiConf(file), "bss="); !ok || strings.Contains(home, domain.GuestBridgeName) || !strings.Contains(guests, "bridge="+domain.GuestBridgeName+"\nap_isolate=1\n") {
			t.Errorf("%s:\n%s", file, b.wifiConf(file))
		}
	}
	if d := dns(); !strings.Contains(d, "dhcp-range=set:guest,10.79.0.100,10.79.0.200,") {
		t.Errorf("dnsmasq:\n%s", d)
	}
	b.keepWifi()

	// To the home network, and back again by the timer
	home := visitors(domain.WifiVPN)
	home.ID, home.Guest = 1, false
	if rule := b.save(home); rule != "" {
		t.Fatal(rule)
	}
	if b.guestsUp() || b.deps.Nft.Snapshot().Guest != nil || dns() != before || strings.Contains(b.wifiConf("nasnet-ap.conf"), domain.GuestBridgeName) {
		t.Error("something of the guests stayed")
	}
	if did, err := b.timer(time.Now().Add(95 * time.Second)); err != nil || !did {
		t.Fatalf("timer: %v %v", did, err)
	}
	nets, _ := b.deps.WifiNetworks.List(ctx)
	if len(nets) != 1 || !nets[0].Guest || !b.guestsUp() || !strings.Contains(b.wifiConf("nasnet-ap.conf"), domain.GuestBridgeName) || !strings.Contains(dns(), "set:guest") {
		t.Errorf("after the undo: %+v, bridge %v", nets, b.guestsUp())
	}

	// Switched off, nothing of it is left
	b.uc = b.start()
	off := visitors(domain.WifiVPN)
	off.ID, off.Enabled = 1, false
	if rule := b.save(off); rule != "" || b.guestsUp() || b.deps.Nft.Snapshot().Guest != nil {
		t.Errorf("%q, bridge %v", rule, b.guestsUp())
	}
}

// Without its rules a guest network is an open door, so the Wi-Fi stops first.
func TestReconcile_StopsAGuestNetworkBeforeItsRulesGo(t *testing.T) {
	b := wifiHome(t, 4)
	ctx := context.Background()
	if got := b.save(visitors(domain.WifiSplit)); got != "" {
		t.Fatal(got)
	}
	b.keepWifi()
	stops := 0
	stop := b.uc.hostapd.Stopper
	b.uc.hostapd.Stopper = func(ctx context.Context) error {
		if stops++; b.deps.Nft.Snapshot().Guest == nil {
			t.Error("the rules went first")
		}
		return stop(ctx)
	}
	if err := b.uc.Reconcile(ctx); err != nil || stops != 0 {
		t.Fatalf("nothing changed, %d stops, %v", stops, err)
	}
	// After a boot hostapd can have made the bridge itself, without an address
	b.be.AddrList = slices.DeleteFunc(b.be.AddrList, func(a system.Addr) bool { return a.IfName == domain.GuestBridgeName })
	if err := b.uc.Reconcile(ctx); err != nil || stops != 1 || !b.guestsUp() || !b.running("hostapd") {
		t.Fatalf("a bridge that isn't ours: %d stops, %v", stops, err)
	}
	if _, err := b.uc.DeleteWifiNetwork(ctx, 1); err != nil {
		t.Fatal(err)
	}
	if stops != 2 || !b.running("hostapd") || b.guestsUp() {
		t.Errorf("%d stops, running %v", stops, b.running("hostapd"))
	}
}

func TestListDevices_KnowsWhoIsAGuest(t *testing.T) {
	const phone, tv, tablet = "b8:27:eb:aa:bb:01", "b8:27:eb:aa:bb:02", "b8:27:eb:aa:bb:03"
	b := wifiHome(t, 4)
	ctx := context.Background()
	if got := b.save(visitors(domain.WifiSplit)); got != "" {
		t.Fatal(got)
	}
	b.keepWifi()
	guestPort := system.ExtraIfName(b.ids["wlan0"], 1)
	src := &system.FakeDeviceSource{Ageing: 300,
		FDBRows:   []system.FDBEntry{{MAC: phone, Port: "wlan0", Updated: 90}, {MAC: tv, Port: "eth2", Updated: 3}},
		NeighRows: []system.Neighbour{{MAC: phone, IP: "10.77.0.101"}, {MAC: tv, IP: "10.77.0.102"}},
		LeaseRows: []system.Lease{{MAC: phone, IP: "10.77.0.101", Hostname: "phone"}, {MAC: phone, IP: "10.79.0.150"}, {MAC: tablet, IP: "10.79.0.160"}},
		On: map[string]*system.FakeDeviceSource{domain.GuestBridgeName: {
			FDBRows: []system.FDBEntry{{MAC: phone, Port: guestPort, Updated: 2}}, NeighRows: []system.Neighbour{{MAC: phone, IP: "10.79.0.150"}}}},
	}
	b.uc.Devices = src
	see := func() map[string]LANDevice {
		list, err := b.uc.listDevices(ctx)
		if err != nil {
			t.Fatal(err)
		}
		out := map[string]LANDevice{}
		for _, d := range list.Devices {
			out[d.MAC] = d
		}
		return out
	}
	got := see()
	if d := got[phone]; !d.Guest || d.Port != guestPort || !slices.Equal(d.IPs, []string{"10.79.0.150"}) || !d.Online {
		t.Errorf("the phone that went to the guests: %+v", d)
	}
	if d := got[tv]; d.Guest || d.Port != "eth2" || !slices.Equal(d.IPs, []string{"10.77.0.102"}) {
		t.Errorf("the tv: %+v", d)
	}
	if d := got[tablet]; !d.Guest || d.Online {
		t.Errorf("a guest that left: %+v", d)
	}
	// And home again
	src.FDBRows[0].Updated, src.On[domain.GuestBridgeName].FDBRows[0].Updated = 1, 40
	if d := see()[phone]; d.Guest || d.Port != "wlan0" || !slices.Equal(d.IPs, []string{"10.77.0.101"}) || d.Hostname != "phone" {
		t.Errorf("the phone that came back: %+v", d)
	}
}
