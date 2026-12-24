package system

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	mrand "math/rand/v2"
	"net/http"
	"net/netip"
	"net/url"
	"strconv"
	"strings"
	"time"
)

// igdLine is one connection service of the modem and what it says about itself.
type igdLine struct {
	svc    UPnPServiceInfo
	ip     netip.Addr
	noIP   bool // it answered, and has no address to name
	status string
	uptime uint32
}

func (l igdLine) line() string {
	switch strings.ToLower(l.status) {
	case "connected", "up":
		return PortMapLineUp
	case "disconnected", "unconfigured", "down":
		return PortMapLineDown
	}
	return ""
}

// rank: lower is better. A fiber modem can have a dead service next to the live
// one, and one more for the provider's own management. The address counts for
// more than the status: some modems say "disconnected" and work fine.
func (l igdLine) rank() int {
	up := l.line() == PortMapLineUp
	switch {
	case PublicV4(l.ip) && up:
		return 0
	case PublicV4(l.ip):
		return 1
	case l.ip.IsValid() && up:
		return 2
	case up:
		return 3
	case l.ip.IsValid():
		return 4
	}
	return 5
}

// resolveUPnP finds the connection service that carries the internet. The
// address is read here too: a Map must never create a mapping it cannot then
// describe.
func (c *portMapClient) resolveUPnP(ctx context.Context, wan PortMapWAN, ssdps []ssdpResponse, probe *PortMapProbe) {
	var best igdLine
	found, asked := false, 0
	for _, r := range orderSSDP(ssdps) {
		if r.FromGateway && !probe.Heard {
			probe.Heard, probe.Model = true, r.Server
		}
		// Only the gateway's own second description can beat a working first.
		if found && !r.FromGateway {
			break
		}
		desc, ok := c.fetchIGD(ctx, wan, r)
		if !ok {
			continue
		}
		for _, svc := range usableUPnPServices(desc.Services) {
			if asked++; asked > 8 || ctx.Err() != nil {
				break
			}
			l := c.inspectLine(ctx, wan, svc)
			if !found || l.rank() < best.rank() {
				best, found = l, true
				probe.Model = desc.Model
			}
			if best.rank() == 0 {
				break
			}
		}
		if found && best.rank() == 0 {
			break
		}
	}
	if !found {
		return
	}
	probe.UPnP, probe.UPnPService, probe.Line = true, best.svc, best.line()
	if !probe.ExternalIP.IsValid() {
		probe.ExternalIP = best.ip
		probe.NoOutsideIP = probe.NoOutsideIP || best.noIP
	}
	if !probe.Epoch.Known() && best.uptime > 0 {
		// UPnP has no epoch field. Its uptime counter says the same thing: a
		// router that restarted forgot every mapping it granted us.
		probe.Epoch = PortMapEpoch{Secs: best.uptime, At: time.Now(), Source: epochUPnP}
	}
}

// orderSSDP puts IGDv2 first, its AddAnyPortMapping resolves port conflicts for
// us, then the gateway, then whatever else calls itself an IGD.
func orderSSDP(ssdps []ssdpResponse) []ssdpResponse {
	rank := func(r ssdpResponse) int {
		switch {
		case !r.FromGateway:
			return 2
		case strings.Contains(r.USN, "InternetGatewayDevice:2"):
			return 0
		}
		return 1
	}
	out := make([]ssdpResponse, 0, len(ssdps))
	for want := 0; want <= 2; want++ {
		for _, r := range ssdps {
			if rank(r) == want {
				out = append(out, r)
			}
		}
	}
	return out
}

func (c *portMapClient) fetchIGD(ctx context.Context, wan PortMapWAN, r ssdpResponse) (igdDescription, bool) {
	base, err := url.Parse(repointToGateway(r.Location, wan.Gateway))
	if err != nil {
		return igdDescription{}, false
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, base.String(), nil)
	if err != nil {
		return igdDescription{}, false
	}
	resp, err := c.httpClient(wan).Do(req)
	if err != nil {
		return igdDescription{}, false
	}
	defer resp.Body.Close()
	body, err := readBody(resp.Body)
	if err != nil || resp.StatusCode != 200 {
		return igdDescription{}, false
	}
	desc := parseIGD(body, base, wan.Gateway)
	if desc.Model == "" {
		desc.Model = r.Server
	}
	return desc, len(desc.Services) > 0
}

