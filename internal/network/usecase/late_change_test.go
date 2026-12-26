package usecase

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/nasnet-community/nasnet-panel-linux/internal/network/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/network/system"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/dnsforward"
)

// while runs change, which has to wait for the network, and other in that time.
func (b *setupBox) while(other func(), change func() error) error {
	b.t.Helper()
	unlock, err := system.TryNetworkLock(b.deps.Paths)
	if err != nil {
		b.t.Fatal(err)
	}
	done := make(chan struct{})
	time.AfterFunc(300*time.Millisecond, func() { other(); unlock(); close(done) })
	err = change()
	<-done
	return err
}

func (b *setupBox) breaks(unit string, broken bool) {
	b.t.Helper()
	path := filepath.Join(b.dir, "units", unit+".broken")
	if !broken {
		os.Remove(path)
	} else if err := os.WriteFile(path, nil, 0o644); err != nil {
		b.t.Fatal(err)
	}
}

// A change that waited and then failed puts back what it found when its turn came,
// not what the page showed when it was asked for.
func TestAFailedChange_KeepsWhatCameBeforeIt(t *testing.T) {
	b := wifiHome(t, 4)
	ctx := context.Background()
	theirs := domain.WifiNetwork{SSID: "Theirs", PSK: guestPSK, Band: "both", Route: domain.WifiSplit, Enabled: true}
	mine := theirs
	mine.SSID = "Mine"
	err := b.while(func() {
		b.breaks("hostapd", true)
		if err := b.deps.WifiNetworks.Save(ctx, &theirs); err != nil {
			t.Error(err)
		}
	}, func() error { _, _, err := b.uc.SaveWifiNetwork(ctx, mine); return err })
	if err == nil {
		t.Fatal("it says it worked")
	}
	if nets, _ := b.deps.WifiNetworks.List(ctx); len(nets) != 1 || nets[0].SSID != "Theirs" {
		t.Errorf("added networks: %+v", nets)
	}

	b = wifiHome(t, 4)
	err = b.while(func() {
		b.breaks("hostapd", true)
		row := b.wifiRow("wlan0")
		row.PSK = "a newer password"
		if err := b.deps.WifiRepo.Save(ctx, &row); err != nil {
			t.Error(err)
		}
	}, func() error {
		_, _, err := b.uc.EnableAP(ctx, domain.WifiConfig{InterfaceID: b.ids["wlan0"], SSID: "New name", BothBands: true})
		return err
	})
	if row := b.wifiRow("wlan0"); err == nil || row.PSK != "a newer password" || row.SSID != "Lamp post" {
		t.Errorf("home Wi-Fi: %q %q, %v", row.SSID, row.PSK, err)
	}
}

// One that never had its turn puts nothing back at all.
func TestAChangeThatNeverStarted_TouchesNothing(t *testing.T) {
	b := wifiHome(t, 4)
	b.withRecords()
	unlock, err := system.TryNetworkLock(b.deps.Paths)
	if err != nil {
		t.Fatal(err)
	}
	defer unlock()
	defer func(was time.Duration) { busyWait = was }(busyWait)
	busyWait = 400 * time.Millisecond
	ctx := t.Context()
	theirs := domain.WifiNetwork{SSID: "Theirs", PSK: guestPSK, Band: "both", Route: domain.WifiSplit, Enabled: true}
	time.AfterFunc(100*time.Millisecond, func() {
		_ = b.deps.WifiNetworks.Save(context.Background(), &theirs)
		_ = b.deps.DNSRepo.SaveSettings(context.Background(), &domain.DNSSettings{Family: true})
	})
	mine := theirs
	mine.SSID = "Mine"
	if _, _, err := b.uc.SaveWifiNetwork(ctx, mine); !errors.Is(err, system.ErrNetworkBusy) {
		t.Fatal(err)
	}
	if _, _, err := b.uc.SetDNSServers(ctx, DNSChange{Foreign: []string{"9.9.9.9"}, Confirmed: true}); !errors.Is(err, system.ErrNetworkBusy) {
		t.Fatal(err)
	}
	time.AfterFunc(100*time.Millisecond, func() {
		row := b.wifiRow("wlan0")
		row.PSK = "a newer password"
		_ = b.deps.WifiRepo.Save(context.Background(), &row)
	})
	if _, _, err := b.uc.EnableAP(ctx, domain.WifiConfig{InterfaceID: b.ids["wlan0"], SSID: "New name", BothBands: true}); !errors.Is(err, system.ErrNetworkBusy) {
		t.Fatal(err)
	}
	if row := b.wifiRow("wlan0"); row.PSK != "a newer password" {
		t.Errorf("home Wi-Fi: %q", row.PSK)
	}
	if nets, _ := b.deps.WifiNetworks.List(context.Background()); len(nets) != 1 {
		t.Errorf("added networks: %+v", nets)
	}
	if s, _ := b.deps.DNSRepo.Settings(context.Background()); !s.Family || len(s.Foreign) != 0 {
		t.Errorf("settings: %+v", s)
	}
}

