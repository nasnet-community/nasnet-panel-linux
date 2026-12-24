package system

import (
	"context"
	"crypto/rand"
	"encoding/binary"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"os"
	"sync"
	"syscall"
	"time"
)

type dialControl func(network, address string, c syscall.RawConn) error

// portMapClient is stateless about mappings: the caller keeps the probe and the
// leases. One instance serves every WAN — the WAN arrives as an argument.
type portMapClient struct {
	// control binds a socket to the WAN and stamps the kill-switch mark; nil
	// leaves sockets unbound (tests, non-Linux).
	control func(ifName string, mark uint32) dialControl

	pxpPort  int
	ssdpPort int
	// localPort is where answers land. RFC 6886's own client port, so a
	// buggy router replying from an ephemeral source still reaches us through
	// an armed input firewall. Zero, or a taken port, falls back to ephemeral.
	localPort   int
	probeWindow time.Duration
	opTimeout   time.Duration

	// One HTTP client per uplink: a Transport is expensive to build and safe
	// to share, and the binding only varies by interface and address.
	mu      sync.Mutex
	clients map[string]boundClient
}

type boundClient struct {
	self netip.Addr
	mark uint32
	http *http.Client
}

func newPortMapClient(control func(string, uint32) dialControl) *portMapClient {
	return &portMapClient{
		control:   control,
		pxpPort:   5351,
		ssdpPort:  1900,
		localPort: PortMapLocalPort,
		// Longer than the one second we allow a modem to wait (MX).
		probeWindow: 1800 * time.Millisecond,
		opTimeout:   3 * time.Second,
		clients:     map[string]boundClient{},
	}
}

// listen binds to the uplink's own address. PCP and most routers compare the
// sender with the address the forward points at, and it keeps the gateway's
// multicast announcements out of our answers.
func (c *portMapClient) listen(ctx context.Context, wan PortMapWAN) (net.PacketConn, error) {
	var lc net.ListenConfig
	if c.control != nil {
		lc.Control = c.control(wan.IfName, wan.mark())
	}
	host := ""
	if wan.SelfIP.Is4() {
		host = wan.SelfIP.String()
	}
	if c.localPort > 0 {
		conn, err := lc.ListenPacket(ctx, "udp4", fmt.Sprintf("%s:%d", host, c.localPort))
		if err == nil {
			return conn, nil
		}
		// Something else holds it. An ephemeral port still works for every
		// router that answers from the port it was asked on.
	}
	return lc.ListenPacket(ctx, "udp4", host+":0")
}

// httpClient dials description and SOAP fetches through the same binding as
// the UDP side, and never follows a redirect off the gateway.
func (c *portMapClient) httpClient(wan PortMapWAN) *http.Client {
	c.mu.Lock()
	defer c.mu.Unlock()
	if cl, ok := c.clients[wan.IfName]; ok && cl.self == wan.SelfIP && cl.mark == wan.mark() {
		return cl.http
	}
	d := &net.Dialer{Timeout: 2 * time.Second}
	if wan.SelfIP.Is4() {
		d.LocalAddr = net.TCPAddrFromAddrPort(netip.AddrPortFrom(wan.SelfIP, 0))
	}
	if c.control != nil {
		d.Control = c.control(wan.IfName, wan.mark())
	}
	cl := &http.Client{
		Timeout: c.opTimeout,
		CheckRedirect: func(*http.Request, []*http.Request) error {
			return http.ErrUseLastResponse
		},
		Transport: &http.Transport{DialContext: d.DialContext, DisableKeepAlives: true, DisableCompression: true},
	}
	c.clients[wan.IfName] = boundClient{self: wan.SelfIP, mark: wan.mark(), http: cl}
	return cl
}

func udpSource(a net.Addr) (netip.Addr, int) {
	ua, ok := a.(*net.UDPAddr)
	if !ok {
		return netip.Addr{}, 0
	}
	ap := ua.AddrPort()
	return ap.Addr().Unmap(), int(ap.Port())
}