// readBody keeps what arrived when a router closes early or miscounts its own
// Content-Length. If it matters, the parser will miss it.
func readBody(r io.Reader) ([]byte, error) {
	b, err := io.ReadAll(io.LimitReader(r, 64<<10))
	if len(b) > 0 && errors.Is(err, io.ErrUnexpectedEOF) {
		err = nil
	}
	return b, err
}

// inspectLine is best effort. A modem that will not say is still worth trying.
func (c *portMapClient) inspectLine(ctx context.Context, wan PortMapWAN, svc UPnPServiceInfo) igdLine {
	l := igdLine{svc: svc}
	ip, err := c.upnpExternalIP(ctx, wan, svc)
	if err == nil {
		l.ip = ip
	}
	l.noIP = errors.Is(err, ErrPortMapNoOutsideIP)
	if out, err := c.soapCall(ctx, wan, svc.ControlURL, svc.ServiceType, "GetStatusInfo", nil); err == nil {
		l.status = xmlText(out, "NewConnectionStatus")
		if secs, err := strconv.ParseUint(xmlText(out, "NewUptime"), 10, 32); err == nil {
			l.uptime = uint32(secs)
		}
	}
	return l
}

// SOAP faults the mapping path has an answer for.
const (
	soapInvalidArgs   = 402 // also how some routers say 725
	soapFailed        = 501
	soapNotAuthorized = 606
	soapNoSuchEntry   = 714
	soapConflict      = 718 // someone else holds that port
	soapSamePort      = 724 // outside and inside port must match
	soapOnlyPermLease = 725
	soapConflictV2    = 729 // the same, from an IGDv2
)

type soapError struct{ Code int }

func (e soapError) Error() string {
	why := map[int]string{
		soapInvalidArgs: "invalid arguments", soapFailed: "the router failed to do it",
		soapNotAuthorized: "not allowed", soapNoSuchEntry: "no such mapping",
		soapConflict: "the port is in use", soapConflictV2: "the port is in use",
		soapSamePort:      "both ports must be the same",
		soapOnlyPermLease: "only permanent mappings",
	}[e.Code]
	if why == "" {
		return fmt.Sprintf("upnp fault %d", e.Code)
	}
	return fmt.Sprintf("upnp fault %d: %s", e.Code, why)
}

func (e soapError) Is(target error) bool {
	switch target {
	case ErrPortMapDenied:
		return e.Code == soapNotAuthorized
	case ErrPortMapTaken:
		return e.Code == soapConflict || e.Code == soapConflictV2
	}
	return false
}

func soapCode(err error) int {
	var se soapError
	if errors.As(err, &se) {
		return se.Code
	}
	return 0
}

func (c *portMapClient) soapCall(ctx context.Context, wan PortMapWAN, controlURL, serviceType, action string, args [][2]string) ([]byte, error) {
	body := soapEnvelope(serviceType, action, args)
	httpReq, err := http.NewRequestWithContext(ctx, http.MethodPost, controlURL, bytes.NewReader(body))
	if err != nil {
		return nil, err
	}
	httpReq.Header.Set("Content-Type", `text/xml; charset="utf-8"`)
	// Written past Set, which would send "Soapaction". Some routers compare case.
	httpReq.Header["SOAPAction"] = []string{soapActionHeader(serviceType, action)}
	resp, err := c.httpClient(wan).Do(httpReq)
	if err != nil {
		return nil, fmt.Errorf("upnp %s: %w", action, err)
	}
	defer resp.Body.Close()
	out, err := readBody(resp.Body)
	if err != nil {
		return nil, fmt.Errorf("upnp %s: %w", action, err)
	}
	if code := soapFaultCode(out); code != 0 {
		return out, soapError{Code: code}
	}
	switch resp.StatusCode {
	case http.StatusOK:
		return out, nil
	case http.StatusUnauthorized, http.StatusForbidden:
		return out, fmt.Errorf("upnp %s: http %d: %w", action, resp.StatusCode, ErrPortMapDenied)
	}
	return out, fmt.Errorf("upnp %s: http %d", action, resp.StatusCode)
}

func (c *portMapClient) upnpExternalIP(ctx context.Context, wan PortMapWAN, svc UPnPServiceInfo) (netip.Addr, error) {
	out, err := c.soapCall(ctx, wan, svc.ControlURL, svc.ServiceType, "GetExternalIPAddress", nil)
	if err != nil {
		return netip.Addr{}, err
	}
	text, ok := xmlFind(out, "NewExternalIPAddress")
	ip, perr := netip.ParseAddr(text)
	switch {
	case ok && text == "", perr == nil && (ip.IsUnspecified() || ip.IsLoopback()):
		return netip.Addr{}, ErrPortMapNoOutsideIP
	case perr != nil || !ip.Is4():
		return netip.Addr{}, fmt.Errorf("upnp external address unusable: %q", text)
	}
	return ip, nil
}