// The DNS page waits for the network like the others, and changes only its own part.
func TestSetDNSServers_WaitsAndLeavesTheAdSwitchAlone(t *testing.T) {
	for _, fails := range []bool{false, true} {
		b, _ := newDNSBox(t)
		if err := b.uc.Confirm(t.Context(), 0); err != nil && !strings.Contains(err.Error(), "nothing") {
			t.Log(err)
		}
		err := b.while(func() {
			b.breaks("nasnet-dns", fails)
			s, err := b.deps.DNSRepo.Settings(t.Context())
			if err == nil {
				s.AdBlock = true
				err = b.deps.DNSRepo.SaveSettings(t.Context(), s)
			}
			if err != nil {
				t.Error(err)
			}
		}, func() error {
			_, view, err := b.uc.SetDNSServers(t.Context(), DNSChange{Foreign: []string{"9.9.9.9"}, Confirmed: true})
			if err == nil && view == nil {
				t.Fatal("refused")
			}
			return err
		})
		if (err != nil) != fails {
			t.Fatalf("fails %v: %v", fails, err)
		}
		if s, _ := b.deps.DNSRepo.Settings(t.Context()); !s.AdBlock || (len(s.Foreign) == 1) == fails {
			t.Errorf("fails %v: %+v", fails, s)
		}
	}
}

func adServer(t *testing.T, b *setupBox, meanwhile func()) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		meanwhile()
		for i := range 1500 {
			_, _ = w.Write([]byte("0.0.0.0 a" + strings.Repeat("b", i%50) + "." + strings.Repeat("c", i/50+1) + ".example\n"))
		}
	}))
	t.Cleanup(srv.Close)
	b.uc.RangesClient = &http.Client{Transport: toServer{strings.TrimPrefix(srv.URL, "http://")}}
}

// The list takes a while. A change asked for in that time can still be undone, and
// that would take the switch along.
func TestSetAdBlock_NotWhileAChangeWaits(t *testing.T) {
	b, _ := newDNSBox(t)
	adServer(t, b, func() {
		if m, _ := system.ReadMarker(b.deps.Paths); m == nil {
			b.setDNS(DNSChange{Foreign: []string{"9.9.9.9"}})
		}
	})
	if err := b.uc.SetAdBlock(t.Context(), true); err == nil {
		t.Error("on in the middle of a change")
	}
	if s, _ := b.deps.DNSRepo.Settings(t.Context()); s.AdBlock {
		t.Error("stored all the same")
	}
}

