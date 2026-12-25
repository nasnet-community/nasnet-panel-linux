// Package homevpntest has stand-ins for everything the VPN server's job is made
// of. They work out of the box; Fail makes one call go wrong.
package homevpntest

import (
	"context"
	"fmt"
	"net/netip"
	"slices"
	"sync"

	"github.com/nasnet-community/nasnet-panel-linux/internal/homevpn/domain"
	networkDomain "github.com/nasnet-community/nasnet-panel-linux/internal/network/domain"
)

// The sample home. Documentation addresses only.
var (
	LineAddr    = netip.MustParseAddr("192.168.1.34")
	ModemAddr   = netip.MustParseAddr("192.168.1.1")
	OutsideAddr = netip.MustParseAddr("203.0.113.57")
	VPSAddr     = netip.MustParseAddr("192.0.2.45")
)

const (
	SiteName = "www.example.org"
	HostKey  = "SHA256:sample"
)

// Calls is every call to any of the parts, in order.
type Calls struct {
	mu   sync.Mutex
	list []string
	fail map[string][]error
}

// Fail lets the next call of that method fail once. Twice in a row: call it twice.
func (c *Calls) Fail(method string, err error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.fail == nil {
		c.fail = map[string][]error{}
	}
	c.fail[method] = append(c.fail[method], err)
}

// List is what was called so far, such as "OpenModemPort 443".
func (c *Calls) List() []string {
	c.mu.Lock()
	defer c.mu.Unlock()
	return slices.Clone(c.list)
}

func (c *Calls) note(method string, args ...any) error {
	c.mu.Lock()
	defer c.mu.Unlock()
	line := method
	for _, a := range args {
		line += fmt.Sprintf(" %v", a)
	}
	c.list = append(c.list, line)
	if next := c.fail[method]; len(next) > 0 {
		c.fail[method] = next[1:]
		return next[0]
	}
	return nil
}

// Parts is one of each, with one list of calls.
type Parts struct {
	*Calls
	Xray  *Xray
	Home  *Home
	Sites *Sites
	VPS   *VPS
}

func New() *Parts {
	c := &Calls{}
	return &Parts{
		Calls: c,
		Xray:  &Xray{Calls: c},
		Home: &Home{
			Calls: c,
			Line: domain.LineStatus{InterfaceID: 3, Label: "Home internet", IfName: "enp1s0",
				Address: LineAddr, Gateway: ModemAddr, Outside: OutsideAddr, Up: true, VPNUp: true},
			PublicIP: domain.PublicIPCheck{
				Result: domain.PublicIPModemOpens, LineAddress: LineAddr.String(), Gateway: ModemAddr.String(),
				OutsideAddress: OutsideAddr.String(), OutsideFrom: domain.FromModem, Shared: domain.SharedNo,
				Modem:   domain.ModemCheck{Answered: true, Protocol: "upnp", Name: "Example modem", Port: domain.PortFree},
				Forward: forward(443),
			},
			Modem:    domain.OnModem{OpenedBy: domain.OpenedByPanel, Name: "Example modem", Outside: OutsideAddr},
			Outside:  domain.OutsideReached,
			LastRun:  &networkDomain.SetupRun{Phase: networkDomain.SetupIdle},
			watching: make(chan struct{}),
		},
		Sites: &Sites{Calls: c, Site: domain.Site{Name: SiteName, Dest: SiteName + ":443", FoundIn: domain.FoundNearby, Ms: 9, Keeps: true}},
		VPS: &VPS{
			Calls: c,
			Look: domain.VPSCheck{Result: domain.VPSReady, Address: VPSAddr.String(), HostKey: HostKey,
				System: "Ubuntu 24.04", Arch: "amd64", Firewall: "ufw", Port: 443},
		},
	}
}

func forward(port int) domain.Forward {
	return domain.Forward{Proto: "tcp", FromPort: port, ToAddress: LineAddr.String(), ToPort: port}
}

// Xray keeps the source, so a test can ask it what a build would get.
type Xray struct {
	*Calls
	Source domain.XraySource
}

func (x *Xray) UseHomeVPN(source domain.XraySource) {
	x.mu.Lock()
	defer x.mu.Unlock()
	x.Source = source
}