func (c *portMapClient) Probe(ctx context.Context, wan PortMapWAN) (PortMapProbe, error) {
	if !wan.Gateway.Is4() {
		return PortMapProbe{}, fmt.Errorf("port mapping is IPv4 only (gateway %q)", wan.Gateway)
	}
	if !wan.SelfIP.Is4() {
		return PortMapProbe{}, fmt.Errorf("uplink %s has no IPv4 address yet", wan.IfName)
	}
	conn, err := c.listen(ctx, wan)
	if err != nil {
		return PortMapProbe{}, fmt.Errorf("portmap probe socket: %w", err)
	}
	defer conn.Close()
	// A cancelled caller must not sit out the window.
	stop := context.AfterFunc(ctx, func() { _ = conn.SetReadDeadline(time.Now()) })
	defer stop()

	probe := PortMapProbe{SeenAt: time.Now()}
	c.askProbe(conn, wan)
	deadline := time.Now().Add(c.probeWindow)
	// UDP gets lost on Wi-Fi. Asking twice is cheaper than a wrong "nothing there".
	again := time.Now().Add(c.probeWindow / 4)

	var ssdps []ssdpResponse
	seenLoc := map[string]bool{}
	buf := make([]byte, 4096)
	for {
		until := deadline
		if !again.IsZero() && again.Before(deadline) {
			until = again
		}
		_ = conn.SetReadDeadline(until)
		if ctx.Err() != nil {
			break
		}
		n, from, err := conn.ReadFrom(buf)
		if err != nil {
			if !again.IsZero() && errors.Is(err, os.ErrDeadlineExceeded) && time.Now().Before(deadline) {
				again = time.Time{}
				c.askProbe(conn, wan)
				continue
			}
			break // a silent gateway is the normal case
		}
		pkt := buf[:n]
		fromIP, fromPort := udpSource(from)
		if fromPort == c.pxpPort {
			if fromIP == wan.Gateway {
				probe.notePXP(pkt)
			}
		} else if r, ok := parseSSDPResponse(pkt); ok {
			// Any source port: buggy routers answer from an ephemeral one. But
			// a LAN full of TVs and media servers answers ssdp:all too, so only
			// a gateway or a self-declared IGD is worth a description fetch.
			r.FromGateway = fromIP == wan.Gateway
			loc := repointToGateway(r.Location, wan.Gateway)
			if (r.FromGateway || r.LooksLikeIGD()) && !seenLoc[loc] && len(ssdps) < 10 {
				seenLoc[loc] = true
				ssdps = append(ssdps, r)
				// NAT-PMP and PCP answer in milliseconds, a second IGD a bit
				// later. No reason to sit out the whole window.
				deadline = sooner(deadline, 700*time.Millisecond)
			}
		}
		if probe.PMP && probe.PCP && len(ssdps) > 0 {
			deadline = sooner(deadline, 100*time.Millisecond)
		}
	}

	if len(ssdps) > 0 && ctx.Err() == nil {
		c.resolveUPnP(ctx, wan, ssdps, &probe)
	}
	if probe.ExternalIP.IsValid() {
		probe.NoOutsideIP = false // one protocol hid it, another did not
	}
	return probe, nil
}

func sooner(deadline time.Time, in time.Duration) time.Time {
	if t := time.Now().Add(in); t.Before(deadline) {
		return t
	}
	return deadline
}

// askProbe sends every question at once.
func (c *portMapClient) askProbe(conn net.PacketConn, wan PortMapWAN) {
	gw := wan.Gateway.As4()
	pxpAddr := &net.UDPAddr{IP: gw[:], Port: c.pxpPort}
	_, _ = conn.WriteTo(pmpExternalAddrRequest(), pxpAddr)
	_, _ = conn.WriteTo(pcpAnnounceRequest(wan.SelfIP), pxpAddr)
	// Unicast first: it primes stateful host firewalls for the answers.
	to := []*net.UDPAddr{{IP: gw[:], Port: c.ssdpPort}}
	if !wan.Gateway.IsLoopback() {
		if mc, err := net.ResolveUDPAddr("udp4", ssdpMulticast); err == nil {
			to = append(to, mc)
		}
	}
	for _, dst := range to {
		for _, st := range ssdpSearches {
			_, _ = conn.WriteTo(ssdpSearchPacket(st), dst)
		}
	}
}

