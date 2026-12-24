package system

import (
	"context"
	"crypto/rand"
	"errors"
	"fmt"
	mrand "math/rand/v2"
	"net/netip"
	"time"
)

// Why a port can or cannot be opened. Stable codes, the UI has the words.
const (
	PortMapReasonOK            = "ok"
	PortMapReasonDirect        = "public_direct"       // no modem in between, nothing to open
	PortMapReasonNoAnswer      = "no_answer"           // UPnP, NAT-PMP and PCP are all silent
	PortMapReasonRefused       = "refused"             // it answers, and says no
	PortMapReasonNotPublic     = "outside_not_public"  // the modem is behind another NAT
	PortMapReasonModemOffline  = "modem_offline"       // the modem says its own line is down
	PortMapReasonPortTaken     = "port_taken"          // forwarded to another device
	PortMapReasonPermanentOnly = "permanent_only"      // works, but stays until it is removed
	PortMapReasonNotListed     = "no_mapping_appeared" // it said yes and forwarded nothing
	PortMapReasonFailed        = "failed"              // anything else, Detail has it
)

const (
	portMapCheckLimit = 8 * time.Second
	// Kept back from the limit, so a slow modem cannot eat the cleanup.
	portMapCleanup    = 1500 * time.Millisecond
	portMapTrialLease = 2 * time.Minute // if even the cleanup fails, it dies by itself
	portMapOpenLease  = 2 * time.Hour
)

// PortMapCheck is what one look at the modem in front of a line found.
type PortMapCheck struct {
	Reason  string
	CanOpen bool
	Detail  string // the modem's own words, for the log and the curious

	PMP, PCP, UPnP bool
	Model          string
	OutsideIP      netip.Addr // zero when the modem names none
	OutsidePublic  bool
	// Port is the outside port that was asked about.
	Port PortMapEntry
	// Leftover: the trial could not be removed. It ends by itself in two minutes.
	Leftover bool
}

func (r *PortMapCheck) set(reason, detail string) {
	r.Reason, r.Detail = reason, detail
	r.CanOpen = reason == PortMapReasonOK || reason == PortMapReasonPermanentOnly || reason == PortMapReasonDirect
}

// CheckPortMap asks the modem on one line if it would open proto/port, and
// leaves nothing behind. It needs only the line's own facts, so it works before
// any router setup is applied. The trial forward points at a random port here
// where nothing listens: the check itself must not expose anything. An error
// means the check could not run; everything the modem did wrong is a Reason.
// NAT-PMP cannot name who holds a port, so there our own live forward looks
// taken too.
func CheckPortMap(ctx context.Context, m PortMapper, wan PortMapWAN, proto string, port uint16) (PortMapCheck, error) {
	res := PortMapCheck{Port: PortMapEntry{State: PortMapPortUnknown}}
	work, cancel := context.WithTimeout(ctx, portMapCheckLimit-portMapCleanup)
	defer cancel()

	probe, reason, detail, err := lookAtModem(work, m, wan)
	if ctx.Err() != nil {
		return res, ctx.Err()
	}
	if err != nil {
		return res, err
	}
	res.PMP, res.PCP, res.UPnP, res.Model = probe.PMP, probe.PCP, probe.UPnP, probe.Model
	res.OutsideIP, res.OutsidePublic = probe.ExternalIP, PublicV4(probe.ExternalIP)
	if probe.UPnP {
		res.Port = m.Entry(work, wan, probe, proto, port)
	}
	switch {
	case reason != "":
		res.set(reason, detail)
		return res, nil
	case res.Port.State == PortMapPortTaken:
		res.set(PortMapReasonPortTaken, takenBy(res.Port))
		return res, nil
	case res.Port.State == PortMapPortOurs:
		// Already ours. A trial on top of it could only break it.
		res.set(PortMapReasonOK, "")
		return res, nil
	}

	req := PortMapRequest{
		Proto: proto, InternalPort: trialPort(port), ExternalHint: port, Lifetime: portMapTrialLease,
		Description: "nasnet:check", Exact: true, NoPermanent: true,
	}
	// Ours to choose, so an unanswered trial can still be taken back.
	_, _ = rand.Read(req.Nonce[:])
	lease, err := m.Map(work, wan, probe, req)
	res.Leftover = !cleanUp(ctx, m, wan, probe, req, lease, err, res.Port.State == PortMapPortFree)
	if ctx.Err() != nil {
		return res, ctx.Err()
	}
	if err != nil {
		reason := reasonFor(err)
		switch {
		case reason == PortMapReasonPortTaken:
			res.Port.State = PortMapPortTaken
		case soapCode(err) == soapSamePort:
			// It wants the same port on both sides, which is how we open for real.
			reason = PortMapReasonOK
		}
		res.set(reason, err.Error())
		return res, nil
	}
	if res.Port.State == PortMapPortUnknown {
		res.Port.State = PortMapPortFree // it was just handed to us
	}
	// PCP names the outside address only with a mapping.
	res.OutsideIP = lease.External.Addr()
	res.OutsidePublic = PublicV4(res.OutsideIP)
	switch {
	case !res.OutsidePublic:
		res.set(PortMapReasonNotPublic, "")
	case lease.Listing == PortMapMissing:
		res.set(PortMapReasonNotListed, "")
	default:
		res.set(PortMapReasonOK, "")
	}
	return res, nil
}

