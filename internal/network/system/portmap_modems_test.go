package system

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"strings"
	"sync"
	"testing"
	"time"
)

// fakeModem is a whole UPnP modem: search, description and SOAP. The answers
// are copied in shape from real devices, without their addresses or serials.
type fakeModem struct {
	mu     sync.Mutex
	desc   string               // served at any GET
	lines  map[string]*fakeLine // by control path
	rows   map[string]fakeRow   // "UDP:51820"
	calls  []string
	server string
}

type fakeLine struct {
	extIP, status, uptime string
	noV2                  bool // AddAnyPortMapping is unknown here
	addFault              func(ext, lease string) int
	okStatusFault         bool // faults arrive with HTTP 200
	forgets               bool // says yes, keeps nothing
	noQuery               bool // GetSpecificPortMappingEntry is unknown here
}

type fakeRow struct{ client, port, lease string }

func (m *fakeModem) start(t *testing.T) (*portMapClient, PortMapWAN) {
	t.Helper()
	srv := httptest.NewServer(m)
	t.Cleanup(srv.Close)
	if m.rows == nil {
		m.rows = map[string]fakeRow{}
	}
	c := testClient(1, startFakeSSDP(t, srv.URL+"/gatedesc.xml"))
	c.probeWindow = 200 * time.Millisecond // it answers at once, and there are many
	return c, testWAN()
}

func (m *fakeModem) log() string {
	m.mu.Lock()
	defer m.mu.Unlock()
	return strings.Join(m.calls, " ")
}

func (m *fakeModem) row(k string) (fakeRow, bool) {
	m.mu.Lock()
	defer m.mu.Unlock()
	r, ok := m.rows[k]
	return r, ok
}

func (m *fakeModem) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if r.Method == http.MethodGet {
		fmt.Fprint(w, m.desc)
		return
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	l := m.lines[r.URL.Path]
	if l == nil {
		http.NotFound(w, r)
		return
	}
	body, _ := io.ReadAll(r.Body)
	svc, action, _ := strings.Cut(strings.Trim(r.Header.Get("SOAPAction"), `"`), "#")
	fault := func(code int) {
		if !l.okStatusFault {
			w.WriteHeader(500)
		}
		fmt.Fprintf(w, soapFault, code)
	}
	key := xmlText(body, "NewProtocol") + ":" + xmlText(body, "NewExternalPort")
	switch action {
	case "GetExternalIPAddress":
		fmt.Fprint(w, soapOK(svc, action, "<NewExternalIPAddress>"+l.extIP+"</NewExternalIPAddress>"))
	case "GetStatusInfo":
		fmt.Fprint(w, soapOK(svc, action, "<NewConnectionStatus>"+l.status+"</NewConnectionStatus>"+l.uptime))
	case "AddPortMapping", "AddAnyPortMapping":
		lease := xmlText(body, "NewLeaseDuration")
		m.calls = append(m.calls, action+"="+key+"/"+lease)
		if action == "AddAnyPortMapping" && l.noV2 {
			fault(401)
			return
		}
		if l.addFault != nil {
			if code := l.addFault(xmlText(body, "NewExternalPort"), lease); code != 0 {
				fault(code)
				return
			}
		}
		if old, taken := m.rows[key]; taken && old.client != xmlText(body, "NewInternalClient") {
			fault(718)
			return
		}
		if !l.forgets {
			m.rows[key] = fakeRow{xmlText(body, "NewInternalClient"), xmlText(body, "NewInternalPort"), lease}
		}
		fmt.Fprint(w, soapOK(svc, action, "<NewReservedPort>"+xmlText(body, "NewExternalPort")+"</NewReservedPort>"))
	case "DeletePortMapping":
		m.calls = append(m.calls, "Delete="+key)
		if _, ok := m.rows[key]; !ok {
			fault(714)
			return
		}
		delete(m.rows, key)
		fmt.Fprint(w, soapOK(svc, action, ""))
	case "GetSpecificPortMappingEntry":
		row, ok := m.rows[key]
		switch {
		case l.noQuery:
			fault(401)
		case !ok:
			fault(714)
		default:
			fmt.Fprint(w, soapOK(svc, action, "<NewInternalPort>"+row.port+"</NewInternalPort><NewInternalClient>"+
				row.client+"</NewInternalClient><NewEnabled>1</NewEnabled><NewPortMappingDescription>game"+
				"</NewPortMappingDescription><NewLeaseDuration>"+row.lease+"</NewLeaseDuration>"))
		}
	default:
		fault(401)
	}
}