func (c *portMapClient) upnpDelete(ctx context.Context, wan PortMapWAN, controlURL, serviceType, proto string, external uint16) error {
	if controlURL == "" {
		return nil
	}
	_, err := c.soapCall(ctx, wan, controlURL, serviceType, "DeletePortMapping", portArgs(proto, external))
	if soapCode(err) == soapNoSuchEntry {
		return nil // already gone, which is what we asked for
	}
	return err
}

func portArgs(proto string, external uint16) [][2]string {
	return [][2]string{
		{"NewRemoteHost", ""},
		{"NewExternalPort", strconv.Itoa(int(external))},
		{"NewProtocol", strings.ToUpper(proto)}, // some routers reject lowercase
	}
}

func (c *portMapClient) Entry(ctx context.Context, wan PortMapWAN, probe PortMapProbe, proto string, port uint16) PortMapEntry {
	svc := probe.UPnPService
	if svc.ControlURL == "" {
		return PortMapEntry{State: PortMapPortUnknown}
	}
	out, err := c.soapCall(ctx, wan, svc.ControlURL, svc.ServiceType, "GetSpecificPortMappingEntry", portArgs(proto, port))
	if soapCode(err) == soapNoSuchEntry {
		return PortMapEntry{State: PortMapPortFree}
	}
	client, perr := netip.ParseAddr(xmlText(out, "NewInternalClient"))
	if err != nil || perr != nil || client.IsUnspecified() {
		return PortMapEntry{State: PortMapPortUnknown}
	}
	e := PortMapEntry{State: PortMapPortTaken, Client: client, Description: xmlText(out, "NewPortMappingDescription")}
	if p, err := strconv.ParseUint(xmlText(out, "NewInternalPort"), 10, 16); err == nil {
		e.Port = uint16(p)
	}
	if client == wan.SelfIP {
		e.State = PortMapPortOurs
	}
	return e
}

// listing reads a fresh mapping back. One retry: some routers answer before the
// row is in the table.
func (c *portMapClient) listing(ctx context.Context, wan PortMapWAN, probe PortMapProbe, req PortMapRequest, granted uint16) string {
	for try := 0; ; try++ {
		e := c.Entry(ctx, wan, probe, req.Proto, granted)
		switch {
		case e.State == PortMapPortUnknown:
			return ""
		case e.State == PortMapPortOurs && e.Port == req.InternalPort:
			return PortMapListed
		case try > 0:
			return PortMapMissing
		}
		select {
		case <-ctx.Done():
			return ""
		case <-time.After(300 * time.Millisecond):
		}
	}
}

func (c *portMapClient) upnpMap(ctx context.Context, wan PortMapWAN, probe PortMapProbe, req PortMapRequest) (PortMapLease, error) {
	svc := probe.UPnPService
	if svc.ControlURL == "" {
		return PortMapLease{}, ErrPortMapNoService
	}
	// The external address first, always. A mapping we cannot describe is a
	// mapping we would leave behind on the router forever.
	extIP := probe.ExternalIP
	if !extIP.IsValid() {
		var err error
		if extIP, err = c.upnpExternalIP(ctx, wan, svc); err != nil {
			return PortMapLease{}, err
		}
	}

	granted, permanent := wantExternal(req), req.Permanent
	listed := ""
	if req.Renewal && req.Permanent {
		listed = c.listing(ctx, wan, probe, req, granted)
	}
	if listed != PortMapListed {
		var err error
		if granted, permanent, err = c.upnpAdd(ctx, wan, probe, req); err != nil {
			return PortMapLease{}, err
		}
		listed = c.listing(ctx, wan, probe, req, granted)
	}

	// The router moved us to a different external port. The row we held is
	// still there, still pointed here, and nothing will ever release it.
	if req.Renewal && granted != wantExternal(req) && c.oursOnRouter(ctx, wan, probe, req, wantExternal(req)) {
		_ = c.upnpDelete(ctx, wan, svc.ControlURL, svc.ServiceType, req.Proto, wantExternal(req))
	}

	good, renew := leaseTimes(leaseSecs(req))
	if permanent {
		good, renew = leaseTimes(defaultLeaseSecs)
	}
	return PortMapLease{
		Proto: req.Proto, InternalPort: req.InternalPort,
		External: netip.AddrPortFrom(extIP, granted),
		Method:   "upnp", GoodUntil: good, RenewAfter: renew, Permanent: permanent,
		Epoch:      probe.Epoch,
		ControlURL: svc.ControlURL, ServiceType: svc.ServiceType, Listing: listed,
	}, nil
}