// notePXP folds one NAT-PMP or PCP answer into the probe.
func (p *PortMapProbe) notePXP(pkt []byte) {
	if r, ok := parsePMPResponse(pkt); ok && r.Op == 0x80|pmpOpExternalAddr {
		switch r.Result {
		case pmpResultOK, pmpResultNetworkFailure:
			p.PMP = true
			p.Epoch = PortMapEpoch{Secs: r.Epoch, At: time.Now()}
			// Result 3 is "I have no address": no lease yet, or a private one
			// miniupnpd will not name.
			if r.Result == pmpResultOK && !r.ExternalIP.IsUnspecified() {
				p.ExternalIP = r.ExternalIP
			} else {
				p.NoOutsideIP = true
			}
		case pmpResultNotAuthorized:
			p.Denied = true
		}
		return
	}
	if r, ok := parsePCPResponse(pkt); ok && r.Opcode == pcpOpAnnounce {
		switch r.Result {
		case pcpResultOK:
			p.PCP = true
			if !p.Epoch.Known() {
				p.Epoch = PortMapEpoch{Secs: r.Epoch, At: time.Now()}
			}
		case pcpResultNotAuthorized:
			p.Denied = true
		}
	}
}

// repointToGateway forces a URL's host to the gateway, keeping its port.
// Locations float on some routers, and the kill switch only exempts the
// gateway address.
func repointToGateway(raw string, gateway netip.Addr) string {
	u, err := url.Parse(raw)
	if err != nil || !gateway.IsValid() {
		return raw
	}
	port := u.Port()
	if port == "" {
		port = "80"
	}
	u.Host = net.JoinHostPort(gateway.String(), port)
	return u.String()
}

const defaultLeaseSecs = 7200 // RFC 6886's recommendation; PCP and UPnP reuse it

func wantExternal(req PortMapRequest) uint16 {
	if req.ExternalHint != 0 {
		return req.ExternalHint
	}
	return req.InternalPort
}

func leaseSecs(req PortMapRequest) uint32 {
	if req.Lifetime <= 0 {
		return defaultLeaseSecs
	}
	return uint32(req.Lifetime / time.Second)
}

func leaseTimes(grantedSecs uint32) (goodUntil, renewAfter time.Time) {
	now := time.Now()
	d := time.Duration(grantedSecs) * time.Second
	return now.Add(d), now.Add(d / 2)
}

// Map asks for one mapping, trying each protocol the probe found in the
// preference order. A gateway that answers NAT-PMP but refuses to map may
// still run a working UPnP IGD, so one protocol's no is not the answer.
func (c *portMapClient) Map(ctx context.Context, wan PortMapWAN, probe PortMapProbe, req PortMapRequest) (PortMapLease, error) {
	if probe.NoOutsideIP {
		return PortMapLease{}, ErrPortMapNoOutsideIP
	}
	attempts := []struct {
		ok bool
		do func() (PortMapLease, error)
	}{
		{probe.PMP, func() (PortMapLease, error) { return c.pmpMap(ctx, wan, probe, req) }},
		{probe.PCP, func() (PortMapLease, error) { return c.pcpMap(ctx, wan, req) }},
		{probe.UPnP, func() (PortMapLease, error) { return c.upnpMap(ctx, wan, probe, req) }},
	}
	var firstErr error
	for _, a := range attempts {
		if !a.ok {
			continue
		}
		lease, err := a.do()
		if err == nil {
			if lease.Method != "upnp" && probe.UPnP {
				c.confirm(ctx, wan, probe, &lease)
			}
			return lease, nil
		}
		if firstErr == nil {
			firstErr = err
		}
		if ctx.Err() != nil {
			return PortMapLease{}, ctx.Err()
		}
	}
	if firstErr != nil {
		return PortMapLease{}, firstErr
	}
	return PortMapLease{}, ErrPortMapNoService
}

func (c *portMapClient) Unmap(ctx context.Context, wan PortMapWAN, lease PortMapLease) error {
	switch lease.Method {
	case "natpmp":
		// Lifetime 0 with external 0 destroys the mapping.
		r, err := c.askPMP(ctx, wan, pmpMapRequest(lease.Proto, lease.InternalPort, 0, 0), 2)
		if err == nil && r.Result != pmpResultOK {
			err = fmt.Errorf("nat-pmp delete: result %d", r.Result)
		}
		return err
	case "pcp":
		r, err := c.askPCP(ctx, wan, lease.Nonce,
			pcpMapRequest(wan.SelfIP, lease.Nonce, lease.Proto, lease.InternalPort, 0, 0), 2)
		if err == nil && r.Result != pcpResultOK {
			err = fmt.Errorf("pcp delete: result %d", r.Result)
		}
		return err
	case "upnp":
		return c.upnpDelete(ctx, wan, lease.ControlURL, lease.ServiceType, lease.Proto, lease.External.Port())
	}
	return nil
}