func liveLine() *fakeLine {
	return &fakeLine{extIP: "203.0.113.7", status: "Connected", uptime: "<NewUptime>4242</NewUptime>"}
}

func igdDesc(head string, services ...[2]string) string {
	var b strings.Builder
	b.WriteString(`<root xmlns="urn:schemas-upnp-org:device-1-0">` + head + "<serviceList>")
	for _, s := range services {
		b.WriteString("<service><serviceType>" + s[0] + "</serviceType><controlURL>" + s[1] + "</controlURL></service>")
	}
	b.WriteString("</serviceList></device></root>")
	return b.String()
}

const (
	ipV1  = "urn:schemas-upnp-org:service:WANIPConnection:1"
	ipV2  = "urn:schemas-upnp-org:service:WANIPConnection:2"
	pppV1 = "urn:schemas-upnp-org:service:WANPPPConnection:1"
)

func probeModem(t *testing.T, m *fakeModem) (*portMapClient, PortMapWAN, PortMapProbe) {
	t.Helper()
	c, wan := m.start(t)
	p, err := c.Probe(context.Background(), wan)
	if err != nil {
		t.Fatal(err)
	}
	return c, wan, p
}

// What the modem's description and status can look like, and the service that
// has to come out of it.
func TestProbeRealModems(t *testing.T) {
	dead := &fakeLine{extIP: "0.0.0.0", status: "PendingDisconnect", uptime: "<NewUptime>0</NewUptime>"}
	for _, tc := range []struct {
		name  string
		modem *fakeModem
		svc   string // control path and type of the chosen service
		ip    string
		model string
		noIP  bool
		line  string
		epoch uint32
	}{
		{
			name: "older Huawei: only dslforum names, PPP",
			modem: &fakeModem{
				desc: `<root xmlns="urn:dslforum-org:device-1-0"><device><manufacturer>Huawei Technologies Co., Ltd.</manufacturer>` +
					`<modelName>HG531 V1</modelName><serviceList><service><serviceType>urn:dslforum-org:service:WANPPPConnection:1</serviceType>` +
					`<controlURL>/ctrlt/WANPPPConnection_1</controlURL></service></serviceList></device></root>`,
				lines: map[string]*fakeLine{"/ctrlt/WANPPPConnection_1": liveLine()},
			},
			svc: "/ctrlt/WANPPPConnection_1 urn:dslforum-org:service:WANPPPConnection:1", ip: "203.0.113.7",
			model: "Huawei Technologies Co., Ltd. HG531 V1", line: PortMapLineUp, epoch: 4242,
		},
		{
			name: "Huawei with several WANs: the first one is dead",
			modem: &fakeModem{
				desc:  igdDesc("<device>", [2]string{pppV1, "/ctrlu/WANPPPConnection_1"}, [2]string{pppV1, "/ctrlu/WANPPPConnection_3"}),
				lines: map[string]*fakeLine{"/ctrlu/WANPPPConnection_1": dead, "/ctrlu/WANPPPConnection_3": liveLine()},
			},
			svc: "/ctrlu/WANPPPConnection_3 " + pppV1, ip: "203.0.113.7", line: PortMapLineUp, epoch: 4242,
		},
		{
			name: "management line with a private address next to the internet one",
			modem: &fakeModem{
				desc:  igdDesc("<device>", [2]string{ipV1, "/ip"}, [2]string{pppV1, "/ppp"}),
				lines: map[string]*fakeLine{"/ip": {extIP: "10.20.0.9", status: "Connected"}, "/ppp": liveLine()},
			},
			svc: "/ppp " + pppV1, ip: "203.0.113.7", line: PortMapLineUp, epoch: 4242,
		},
		{
			name: "says disconnected and works, and it is the only service",
			modem: &fakeModem{
				desc:  igdDesc("<device>", [2]string{ipV1, "/ip"}),
				lines: map[string]*fakeLine{"/ip": {extIP: "203.0.113.7", status: "Disconnected"}},
			},
			svc: "/ip " + ipV1, ip: "203.0.113.7", line: PortMapLineDown,
		},
		{
			name: "miniupnpd behind carrier NAT: an empty address",
			modem: &fakeModem{
				desc:  igdDesc("<device><friendlyName>Home router</friendlyName>", [2]string{ipV1, "/ip"}),
				lines: map[string]*fakeLine{"/ip": {status: "Connected", uptime: "<NewUptime>9</NewUptime>"}},
			},
			svc: "/ip " + ipV1, noIP: true, model: "Home router", line: PortMapLineUp, epoch: 9,
		},
		{
			name: "NewUpTime instead of NewUptime, relative control URL, stray ampersand, charset we do not know",
			modem: &fakeModem{
				desc: `<?xml version="1.0" encoding="gb2312"?>` + igdDesc("<device><manufacturer>A&B \xc4\xe3</manufacturer><modelName>R1</modelName>",
					[2]string{ipV1, "ipc?WANIPConnection"}),
				lines: map[string]*fakeLine{"/ipc": {extIP: "203.0.113.7", status: "Up", uptime: "<NewUpTime>77</NewUpTime>"}},
			},
			svc: "/ipc?WANIPConnection " + ipV1, ip: "203.0.113.7", model: "A&B ?? R1", line: PortMapLineUp, epoch: 77,
		},
		{
			name: "description cut short after the service",
			modem: &fakeModem{
				desc:  strings.TrimSuffix(igdDesc("<device>", [2]string{ipV1, "/ip"}), "</serviceList></device></root>"),
				lines: map[string]*fakeLine{"/ip": liveLine()},
			},
			svc: "/ip " + ipV1, ip: "203.0.113.7", line: PortMapLineUp, epoch: 4242,
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			_, _, p := probeModem(t, tc.modem)
			_, path, _ := strings.Cut(strings.TrimPrefix(p.UPnPService.ControlURL, "http://"), "/")
			ip := ""
			if p.ExternalIP.IsValid() {
				ip = p.ExternalIP.String()
			}
			if got := "/" + path + " " + p.UPnPService.ServiceType; !p.UPnP || got != tc.svc || ip != tc.ip {
				t.Fatalf("service %q address %q, want %q %q", got, ip, tc.svc, tc.ip)
			}
			if p.NoOutsideIP != tc.noIP || p.Line != tc.line || p.Epoch.Secs != tc.epoch {
				t.Fatalf("noIP %v line %q epoch %d", p.NoOutsideIP, p.Line, p.Epoch.Secs)
			}
			if tc.model != "" && p.Model != tc.model {
				t.Fatalf("model %q, want %q", p.Model, tc.model)
			}
		})
	}
}

