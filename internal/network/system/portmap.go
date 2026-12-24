package system

import (
	"context"
	"errors"
	"fmt"
	"net"
	"net/netip"
	"sync"
	"time"

	"github.com/nasnet-community/nasnet-panel-linux/pkg/netmark"
)

// PortMapLocalPort is the UDP port the mapper's own sockets bind to, so an
// armed input firewall can name it. RFC 6886 gives clients this port for the
// gateway's unsolicited announcements.
const PortMapLocalPort = 5350

// PortMapWAN is one uplink as the mapper sees it: where to bind, whom to ask.
type PortMapWAN struct {
	IfName  string
	Gateway netip.Addr
	SelfIP  netip.Addr
	// Mark is what the sockets carry. Zero is the mapper's own, which a line
	// that isn't set up yet has no way out for.
	Mark uint32
}

func (w PortMapWAN) mark() uint32 {
	if w.Mark != 0 {
		return w.Mark
	}
	return netmark.PinMark(netmark.PinPortmap)
}

type PortMapRequest struct {
	Proto        string // "tcp" | "udp"
	InternalPort uint16
	// ExternalHint asks for this external port; zero asks for InternalPort.
	ExternalHint uint16
	Lifetime     time.Duration
	Description  string
	// Renewal says this request extends a mapping we already hold. PCP must
	// present the original nonce (RFC 6887 §11.3) or the server answers
	// NOT_AUTHORIZED; UPnP must clear its own row before re-adding it.
	Renewal bool
	Nonce   [12]byte
	// Exact: no other outside port will do, a link already carries this one.
	Exact bool
	// NoPermanent refuses a mapping that never expires. A trial must not leave
	// one behind if we die halfway.
	NoPermanent bool
	// Permanent, on a renewal, says the row we hold has no end. Looking at it is
	// enough; writing it again would cut live connections on some routers.
	Permanent bool
}

// PortMapLease is one granted mapping. Immutable once returned.
type PortMapLease struct {
	Proto        string
	InternalPort uint16
	External     netip.AddrPort
	Method       string // "natpmp" | "pcp" | "upnp"
	GoodUntil    time.Time
	RenewAfter   time.Time
	// Permanent means the router only grants infinite leases. Still re-verified
	// on our own clock, or a reboot forgets it silently.
	Permanent bool
	Epoch     PortMapEpoch
	// Nonce is the create's nonce. A PCP renewal or delete must present it.
	Nonce [12]byte
	// Where a UPnP router keeps the row, so a delete needs no rediscovery.
	ControlURL  string
	ServiceType string
	// Listing is what the router's own table says after its yes. Some answer OK
	// and forward nothing. Empty when it has no way to tell.
	Listing string
}

const (
	PortMapListed  = "listed"
	PortMapMissing = "missing"
)

// PortMapEntry is one row of the gateway's forward table.
type PortMapEntry struct {
	State string
	// Who holds it, when it is taken or ours.
	Client      netip.Addr
	Port        uint16
	Description string
}

const (
	PortMapPortFree    = "free"
	PortMapPortOurs    = "ours"
	PortMapPortTaken   = "taken"
	PortMapPortUnknown = "unknown" // the gateway cannot be asked
)

// UPnPServiceInfo outlives a probe so a renew can skip rediscovery.
type UPnPServiceInfo struct {
	ControlURL  string
	ServiceType string
}

// PortMapEpoch is a mapping server's uptime counter, read straight off the
// wire. Both NAT-PMP and PCP send one, and both define a reboot the same way.
type PortMapEpoch struct {
	Secs uint32
	// At is our own clock when Secs arrived, so the expected growth is known.
	At time.Time
	// Source keeps two different counters of one router from being compared.
	Source string
}

// epochUPnP marks an epoch that is really the age of the router's internet
// connection, the closest thing UPnP has.
const epochUPnP = "upnp"

func (e PortMapEpoch) Known() bool { return !e.At.IsZero() }

// Rebooted reports whether next is too small to be the same boot as e.
// RFC 6886 §3.6: the server rebooted if the new epoch is more than a small
// slack below the value the elapsed wall time predicts.
func (e PortMapEpoch) Rebooted(next PortMapEpoch) bool {
	if !e.Known() || !next.Known() || next.At.Before(e.At) || e.Source != next.Source {
		return false
	}
	if e.Source == epochUPnP {
		// Many routers freeze this counter or count in odd units, so only a
		// step back proves anything.
		return next.Secs+2 < e.Secs
	}
	elapsed := next.At.Sub(e.At).Seconds()
	if elapsed < 0 {
		elapsed = 0
	}
	// The RFC's own inequality, in seconds: 7/8 of the elapsed time minus two.
	expected := float64(e.Secs) + elapsed*7/8 - 2
	return float64(next.Secs) < expected
}