// PortMapOpened is the result of OpenPortMap. Lease is set only when Open.
type PortMapOpened struct {
	Reason string
	Open   bool
	Detail string
	Lease  PortMapLease
	// Verified: the modem's own table lists the forward. False can also mean it
	// has no way to say.
	Verified bool
	// What the modem says about itself, also when it opened nothing.
	Model     string
	OutsideIP netip.Addr
}

// OpenPortMap forwards proto/port on the modem to the same port here and reads
// it back. Only that outside port will do: links already carry it. Another
// device's forward is never replaced.
func OpenPortMap(ctx context.Context, m PortMapper, wan PortMapWAN, proto string, port uint16, description string) (res PortMapOpened, err error) {
	work, cancel := context.WithTimeout(ctx, portMapCheckLimit-portMapCleanup)
	defer cancel()

	probe, reason, detail, err := lookAtModem(work, m, wan)
	defer func() { res.Model, res.OutsideIP = probe.Model, probe.ExternalIP }()
	if ctx.Err() != nil {
		return PortMapOpened{}, ctx.Err()
	}
	if err != nil || reason != "" {
		return PortMapOpened{Reason: reason, Detail: detail}, err
	}
	free := false
	if probe.UPnP {
		e := m.Entry(work, wan, probe, proto, port)
		if e.State == PortMapPortTaken {
			return PortMapOpened{Reason: PortMapReasonPortTaken, Detail: takenBy(e)}, nil
		}
		free = e.State == PortMapPortFree
	}

	req := PortMapRequest{Proto: proto, InternalPort: port, ExternalHint: port,
		Lifetime: portMapOpenLease, Description: description, Exact: true}
	_, _ = rand.Read(req.Nonce[:])
	lease, err := m.Map(work, wan, probe, req)
	reason = PortMapReasonOK
	switch {
	case err != nil:
		reason, detail = reasonFor(err), err.Error()
	case !PublicV4(lease.External.Addr()):
		reason = PortMapReasonNotPublic
	case lease.Listing == PortMapMissing:
		reason = PortMapReasonNotListed
	case lease.Permanent:
		reason = PortMapReasonPermanentOnly
	}
	if ctx.Err() == nil && (reason == PortMapReasonOK || reason == PortMapReasonPermanentOnly) {
		return PortMapOpened{Reason: reason, Open: true, Lease: lease, Verified: lease.Listing == PortMapListed}, nil
	}
	// Not open means not half open either.
	cleanUp(ctx, m, wan, probe, req, lease, err, free)
	return PortMapOpened{Reason: reason, Detail: detail}, ctx.Err()
}

// ClosePortMap takes a forward back and makes sure it is gone.
func ClosePortMap(ctx context.Context, m PortMapper, wan PortMapWAN, lease PortMapLease) error {
	ctx, cancel := context.WithTimeout(ctx, portMapCheckLimit)
	defer cancel()
	if err := m.Unmap(ctx, wan, lease); err != nil {
		return fmt.Errorf("close %s/%d on the modem: %w", lease.Proto, lease.External.Port(), err)
	}
	if lease.Listing != PortMapListed {
		return nil
	}
	probe := PortMapProbe{UPnP: true, UPnPService: UPnPServiceInfo{ControlURL: lease.ControlURL, ServiceType: lease.ServiceType}}
	e := m.Entry(ctx, wan, probe, lease.Proto, lease.External.Port())
	if e.State == PortMapPortOurs && e.Port == lease.InternalPort {
		return fmt.Errorf("the modem still lists %s/%d", lease.Proto, lease.External.Port())
	}
	return nil
}