func TestURLBaseMovesRelativeControlURLs(t *testing.T) {
	m := &fakeModem{lines: map[string]*fakeLine{"/ctl/ip": liveLine()}}
	srv := httptest.NewServer(m)
	t.Cleanup(srv.Close)
	desc := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		fmt.Fprint(w, igdDesc("<URLBase>"+srv.URL+"/ctl/</URLBase><device>", [2]string{ipV1, "ip"}))
	}))
	t.Cleanup(desc.Close)
	c := testClient(1, startFakeSSDP(t, desc.URL+"/d.xml"))
	p, err := c.Probe(context.Background(), testWAN())
	if err != nil || p.UPnPService.ControlURL != srv.URL+"/ctl/ip" || !p.ExternalIP.IsValid() {
		t.Fatalf("probe %+v err %v", p, err)
	}
}

func TestSearchAnsweredWithoutAService(t *testing.T) {
	_, _, p := probeModem(t, &fakeModem{desc: igdDesc("<device>", [2]string{"urn:x:service:Layer3Forwarding:1", "/l3"})})
	if p.Any() || !p.Heard {
		t.Fatalf("probe: %+v", p)
	}
}

func TestMapRealModems(t *testing.T) {
	forever := func(code int) func(string, string) int {
		return func(_, lease string) int {
			if lease != "0" {
				return code
			}
			return 0
		}
	}
	other := map[string]fakeRow{"UDP:51820": {"192.168.1.77", "51820", "0"}}
	self := testWAN().SelfIP.String()
	for _, tc := range []struct {
		name      string
		svc       string
		line      fakeLine
		rows      map[string]fakeRow
		req       PortMapRequest
		err       error
		moved     bool // a different outside port is fine
		permanent bool
		listing   string
		calls     string
	}{
		{name: "plain", svc: ipV1, listing: PortMapListed, calls: "AddPortMapping=UDP:51820/7200"},
		{name: "MikroTik: 725", svc: ipV1, line: fakeLine{addFault: forever(725)}, permanent: true, listing: PortMapListed,
			calls: "AddPortMapping=UDP:51820/7200 AddPortMapping=UDP:51820/0"},
		{name: "ARRIS: 402 for any lease, and faults with HTTP 200", svc: ipV1,
			line: fakeLine{addFault: forever(402), okStatusFault: true}, permanent: true, listing: PortMapListed,
			calls: "AddPortMapping=UDP:51820/7200 AddPortMapping=UDP:51820/0"},
		{name: "a trial never asks forever", svc: ipV1, line: fakeLine{addFault: forever(725)},
			req: PortMapRequest{NoPermanent: true, Exact: true}, err: ErrPortMapPermanentOnly, calls: "AddPortMapping=UDP:51820/7200"},
		{name: "v2 in name only", svc: ipV2, line: fakeLine{noV2: true}, listing: PortMapListed,
			calls: "AddAnyPortMapping=UDP:51820/7200 AddPortMapping=UDP:51820/7200"},
		{name: "taken by another device", svc: ipV1, rows: other, moved: true, listing: PortMapListed},
		{name: "taken, and only that port will do", svc: ipV1, rows: other, req: PortMapRequest{Exact: true},
			err: ErrPortMapTaken, calls: "AddPortMapping=UDP:51820/7200"},
		{name: "ZTE: 718 for our own row after a restart", svc: ipV1,
			rows: map[string]fakeRow{"UDP:51820": {self, "51820", "0"}},
			line: fakeLine{addFault: onceFault(718)}, listing: PortMapListed,
			calls: "AddPortMapping=UDP:51820/7200 Delete=UDP:51820 AddPortMapping=UDP:51820/7200"},
		{name: "not allowed", svc: ipV1, line: fakeLine{addFault: func(string, string) int { return 606 }},
			err: ErrPortMapDenied, calls: "AddPortMapping=UDP:51820/7200"},
		{name: "both ports must match", svc: ipV1, req: PortMapRequest{ExternalHint: 443}, listing: PortMapListed,
			line: fakeLine{addFault: func(ext, _ string) int {
				if ext != "51820" {
					return 724
				}
				return 0
			}}, calls: "AddPortMapping=UDP:443/7200 AddPortMapping=UDP:51820/7200"},
		{name: "says yes and forwards nothing", svc: ipV1, line: fakeLine{forgets: true}, listing: PortMapMissing,
			calls: "AddPortMapping=UDP:51820/7200"},
		{name: "cannot be asked", svc: ipV1, line: fakeLine{noQuery: true}, calls: "AddPortMapping=UDP:51820/7200"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			line := tc.line
			line.extIP, line.status = "203.0.113.7", "Connected"
			m := &fakeModem{desc: igdDesc("<device>", [2]string{tc.svc, "/ctl"}), lines: map[string]*fakeLine{"/ctl": &line}, rows: tc.rows}
			c, wan, p := probeModem(t, m)
			req := tc.req
			req.Proto, req.InternalPort, req.Lifetime = "udp", 51820, 2*time.Hour
			lease, err := c.Map(context.Background(), wan, p, req)
			if !errors.Is(err, tc.err) {
				t.Fatalf("err %v, want %v", err, tc.err)
			}
			if tc.calls != "" && m.log() != tc.calls {
				t.Fatalf("calls %s\nwant  %s", m.log(), tc.calls)
			}
			if tc.rows != nil && tc.rows["UDP:51820"].client != self {
				if r, _ := m.row("UDP:51820"); r.client != "192.168.1.77" {
					t.Fatalf("another device's forward was touched: %+v", r)
				}
			}
			if err != nil {
				return
			}
			if (lease.External.Port() != 51820) != tc.moved || lease.Permanent != tc.permanent || lease.Listing != tc.listing {
				t.Fatalf("lease: %+v", lease)
			}
		})
	}
}