// Part is what a config for the node would get now.
func (x *Xray) Part(nodeID uint) (domain.XrayPart, bool) {
	x.mu.Lock()
	source := x.Source
	x.mu.Unlock()
	return source.XrayPart(nodeID)
}

func (x *Xray) PushConfigViaAgent(_ context.Context, nodeID uint) error {
	return x.note("PushConfigViaAgent", nodeID)
}

// Home is everything the router's own network does for the job. Set the fields
// before the first call.
type Home struct {
	*Calls
	Line     domain.LineStatus
	PublicIP domain.PublicIPCheck
	Modem    domain.OnModem
	Outside  domain.Outside
	LastRun  *networkDomain.SetupRun
	Verdicts []networkDomain.Verdict // of SetPanelAccess, which then changes nothing
	Dial     domain.DialFunc

	watching  chan struct{}
	watchOnce sync.Once
	known     func() netip.Addr
	changed   func(context.Context, netip.Addr) error
}

// HomeLine never knows the outside address: nobody learned it lately.
func (h *Home) HomeLine(context.Context) (domain.LineStatus, error) {
	err := h.note("HomeLine")
	h.mu.Lock()
	defer h.mu.Unlock()
	line := h.Line
	line.Outside = netip.Addr{}
	return line, err
}

func (h *Home) LookAtHomeLine(context.Context) (domain.LineStatus, error) {
	err := h.note("LookAtHomeLine")
	h.mu.Lock()
	defer h.mu.Unlock()
	return h.Line, err
}

// SetLine changes the line while somebody looks at it.
func (h *Home) SetLine(now domain.LineStatus) {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.Line = now
}

func (h *Home) OverHomeLine(ctx context.Context, line domain.LinePick, do func(context.Context, domain.DialFunc) error) error {
	if err := h.note("OverHomeLine", line.InterfaceID); err != nil {
		return err
	}
	return do(ctx, h.Dial)
}

func (h *Home) CheckPublicIP(_ context.Context, q domain.PublicIPQuestion) (domain.PublicIPCheck, error) {
	err := h.note("CheckPublicIP", q.Port, q.Call)
	return h.PublicIP, err
}

// SetModem changes what the modem says while somebody asks it.
func (h *Home) SetModem(now domain.OnModem) {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.Modem = now
}

func (h *Home) OpenModemPort(_ context.Context, port int) (domain.OnModem, error) {
	err := h.note("OpenModemPort", port)
	h.mu.Lock()
	m := h.Modem
	h.mu.Unlock()
	m.Forward = forward(port)
	return m, err
}

func (h *Home) CloseModemPort(context.Context) error { return h.note("CloseModemPort") }

func (h *Home) CallFromOutside(_ context.Context, to netip.AddrPort, site string) (domain.Outside, error) {
	return h.Outside, h.note("CallFromOutside", to, site)
}

func (h *Home) WatchHomeAddress(ctx context.Context, known func() netip.Addr, changed func(context.Context, netip.Addr) error) {
	h.watchOnce.Do(func() {
		h.known, h.changed = known, changed
		close(h.watching)
	})
	<-ctx.Done()
}

// MoveTo gives the home another public address, once somebody watches. An error
// means that it has to be told again.
func (h *Home) MoveTo(ctx context.Context, now netip.Addr) error {
	<-h.watching
	if h.known() == now {
		return nil
	}
	return h.changed(ctx, now)
}

func (h *Home) SetupRun(context.Context) (*networkDomain.SetupRun, error) {
	return h.LastRun, h.note("SetupRun")
}

func (h *Home) SetPanelAccess(_ context.Context, homeOnly, confirmed bool, _ networkDomain.Caller) (domain.PanelAccess, []networkDomain.Verdict, error) {
	if err := h.note("SetPanelAccess", homeOnly, confirmed); err != nil {
		return domain.PanelAccess{}, nil, err
	}
	if len(h.Verdicts) > 0 && !confirmed {
		return domain.PanelAccess{HomeOnly: !homeOnly}, h.Verdicts, nil
	}
	return domain.PanelAccess{HomeOnly: homeOnly}, nil, nil
}

