package usecase

import (
	"context"
	"errors"
	"fmt"
	"net/netip"
	"testing"
	"time"

	"github.com/nasnet-community/nasnet-panel-linux/internal/network/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/network/system"
)

var homeNet = []netip.Prefix{netip.MustParsePrefix("10.77.0.1/24"), netip.MustParsePrefix("10.79.0.1/24")}

func out(src string, port uint16, up, down uint64) system.CTFlow {
	return system.CTFlow{Proto: "tcp", SrcIP: src, DstIP: "203.0.113.9", SrcPort: port, DstPort: 443,
		ReplySrcIP: "203.0.113.9", OrigBytes: up, ReplyBytes: down}
}

func countsOf(flows []system.CTFlow) map[flowKey]byteCount {
	m := map[flowKey]byteCount{}
	for i := range flows {
		m[keyOf(&flows[i])] = byteCount{int64(flows[i].OrigBytes), int64(flows[i].ReplyBytes)}
	}
	return m
}

func TestFlowRates(t *testing.T) {
	before := countsOf([]system.CTFlow{
		out("10.77.0.104", 1000, 5000, 100_000),
		out("10.77.0.101", 2000, 9000, 9000),
	})
	got := flowRates(before, []system.CTFlow{
		out("10.77.0.104", 1000, 6000, 1_100_000),    // went on
		out("10.77.0.104", 1001, 100, 1000),          // new
		out("10.77.0.101", 2000, 50, 500),            // the port was used again
		out("10.77.0.1", 3000, 7_000_000, 7_000_000), // the router itself
		out("10.79.0.110", 1000, 20, 400),            // a guest
		{Proto: "tcp", SrcIP: "198.51.100.7", DstIP: "192.0.2.10", SrcPort: 5555, DstPort: 8080,
			ReplySrcIP: "10.77.0.20", OrigBytes: 300, ReplyBytes: 60_000}, // through a port forward
	}, homeNet, 2*time.Second)
	want := map[string]byteCount{
		"10.77.0.104": {rx: 1_001_000 * 4, tx: 1100 * 4},
		"10.77.0.101": {rx: 500 * 4, tx: 50 * 4},
		"10.77.0.20":  {rx: 300 * 4, tx: 60_000 * 4},
		"10.79.0.110": {rx: 400 * 4, tx: 20 * 4},
	}
	if fmt.Sprint(got) != fmt.Sprint(want) {
		t.Errorf("rates = %v, want %v", got, want)
	}
}

// growingFlows adds a megabit's worth of bytes on every reading.
type growingFlows struct {
	system.FakeFlowSource
	reads int
	err   error
}

func (g *growingFlows) Conntrack(context.Context) ([]system.CTFlow, error) {
	g.reads++
	return []system.CTFlow{out("10.77.0.104", 1000, 0, uint64(g.reads)*1_000_000)}, g.err
}

func TestDeviceRates_ReadsOnlyWhenAsked(t *testing.T) {
	src, r := &growingFlows{}, &deviceRates{}
	got, ok := r.read(context.Background(), src, homeNet)
	if !ok || got["10.77.0.104"].rx <= 0 {
		t.Fatalf("first answer = %v, %v: nothing to show yet", got, ok)
	}
	if src.reads != 2 {
		t.Fatalf("%d readings for the first answer, want 2", src.reads)
	}
	for range 5 {
		r.read(context.Background(), src, homeNet)
	}
	if src.reads != 2 {
		t.Errorf("%d readings, want everyone to share the last", src.reads)
	}
	r.at = r.at.Add(-10 * time.Second)
	r.read(context.Background(), src, homeNet)
	if src.reads != 3 {
		t.Errorf("%d readings, want one more after ten seconds", src.reads)
	}
}