// oursOnRouter says a row may be cleared: it points at us, or we held it and
// the router cannot say. Another device's row is never touched.
func (c *portMapClient) oursOnRouter(ctx context.Context, wan PortMapWAN, probe PortMapProbe, req PortMapRequest, port uint16) bool {
	e := c.Entry(ctx, wan, probe, req.Proto, port)
	switch e.State {
	case PortMapPortOurs:
		return req.Renewal || e.Port == req.InternalPort
	case PortMapPortUnknown:
		return req.Renewal
	}
	return false
}

// upnpAdd makes the mapping and says which outside port it got.
func (c *portMapClient) upnpAdd(ctx context.Context, wan PortMapWAN, probe PortMapProbe, req PortMapRequest) (port uint16, permanent bool, err error) {
	svc := probe.UPnPService
	lease := leaseSecs(req)
	if req.Permanent {
		lease, permanent = 0, true
	}
	add := func(action string, ext uint16) ([]byte, error) {
		return c.soapCall(ctx, wan, svc.ControlURL, svc.ServiceType, action, [][2]string{
			{"NewRemoteHost", ""},
			{"NewExternalPort", strconv.Itoa(int(ext))},
			{"NewProtocol", strings.ToUpper(req.Proto)},
			{"NewInternalPort", strconv.Itoa(int(req.InternalPort))},
			{"NewInternalClient", wan.SelfIP.String()},
			{"NewEnabled", "1"},
			{"NewPortMappingDescription", portMapDescription(req.Description)},
			{"NewLeaseDuration", strconv.FormatUint(uint64(lease), 10)},
		})
	}
	// The permanent-lease routers, and the ones that misreport 725 as 402. Ask
	// forever instead, and re-verify on our own clock.
	forever := func(err error) bool {
		code := soapCode(err)
		if lease == 0 || code != soapOnlyPermLease && code != soapInvalidArgs {
			return false
		}
		lease, permanent = 0, true
		return true
	}

	port = wantExternal(req)
	if strings.HasSuffix(svc.ServiceType, "WANIPConnection:2") && !req.Exact {
		out, err := add("AddAnyPortMapping", port)
		if err != nil && !req.NoPermanent && forever(err) {
			out, err = add("AddAnyPortMapping", port)
		}
		if err == nil {
			if p, perr := strconv.ParseUint(xmlText(out, "NewReservedPort"), 10, 16); perr == nil && p != 0 {
				port = uint16(p)
			}
			return port, permanent, nil
		}
		if soapCode(err) == 0 {
			return 0, false, err
		}
		// Not every v2 router really has it. The old call still works there.
	}

	cleared := false
	for attempt := 0; attempt < 5; attempt++ {
		if _, err = add("AddPortMapping", port); err == nil {
			return port, permanent, nil
		}
		code := soapCode(err)
		busy := errors.Is(err, ErrPortMapTaken)
		if code == soapFailed && !cleared {
			// Some routers say 501 for a port that is in use.
			busy = c.Entry(ctx, wan, probe, req.Proto, port).State == PortMapPortTaken
		}
		switch {
		case req.NoPermanent && lease != 0 && (code == soapOnlyPermLease || code == soapInvalidArgs):
			return 0, false, fmt.Errorf("%w (%w)", ErrPortMapPermanentOnly, err)
		case forever(err):
		case busy && !cleared && c.oursOnRouter(ctx, wan, probe, req, port):
			// Our own row, from last time or from before a restart. Some routers
			// refuse to overwrite it; clearing it keeps the port clients know.
			cleared = true
			_ = c.upnpDelete(ctx, wan, svc.ControlURL, svc.ServiceType, req.Proto, port)
		case busy && !req.Exact:
			// Someone else holds it. Never retry with 0 — that is the spec's
			// wildcard for every port.
			port = uint16(1024 + mrand.IntN(65536-1024))
		case busy:
			return 0, false, fmt.Errorf("%w (%w)", ErrPortMapTaken, err)
		case code == soapSamePort && port != req.InternalPort && !req.Exact:
			port = req.InternalPort
		default:
			return 0, false, err
		}
	}
	return 0, false, fmt.Errorf("upnp map: %w", err)
}