// PortMapOutsideChanged reads the outside address again and compares it with
// the one the links were made for. A modem that does not answer is an error,
// never a change.
func PortMapOutsideChanged(ctx context.Context, m PortMapper, wan PortMapWAN, was netip.Addr) (now netip.Addr, changed bool, err error) {
	ctx, cancel := context.WithTimeout(ctx, portMapCheckLimit)
	defer cancel()
	probe, err := m.Probe(ctx, wan)
	switch {
	case err != nil:
		return netip.Addr{}, false, err
	case probe.NoOutsideIP:
		return netip.Addr{}, false, ErrPortMapNoOutsideIP
	case !probe.ExternalIP.IsValid():
		return netip.Addr{}, false, ErrPortMapNoService
	}
	return probe.ExternalIP, probe.ExternalIP != was, nil
}

// lookAtModem probes and settles everything that needs no trial. An empty
// reason means a mapping is worth asking for.
func lookAtModem(ctx context.Context, m PortMapper, wan PortMapWAN) (probe PortMapProbe, reason, detail string, err error) {
	if PublicV4(wan.SelfIP) {
		return PortMapProbe{ExternalIP: wan.SelfIP}, PortMapReasonDirect, "", nil
	}
	probe, err = m.Probe(ctx, wan)
	switch {
	case err != nil:
		return probe, "", "", err
	case !probe.Any() && probe.Denied:
		return probe, PortMapReasonRefused, "", nil
	case !probe.Any() && probe.Heard:
		return probe, PortMapReasonNoAnswer, "it answers the UPnP search but offers no port forwarding", nil
	case !probe.Any():
		return probe, PortMapReasonNoAnswer, "", nil
	case probe.NoOutsideIP && probe.Line == PortMapLineDown:
		return probe, PortMapReasonModemOffline, "", nil
	case probe.NoOutsideIP, probe.ExternalIP.IsValid() && !PublicV4(probe.ExternalIP):
		return probe, PortMapReasonNotPublic, "", nil
	}
	return probe, "", "", nil
}

func reasonFor(err error) string {
	switch {
	case errors.Is(err, ErrPortMapTaken):
		return PortMapReasonPortTaken
	case errors.Is(err, ErrPortMapPermanentOnly):
		return PortMapReasonPermanentOnly
	case errors.Is(err, ErrPortMapDenied):
		return PortMapReasonRefused
	case errors.Is(err, ErrPortMapNestedNAT), errors.Is(err, ErrPortMapNoOutsideIP):
		return PortMapReasonNotPublic
	case PortMapUnreachable(err):
		return PortMapReasonNoAnswer // it went quiet halfway
	}
	return PortMapReasonFailed
}

func takenBy(e PortMapEntry) string {
	return fmt.Sprintf("forwarded to %s:%d (%s)", e.Client, e.Port, e.Description)
}

// trialPort picks a high port to aim the trial at, never the real one.
func trialPort(not uint16) uint16 {
	for {
		if p := uint16(49152 + mrand.IntN(65536-49152)); p != not {
			return p
		}
	}
}

// cleanUp removes a mapping we no longer want, on its own clock so a cancelled
// caller still leaves the modem clean. A request that was never answered may
// have worked, so it is taken back too, but only where the port was free
// before: then the row cannot be anybody else's.
func cleanUp(ctx context.Context, m PortMapper, wan PortMapWAN, probe PortMapProbe, req PortMapRequest, got PortMapLease, mapErr error, wasFree bool) bool {
	var leases []PortMapLease
	switch {
	case mapErr == nil:
		leases = []PortMapLease{got}
	case !PortMapUnreachable(mapErr) && ctx.Err() == nil:
		return true // a clear no left nothing
	default:
		l := PortMapLease{Proto: req.Proto, InternalPort: req.InternalPort, Nonce: req.Nonce,
			External:   netip.AddrPortFrom(probe.ExternalIP, req.ExternalHint),
			ControlURL: probe.UPnPService.ControlURL, ServiceType: probe.UPnPService.ServiceType}
		for _, p := range []struct {
			ok     bool
			method string
		}{{probe.UPnP && wasFree, "upnp"}, {probe.PMP, "natpmp"}, {probe.PCP, "pcp"}} {
			if p.ok {
				l.Method = p.method
				leases = append(leases, l)
			}
		}
	}
	cctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), portMapCleanup)
	defer cancel()
	clean := true
	for _, l := range leases {
		clean = m.Unmap(cctx, wan, l) == nil && clean
	}
	return clean
}