func TestListDevices_SaysHowEachIsConnected(t *testing.T) {
	src := &system.FakeDeviceSource{Ageing: 300,
		FDBRows: []system.FDBEntry{
			{MAC: "b8:27:eb:aa:bb:01", Port: "enp3s0", Updated: 5},
			{MAC: "b8:27:eb:aa:bb:02", Port: "wlan0", Updated: 5},
		},
		LeaseRows: []system.Lease{
			{MAC: "b8:27:eb:aa:bb:01", IP: "10.77.0.104", Hostname: "tv"},
			{MAC: "b8:27:eb:aa:bb:02", IP: "10.77.0.101", Hostname: "laptop"},
			{MAC: "b8:27:eb:aa:bb:03", IP: "10.77.0.103", Hostname: "gone"},
		}}
	u := deviceUsecase(src, nil)
	u.IfRepo = &stubIfRepo{rows: []domain.NetworkInterface{{IfName: "enp3s0"}, {IfName: "wlan0", PhyName: "phy0"}}}
	u.Flow = &growingFlows{}
	got, err := u.ListDevices(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	by := map[string]LANDevice{}
	for _, d := range got.Devices {
		by[d.Hostname] = d
	}
	if d := by["tv"]; d.By != "cable" || d.Port != "enp3s0" || d.RxBps <= 0 || d.TxBps != 0 {
		t.Errorf("tv = %+v", d)
	}
	if d := by["laptop"]; d.By != "wifi" || d.Port != "wlan0" || d.RxBps != 0 {
		t.Errorf("laptop = %+v", d)
	}
	if d := by["gone"]; d.By != "" || d.Online {
		t.Errorf("gone = %+v", d)
	}
}

func TestListDevices_WithoutTheCountersTheListStillComes(t *testing.T) {
	u := deviceUsecase(&system.FakeDeviceSource{Ageing: 300,
		FDBRows: []system.FDBEntry{{MAC: "b8:27:eb:aa:bb:01", Port: "enp3s0", Updated: 5}}}, nil)
	u.Flow = &growingFlows{err: errors.New("operation not permitted")}
	got, err := u.ListDevices(context.Background())
	if err != nil || len(got.Devices) != 1 || got.Devices[0].By != "cable" {
		t.Errorf("devices = %+v, %v", got, err)
	}
}

func TestOverview_HomeIsSortedByTraffic(t *testing.T) {
	f := newOverviewFixture(t, flowOpts{vpnActive: true, wgFresh: true})
	f.WifiRepo = &memWifiRepo{rows: []domain.WifiConfig{{Mode: "station", SSID: "next door", Enabled: true}, {Mode: "ap", SSID: "Rahimi Home", Enabled: true}}}
	f.Devices = &system.FakeDeviceSource{Ageing: 300,
		FDBRows: []system.FDBEntry{
			{MAC: "b8:27:eb:aa:bb:01", Port: "eth5", Updated: 5},
			{MAC: "b8:27:eb:aa:bb:02", Port: "wlan0", Updated: 5},
		},
		LeaseRows: []system.Lease{
			{MAC: "b8:27:eb:aa:bb:01", IP: "10.77.0.104", Hostname: "tv"},
			{MAC: "b8:27:eb:aa:bb:02", IP: "10.77.0.101", Hostname: "laptop"},
			{MAC: "b8:27:eb:aa:bb:03", IP: "10.77.0.103", Hostname: "gone"},
		}}
	f.Flow = &growingFlows{}
	h := f.see().Home
	if h.Wired != 1 || h.Wifi != 1 || h.WifiName != "Rahimi Home" || len(h.Devices) != 2 {
		t.Fatalf("home = %+v", h)
	}
	if h.Devices[0].Name != "tv" || h.Devices[0].IP != "10.77.0.104" || h.WiredBps != h.Devices[0].RxBps || h.WifiBps != 0 {
		t.Errorf("home = %+v", h)
	}
}

// A busy home: what one look costs on top of the kernel's own list.
func BenchmarkFlowRates(b *testing.B) {
	flows := make([]system.CTFlow, 5000)
	for i := range flows {
		flows[i] = out(fmt.Sprintf("10.77.0.%d", 100+i%50), uint16(i), uint64(i), uint64(i)*10)
	}
	before := countsOf(flows)
	b.ReportAllocs()
	for b.Loop() {
		flowRates(before, flows, homeNet, 5*time.Second)
	}
}