// PortMapProbe is what one pass over the gateway found. The caller caches it;
// the client is stateless.
type PortMapProbe struct {
	PMP, PCP, UPnP bool
	// Denied: something answered, but mapping is turned off there.
	Denied bool
	// ExternalIP is what the gateway says the internet sees. Read once here,
	// so a Map never has to ask again — and never creates a mapping it then
	// cannot describe.
	ExternalIP netip.Addr
	// NoOutsideIP: it answers, but names no usable outside address. miniupnpd
	// hides a private one this way.
	NoOutsideIP bool
	// Line is what the router says about its own internet connection.
	Line  string
	Model string // maker and model, when the router says
	// Heard: the gateway answered the UPnP search but offers nothing that can
	// map a port. Often what is left when UPnP is off in its settings.
	Heard       bool
	Epoch       PortMapEpoch
	UPnPService UPnPServiceInfo
	SeenAt      time.Time
}

const (
	PortMapLineUp   = "up"
	PortMapLineDown = "down"
)

func (p PortMapProbe) Any() bool { return p.PMP || p.PCP || p.UPnP }

var (
	ErrPortMapNoService = errors.New("no port mapping service on the gateway")
	ErrPortMapDenied    = errors.New("the gateway refuses port mappings")
	// The gateway is itself behind NAT, so its forward cannot reach the internet.
	ErrPortMapNestedNAT     = errors.New("the gateway is itself behind another NAT")
	ErrPortMapNoOutsideIP   = errors.New("the gateway has no public address of its own")
	ErrPortMapTaken         = errors.New("the outside port is already in use on the gateway")
	ErrPortMapPermanentOnly = errors.New("the gateway only makes forwards that never expire")
)

// PortMapUnreachable tells silence from a refusal. After silence the next port
// would only wait for the same timeout again.
func PortMapUnreachable(err error) bool {
	var ne net.Error
	return errors.Is(err, ErrPortMapNoService) || errors.Is(err, context.DeadlineExceeded) || errors.As(err, &ne)
}

// Not on the public internet, on top of what netip already knows.
var reservedV4 = []netip.Prefix{
	netip.MustParsePrefix("0.0.0.0/8"),
	netip.MustParsePrefix("100.64.0.0/10"), // carrier NAT
	netip.MustParsePrefix("192.0.0.0/24"),
	netip.MustParsePrefix("198.18.0.0/15"),
	netip.MustParsePrefix("240.0.0.0/4"),
}

// PublicV4: an address the internet can dial. Judge only what the gateway
// reports with it. A line's own private or 100.64 address proves nothing, some
// providers route those inside the country.
func PublicV4(a netip.Addr) bool {
	if !a.Is4() || a.IsPrivate() || a.IsLoopback() || a.IsLinkLocalUnicast() || a.IsMulticast() {
		return false
	}
	for _, p := range reservedV4 {
		if p.Contains(a) {
			return false
		}
	}
	return true
}

// PortMapper is behind an interface because CI has no router to ask.
type PortMapper interface {
	Probe(ctx context.Context, wan PortMapWAN) (PortMapProbe, error)
	Map(ctx context.Context, wan PortMapWAN, probe PortMapProbe, req PortMapRequest) (PortMapLease, error)
	Unmap(ctx context.Context, wan PortMapWAN, lease PortMapLease) error
	// Entry asks who holds an outside port. Unknown is a normal answer.
	Entry(ctx context.Context, wan PortMapWAN, probe PortMapProbe, proto string, port uint16) PortMapEntry
	// Outside reads the outside address again, cheaper than a new probe, and
	// the modem's uptime when the answer carries it.
	Outside(ctx context.Context, wan PortMapWAN, probe PortMapProbe) (netip.Addr, PortMapEpoch, error)
}

// FakePortMapper is an in-memory PortMapper for unprivileged tests.
type FakePortMapper struct {
	mu       sync.Mutex
	ProbeRes PortMapProbe
	ProbeErr error
	MapErr   error
	UnmapErr error
	// GrantIP and GrantPort shape the lease; zero grants what was asked.
	GrantIP   netip.Addr
	GrantPort uint16
	// GrantEpoch rides on every granted lease, so a test can stage a reboot.
	GrantEpoch PortMapEpoch
	// GrantMethod and GrantListing stage a UPnP router; empty is NAT-PMP.
	GrantMethod  string
	GrantListing string
	// Entries is the router's table by "tcp/443"; an absent row is free.
	Entries map[string]PortMapEntry
	// OutsideIP answers Outside; zero repeats the probe's address.
	OutsideIP    netip.Addr
	OutsideEpoch PortMapEpoch
	OutsideErr   error
	Mapped       map[string]PortMapLease
	// Requests and Released are the call log a test asserts against.
	Requests []PortMapRequest
	Released []PortMapLease
	// ReleasedTo records which gateway each release was addressed to.
	ReleasedTo []string
	probes     int
	maps       int
	unmaps     int
}