// Sites finds the same site every time.
type Sites struct {
	*Calls
	Site domain.Site
}

func (s *Sites) FindSite(_ context.Context, q domain.SiteQuery, tell func(domain.SiteSearch)) (domain.Site, error) {
	if err := s.note("FindSite", q.NodeID); err != nil {
		return domain.Site{}, err
	}
	if tell != nil {
		tell(domain.SiteSearch{State: domain.WorkRunning, Stage: s.Site.FoundIn,
			Found: []domain.FoundSite{{Name: s.Site.Name, FoundIn: s.Site.FoundIn, Ms: s.Site.Ms, Keeps: len(q.Keep) == 0 || s.Site.Keeps}}})
	}
	return s.Site, nil
}

func (s *Sites) CheckSite(_ context.Context, q domain.SiteQuery, name string) (domain.Site, error) {
	if err := s.note("CheckSite", q.NodeID, name); err != nil {
		return domain.Site{}, err
	}
	return domain.Site{Name: name, Dest: name + ":443", FoundIn: domain.FoundByHand, Ms: s.Site.Ms, Keeps: s.Site.Keeps}, nil
}

// VPS never notes a login, like the real one.
type VPS struct {
	*Calls
	Look domain.VPSCheck
	// Newer is what the VPS is behind with. What it takes goes off the list.
	Newer []domain.VPSUpdate
	// OwnAddrs is what the install finds.
	OwnAddrs []netip.Addr
	// Holders is what has a port there already.
	Holders map[int]string
}

// LookAtVPS gives no login to a server with another key than a asks for.
func (v *VPS) LookAtVPS(_ context.Context, a domain.VPSAccess, port int) (domain.VPSCheck, error) {
	err := v.note("LookAtVPS", a.Address, port)
	if a.HostKey != "" && a.HostKey != v.Look.HostKey {
		return domain.VPSCheck{Result: domain.VPSHostKeyChanged, Address: a.Address.String(), HostKey: v.Look.HostKey}, err
	}
	look := v.Look
	if port != 0 {
		if look.PortTakenBy = v.Holders[port]; look.PortTakenBy == "" {
			look.Port = port
		}
	}
	return look, err
}

func (v *VPS) InstallOnVPS(_ context.Context, in domain.VPSInstall, tell domain.Progress) (domain.VPSInstalled, error) {
	if err := v.note("InstallOnVPS", in.NodeID, in.Port); err != nil {
		return domain.VPSInstalled{}, err
	}
	if in.Access.HostKey != "" && in.Access.HostKey != v.Look.HostKey {
		return domain.VPSInstalled{}, domain.Fail(domain.CodeVPSHostKey, nil, nil)
	}
	if tell != nil {
		tell("19 of 32 MB", 59)
	}
	return domain.VPSInstalled{Address: in.Access.Address, SSHPort: in.Access.SSHPort, User: in.Access.User,
		HostKey: v.Look.HostKey, NodeID: in.NodeID, AgentPort: 50051, OwnAddrs: v.OwnAddrs}, nil
}

func (v *VPS) RemoveFromVPS(_ context.Context, was domain.VPSInstalled) error {
	return v.note("RemoveFromVPS", was.NodeID)
}

func (v *VPS) CleanCommand(domain.VPSInstalled) string { return "sudo clean-up" }

func (v *VPS) NewerForVPS(_ context.Context, on domain.VPSInstalled, xray string) ([]domain.VPSUpdate, error) {
	err := v.note("NewerForVPS", on.NodeID, xray)
	v.mu.Lock()
	defer v.mu.Unlock()
	return slices.Clone(v.Newer), err
}

func (v *VPS) UpdateVPS(_ context.Context, on domain.VPSInstalled, u domain.VPSUpdate, tunnelID uint) error {
	if err := v.note("UpdateVPS", on.NodeID, tunnelID, u.Part, u.To); err != nil {
		return err
	}
	v.mu.Lock()
	defer v.mu.Unlock()
	v.Newer = slices.DeleteFunc(v.Newer, func(n domain.VPSUpdate) bool { return n == u })
	return nil
}