func onceFault(code int) func(string, string) int {
	done := false
	return func(string, string) int {
		if done {
			return 0
		}
		done = true
		return code
	}
}

func TestPermanentRowIsLookedAtNotWrittenAgain(t *testing.T) {
	m := &fakeModem{desc: igdDesc("<device>", [2]string{ipV1, "/ctl"}), lines: map[string]*fakeLine{"/ctl": liveLine()},
		rows: map[string]fakeRow{"UDP:51820": {testWAN().SelfIP.String(), "51820", "0"}}}
	c, wan, p := probeModem(t, m)
	lease, err := c.Map(context.Background(), wan, p, PortMapRequest{Proto: "udp", InternalPort: 51820, Renewal: true, Permanent: true})
	if err != nil || !lease.Permanent || m.log() != "" {
		t.Fatalf("lease %+v err %v calls %q", lease, err, m.log())
	}
}

// A NAT-PMP box answers our PCP question with its own version and result 1.
// That is not a refusal and not PCP.
func TestNATPMPOnlyBoxAnsweringPCP(t *testing.T) {
	for _, pkt := range [][]byte{{0, 0x80, 0, 1, 0, 0, 0, 9}, {0, 0x80, 0, 1, 0, 0, 0, 9, 0, 0, 0, 0}} {
		var p PortMapProbe
		p.notePXP(pkt)
		if p.Any() || p.Denied {
			t.Fatalf("probe: %+v", p)
		}
	}
}