// After a restore the switch is on and the list isn't there. The first download has
// to tell dnsmasq about it.
func TestRefreshAdList_TheFirstListIsUsed(t *testing.T) {
	b, _ := newDNSBox(t)
	adServer(t, b, func() {})
	if err := b.deps.DNSRepo.SaveSettings(t.Context(), &domain.DNSSettings{AdBlock: true}); err != nil {
		t.Fatal(err)
	}
	b.uc.resolverStatus = func(context.Context) system.DNSMasqStatus { return system.DNSMasqStatus{Running: true} }
	if err := whenFree(t.Context(), func() error { return b.uc.RefreshAdList(t.Context()) }); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(b.conf(), "addn-hosts="+b.uc.dnsForward().AdListPath()+"\n") {
		t.Errorf("nothing is blocked:\n%s", b.conf())
	}
}

// Two changes at once: whoever writes last has read what the other one stored.
func TestDNS_RecordsSavedAtOnceAreAllAnswered(t *testing.T) {
	b, _ := newDNSBox(t)
	var wg sync.WaitGroup
	names := []string{"a.home", "b.home", "c.home", "d.home", "e.home", "f.home"}
	for _, name := range names {
		wg.Go(func() {
			if err := whenFree(t.Context(), func() error {
				return b.uc.SaveDNSRecord(t.Context(), domain.DNSRecord{Name: name, Address: "10.77.0.20", Enabled: true})
			}); err != nil {
				t.Error(err)
			}
		})
		wg.Go(func() { b.uc.names(); b.uc.dnsForward() })
	}
	wg.Wait()
	for _, name := range names {
		if !strings.Contains(b.conf(), "host-record="+name+",") {
			t.Errorf("%s isn't answered", name)
		}
	}
}

// A page that is closed halfway must not leave "no answer" for the next one.
func TestDNSStatus_AClosedPageSaysNothingAboutTheServers(t *testing.T) {
	b, a := newDNSBox(t)
	closed, cancel := context.WithCancel(t.Context())
	var once sync.Once
	b.uc.dns.ask = func(ctx context.Context, s dnsforward.Server, mark uint32, name string) dnsforward.Reply {
		if once.Do(cancel); ctx.Err() != nil {
			return dnsforward.Reply{Code: "timeout", Addrs: []string{}}
		}
		return a.ask(ctx, s, mark, name)
	}
	_, _ = b.uc.DNSStatus(closed)
	v, err := b.uc.DNSStatus(t.Context())
	if err != nil || len(v.Foreign) == 0 || !v.Foreign[0].Up {
		t.Errorf("%+v, %v", v, err)
	}
}

// A change must not wait until every server had its four seconds.
func TestDNSStatus_NeverHoldsUpAChange(t *testing.T) {
	b, _ := newDNSBox(t)
	asking, answer := make(chan struct{}, 9), make(chan struct{})
	b.uc.dns.ask = func(context.Context, dnsforward.Server, uint32, string) dnsforward.Reply {
		asking <- struct{}{}
		<-answer
		return dnsforward.Reply{OK: true, Code: "ok"}
	}
	seen := make(chan struct{})
	go func() { _, _ = b.uc.DNSStatus(t.Context()); close(seen) }()
	<-asking
	free := make(chan struct{})
	go func() { b.uc.forgetDNSStatus(); close(free) }()
	select {
	case <-free:
	case <-time.After(2 * time.Second):
		t.Error("the change waits for the check")
	}
	close(answer)
	<-seen
	if v, _ := b.uc.lastDNSStatus(); v != nil {
		t.Error("an answer from before the change is kept")
	}
}

// One name on both cards isn't a name for each band.
func TestCurrentSetup_OneNameOnTwoCards(t *testing.T) {
	b := wifiHome(t, 4)
	for _, name := range []string{"wlan0", "wlan1"} {
		row := b.wifiRow(name)
		row.SSID, row.FollowsID = "Lamp post", 0
		if err := b.deps.WifiRepo.Save(t.Context(), &row); err != nil {
			t.Fatal(err)
		}
	}
	cur, err := b.uc.CurrentSetup(t.Context())
	if err != nil || cur.Wifi == nil || cur.Wifi.SSID != "Lamp post" || cur.Wifi.SSID5G != "" {
		t.Errorf("%+v, %v", cur.Wifi, err)
	}
}