func fakeLeaseKey(wan PortMapWAN, proto string, port uint16) string {
	return fmt.Sprintf("%s/%s/%d", wan.IfName, proto, port)
}

func (f *FakePortMapper) Probe(_ context.Context, _ PortMapWAN) (PortMapProbe, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.probes++
	if f.ProbeErr != nil {
		return PortMapProbe{}, f.ProbeErr
	}
	res := f.ProbeRes
	if res.SeenAt.IsZero() {
		res.SeenAt = time.Now()
	}
	return res, nil
}

func (f *FakePortMapper) Map(_ context.Context, wan PortMapWAN, _ PortMapProbe, req PortMapRequest) (PortMapLease, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.Requests = append(f.Requests, req)
	f.maps++
	if f.MapErr != nil {
		return PortMapLease{}, f.MapErr
	}
	ext := req.ExternalHint
	if ext == 0 {
		ext = req.InternalPort
	}
	if f.GrantPort != 0 {
		ext = f.GrantPort
	}
	ip := f.GrantIP
	if !ip.IsValid() {
		ip = netip.AddrFrom4([4]byte{203, 0, 113, 7})
	}
	now := time.Now()
	// A renewal keeps the nonce it was granted with; a fresh mapping invents
	// one, exactly as the PCP client does.
	nonce := req.Nonce
	if nonce == ([12]byte{}) {
		nonce = [12]byte{1, 2, 3}
	}
	method := f.GrantMethod
	if method == "" {
		method = "natpmp"
	}
	epoch := f.GrantEpoch
	if !epoch.Known() {
		epoch = PortMapEpoch{Secs: 100, At: now}
	}
	lease := PortMapLease{
		Proto: req.Proto, InternalPort: req.InternalPort,
		External: netip.AddrPortFrom(ip, ext), Method: method, Listing: f.GrantListing,
		GoodUntil: now.Add(req.Lifetime), RenewAfter: now.Add(req.Lifetime / 2),
		Epoch: epoch, Nonce: nonce,
	}
	if f.Mapped == nil {
		f.Mapped = map[string]PortMapLease{}
	}
	f.Mapped[fakeLeaseKey(wan, req.Proto, req.InternalPort)] = lease
	return lease, nil
}

func (f *FakePortMapper) Unmap(_ context.Context, wan PortMapWAN, lease PortMapLease) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.unmaps++
	f.Released = append(f.Released, lease)
	f.ReleasedTo = append(f.ReleasedTo, wan.Gateway.String())
	if f.UnmapErr != nil {
		return f.UnmapErr
	}
	delete(f.Mapped, fakeLeaseKey(wan, lease.Proto, lease.InternalPort))
	return nil
}

func (f *FakePortMapper) Entry(_ context.Context, _ PortMapWAN, _ PortMapProbe, proto string, port uint16) PortMapEntry {
	f.mu.Lock()
	defer f.mu.Unlock()
	if e, ok := f.Entries[fmt.Sprintf("%s/%d", proto, port)]; ok {
		return e
	}
	return PortMapEntry{State: PortMapPortFree}
}

func (f *FakePortMapper) Outside(_ context.Context, _ PortMapWAN, probe PortMapProbe) (netip.Addr, PortMapEpoch, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.OutsideErr != nil {
		return netip.Addr{}, PortMapEpoch{}, f.OutsideErr
	}
	if f.OutsideIP.IsValid() {
		return f.OutsideIP, f.OutsideEpoch, nil
	}
	return probe.ExternalIP, f.OutsideEpoch, nil
}

// Set changes the answers while a loop is already using them.
func (f *FakePortMapper) Set(fn func(*FakePortMapper)) {
	f.mu.Lock()
	defer f.mu.Unlock()
	fn(f)
}

// Probes, Maps and Unmaps count calls, so a test can prove a probe was cached
// or a lease was really released.
func (f *FakePortMapper) Probes() int { f.mu.Lock(); defer f.mu.Unlock(); return f.probes }
func (f *FakePortMapper) Maps() int   { f.mu.Lock(); defer f.mu.Unlock(); return f.maps }
func (f *FakePortMapper) Unmaps() int { f.mu.Lock(); defer f.mu.Unlock(); return f.unmaps }

// Held is a test convenience: the lease for that key, zero when absent.
func (f *FakePortMapper) Held(wan PortMapWAN, proto string, port uint16) (PortMapLease, bool) {
	f.mu.Lock()
	defer f.mu.Unlock()
	l, ok := f.Mapped[fakeLeaseKey(wan, proto, port)]
	return l, ok
}