func TestNATPMPWithoutAnAddress(t *testing.T) {
	for name, set := range map[string]func(*fakePXP){
		"result 3": func(f *fakePXP) { f.pmpResult = 3 },
		"0.0.0.0":  func(f *fakePXP) { f.extIP = [4]byte{} },
	} {
		pxp := startFakePXP(t)
		pxp.set(set)
		c := testClient(pxp.port(), 1)
		p, err := c.Probe(context.Background(), testWAN())
		if err != nil || !p.PMP || !p.NoOutsideIP || p.ExternalIP.IsValid() {
			t.Fatalf("%s: probe %+v err %v", name, p, err)
		}
		if _, err := c.Map(context.Background(), testWAN(), p, PortMapRequest{Proto: "udp", InternalPort: 1}); !errors.Is(err, ErrPortMapNoOutsideIP) {
			t.Fatalf("%s: %v", name, err)
		}
	}
}

// Late answers and announcements arrive on the same port as the one we want.
func TestStrayAnswersAreSkipped(t *testing.T) {
	conn, err := net.ListenUDP("udp4", &net.UDPAddr{IP: net.IPv4(127, 0, 0, 1)})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { conn.Close() })
	go func() {
		buf := make([]byte, 100)
		for {
			_, from, err := conn.ReadFromUDP(buf)
			if err != nil {
				return
			}
			reply := pmpMapRequest("udp", 51820, 51820, 3600)
			good := append([]byte{0, 0x81, 0, 0, 0, 0, 0, 9}, reply[4:]...)
			wrong := append([]byte(nil), good...)
			wrong[9]++ // another inside port
			conn.WriteToUDP([]byte{0, 0x80, 0, 0, 0, 0, 0, 9, 203, 0, 113, 7}, from)
			conn.WriteToUDP(wrong, from)
			conn.WriteToUDP(good, from)
		}
	}()
	c := testClient(conn.LocalAddr().(*net.UDPAddr).Port, 1)
	lease, err := c.Map(context.Background(), testWAN(), PortMapProbe{PMP: true, ExternalIP: netip.MustParseAddr("203.0.113.7")},
		PortMapRequest{Proto: "udp", InternalPort: 51820})
	if err != nil || lease.External.Port() != 51820 {
		t.Fatalf("lease %+v err %v", lease, err)
	}
}