// Outside asks for the address again. PCP alone has no such question; its
// renewals carry the answer.
func (c *portMapClient) Outside(ctx context.Context, wan PortMapWAN, probe PortMapProbe) (netip.Addr, PortMapEpoch, error) {
	err := ErrPortMapNoService
	if probe.PMP {
		var ip netip.Addr
		var epoch PortMapEpoch
		if ip, epoch, err = c.pmpExternal(ctx, wan); err == nil {
			return ip, epoch, nil
		}
	}
	if probe.UPnPService.ControlURL != "" {
		ip, err := c.upnpExternalIP(ctx, wan, probe.UPnPService)
		return ip, PortMapEpoch{}, err
	}
	return netip.Addr{}, PortMapEpoch{}, err
}

const pxpFirstWait = 300 * time.Millisecond

// askPXP sends payload to gateway:5351 up to tries times, waiting twice as long
// each time, and returns the first packet from the gateway that is an answer to
// it. A late answer to an earlier question is not.
func (c *portMapClient) askPXP(ctx context.Context, wan PortMapWAN, payload []byte, tries int, mine func([]byte) bool) error {
	if !wan.Gateway.Is4() {
		return ErrPortMapNoService // As4 below would panic
	}
	conn, err := c.listen(ctx, wan)
	if err != nil {
		return fmt.Errorf("portmap socket: %w", err)
	}
	defer conn.Close()
	stop := context.AfterFunc(ctx, func() { _ = conn.SetReadDeadline(time.Now()) })
	defer stop()
	gw := wan.Gateway.As4()
	dst := &net.UDPAddr{IP: gw[:], Port: c.pxpPort}
	buf := make([]byte, 1500)
	for i := 0; i < tries; i++ {
		if _, err := conn.WriteTo(payload, dst); err != nil {
			return fmt.Errorf("portmap send: %w", err)
		}
		_ = conn.SetReadDeadline(time.Now().Add(pxpFirstWait << i))
		for ctx.Err() == nil {
			n, from, err := conn.ReadFrom(buf)
			if err != nil {
				break // retry
			}
			if ip, port := udpSource(from); ip == wan.Gateway && port == c.pxpPort && mine(buf[:n]) {
				return nil
			}
		}
		if ctx.Err() != nil {
			return ctx.Err()
		}
	}
	return ErrPortMapNoService
}

func (c *portMapClient) askPMP(ctx context.Context, wan PortMapWAN, payload []byte, tries int) (r pmpResponse, err error) {
	err = c.askPXP(ctx, wan, payload, tries, func(b []byte) bool {
		got, ok := parsePMPResponse(b)
		if !ok || got.Op != 0x80|payload[1] {
			return false
		}
		if payload[1] != pmpOpExternalAddr && got.InternalPort != binary.BigEndian.Uint16(payload[4:]) {
			return false
		}
		r = got
		return true
	})
	return r, err
}

func (c *portMapClient) askPCP(ctx context.Context, wan PortMapWAN, nonce [12]byte, payload []byte, tries int) (r pcpResponse, err error) {
	err = c.askPXP(ctx, wan, payload, tries, func(b []byte) bool {
		got, ok := parsePCPResponse(b)
		// A reply carrying someone else's nonce is not ours.
		if !ok || got.Opcode != pcpOpMap || got.Nonce != nonce {
			return false
		}
		r = got
		return true
	})
	return r, err
}

func (c *portMapClient) pmpExternal(ctx context.Context, wan PortMapWAN) (netip.Addr, PortMapEpoch, error) {
	r, err := c.askPMP(ctx, wan, pmpExternalAddrRequest(), 3)
	switch {
	case err != nil:
	case r.Result == pmpResultNotAuthorized:
		err = fmt.Errorf("nat-pmp external address: %w", ErrPortMapDenied)
	case r.Result == pmpResultNetworkFailure || r.Result == pmpResultOK && r.ExternalIP.IsUnspecified():
		err = ErrPortMapNoOutsideIP
	case r.Result != pmpResultOK:
		err = fmt.Errorf("nat-pmp external address: result %d", r.Result)
	}
	if err != nil {
		return netip.Addr{}, PortMapEpoch{}, err
	}
	return r.ExternalIP, PortMapEpoch{Secs: r.Epoch, At: time.Now()}, nil
}