func TestGrantOfNothingIsNoGrant(t *testing.T) {
	pxp := startFakePXP(t)
	pxp.set(func(f *fakePXP) { f.grant = func(uint16) uint16 { return 0 } })
	c := testClient(pxp.port(), 1)
	if l, err := c.Map(context.Background(), testWAN(), PortMapProbe{PMP: true}, PortMapRequest{Proto: "udp", InternalPort: 5}); err == nil {
		t.Fatalf("port 0 accepted: %+v", l)
	}
}

func TestSSDPWithoutTheClosingBlankLine(t *testing.T) {
	r, ok := parseSSDPResponse([]byte("HTTP/1.1 200 OK\nLocation:http://192.168.1.1:49652/49652gatedesc.xml\nbroken line\nST: " + stIGD))
	if !ok || r.Location != "http://192.168.1.1:49652/49652gatedesc.xml" || r.ST != stIGD {
		t.Fatalf("%+v %v", r, ok)
	}
}

func TestUPnPUptimeIsNotARealEpoch(t *testing.T) {
	now := time.Now()
	at := func(secs uint32, src string, after time.Duration) PortMapEpoch {
		return PortMapEpoch{Secs: secs, At: now.Add(after), Source: src}
	}
	base := at(4242, epochUPnP, 0)
	if base.Rebooted(at(4242, epochUPnP, time.Hour)) {
		t.Fatal("a frozen counter is not a reboot")
	}
	if !base.Rebooted(at(30, epochUPnP, time.Hour)) {
		t.Fatal("a counter that went back is")
	}
	if at(90000, "", 0).Rebooted(at(30, epochUPnP, time.Hour)) {
		t.Fatal("two different counters were compared")
	}
}

func TestPortMapDescription(t *testing.T) {
	for in, want := range map[string]string{
		"nasnet:wg": "nasnet:wg", "": "nasnet", "nasnet:بازی": "nasnet", "a<b>&c": "abc",
		strings.Repeat("x", 90): strings.Repeat("x", 40),
	} {
		if got := portMapDescription(in); got != want {
			t.Fatalf("%q -> %q, want %q", in, got, want)
		}
	}
}

func TestReservedRangesAreNotPublic(t *testing.T) {
	for _, a := range []string{"0.1.2.3", "100.64.0.1", "192.0.0.8", "198.18.0.1", "198.19.255.1", "224.0.0.1", "240.0.0.1", "255.255.255.255"} {
		if PublicV4(netip.MustParseAddr(a)) {
			t.Fatalf("%s counted as public", a)
		}
	}
	if !PublicV4(netip.MustParseAddr("100.128.0.1")) || PublicV4(netip.Addr{}) {
		t.Fatal("range edges")
	}
}