func (c *portMapClient) pmpMap(ctx context.Context, wan PortMapWAN, probe PortMapProbe, req PortMapRequest) (PortMapLease, error) {
	// The probe already asked for the address: same answer, one round trip less.
	extIP := probe.ExternalIP
	if !extIP.IsValid() {
		var err error
		if extIP, _, err = c.pmpExternal(ctx, wan); err != nil {
			return PortMapLease{}, err
		}
	}
	m, err := c.askPMP(ctx, wan,
		pmpMapRequest(req.Proto, req.InternalPort, wantExternal(req), leaseSecs(req)), 3)
	if err != nil {
		return PortMapLease{}, err
	}
	switch m.Result {
	case pmpResultOK:
	case pmpResultNotAuthorized:
		return PortMapLease{}, fmt.Errorf("nat-pmp map: %w", ErrPortMapDenied)
	default:
		return PortMapLease{}, fmt.Errorf("nat-pmp map: result %d", m.Result)
	}
	good, renew := leaseTimes(m.Lifetime)
	return c.checkGrant(ctx, wan, req, m.Lifetime, PortMapLease{
		Proto: req.Proto, InternalPort: req.InternalPort,
		External: netip.AddrPortFrom(extIP, m.ExternalPort),
		Method:   "natpmp", GoodUntil: good, RenewAfter: renew,
		Epoch: PortMapEpoch{Secs: m.Epoch, At: time.Now()},
	})
}

func (c *portMapClient) pcpMap(ctx context.Context, wan PortMapWAN, req PortMapRequest) (PortMapLease, error) {
	// RFC 6887 §11.3: a renewal is the same request, nonce included. A fresh
	// nonce for a mapping the server already holds earns NOT_AUTHORIZED.
	nonce := req.Nonce
	if nonce == ([12]byte{}) {
		if _, err := rand.Read(nonce[:]); err != nil {
			return PortMapLease{}, fmt.Errorf("pcp nonce: %w", err)
		}
	}
	r, err := c.askPCP(ctx, wan, nonce,
		pcpMapRequest(wan.SelfIP, nonce, req.Proto, req.InternalPort, wantExternal(req), leaseSecs(req)), 3)
	if err != nil {
		return PortMapLease{}, err
	}
	switch r.Result {
	case pcpResultOK:
	case pcpResultNotAuthorized:
		return PortMapLease{}, fmt.Errorf("pcp map: %w", ErrPortMapDenied)
	case pcpResultAddressMismatch:
		// Somebody rewrote our address on the way to this server, so it is not
		// the modem in front of us. UPnP may still reach the right one.
		return PortMapLease{}, fmt.Errorf("pcp map: %w", ErrPortMapNestedNAT)
	default:
		return PortMapLease{}, fmt.Errorf("pcp map: result %d", r.Result)
	}
	good, renew := leaseTimes(r.Lifetime)
	return c.checkGrant(ctx, wan, req, r.Lifetime, PortMapLease{
		Proto: req.Proto, InternalPort: req.InternalPort,
		External: netip.AddrPortFrom(r.ExternalIP, r.ExternalPort),
		Method:   "pcp", GoodUntil: good, RenewAfter: renew,
		Epoch: PortMapEpoch{Secs: r.Epoch, At: time.Now()}, Nonce: nonce,
	})
}

// confirm looks for a NAT-PMP or PCP grant in the UPnP table. Most routers keep
// one table for all three. Not finding it there proves nothing.
func (c *portMapClient) confirm(ctx context.Context, wan PortMapWAN, probe PortMapProbe, l *PortMapLease) {
	e := c.Entry(ctx, wan, probe, l.Proto, l.External.Port())
	if e.State == PortMapPortOurs && e.Port == l.InternalPort {
		l.Listing = PortMapListed
		l.ControlURL, l.ServiceType = probe.UPnPService.ControlURL, probe.UPnPService.ServiceType
	}
}

// checkGrant refuses a yes that grants nothing, and hands back a port the
// caller cannot use.
func (c *portMapClient) checkGrant(ctx context.Context, wan PortMapWAN, req PortMapRequest, secs uint32, l PortMapLease) (PortMapLease, error) {
	if secs == 0 || l.External.Port() == 0 || !l.External.Addr().Is4() {
		return PortMapLease{}, fmt.Errorf("%s map: the gateway said yes but granted nothing", l.Method)
	}
	if req.Exact && l.External.Port() != wantExternal(req) {
		_ = c.Unmap(ctx, wan, l)
		return PortMapLease{}, fmt.Errorf("%s map: offered port %d instead: %w", l.Method, l.External.Port(), ErrPortMapTaken)
	}
	return l, nil
}

var _ PortMapper = (*portMapClient)(nil)
