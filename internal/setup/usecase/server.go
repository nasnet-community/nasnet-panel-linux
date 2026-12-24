package usecase

import (
	"context"
	"errors"
	"fmt"
	"net/netip"
	"slices"
	"strings"
	"sync"
	"time"
	"unicode"

	accountDomain "github.com/nasnet-community/nasnet-panel-linux/internal/account/domain"
	coreDomain "github.com/nasnet-community/nasnet-panel-linux/internal/core/domain"
	nodeDomain "github.com/nasnet-community/nasnet-panel-linux/internal/node/domain"
	settingDomain "github.com/nasnet-community/nasnet-panel-linux/internal/setting/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/setup/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/setup/system"
	sniDomain "github.com/nasnet-community/nasnet-panel-linux/internal/sni/domain"
	subDomain "github.com/nasnet-community/nasnet-panel-linux/internal/subscription/domain"
	subUsecase "github.com/nasnet-community/nasnet-panel-linux/internal/subscription/usecase"
	wgDomain "github.com/nasnet-community/nasnet-panel-linux/internal/wireguard/domain"
	wgUsecase "github.com/nasnet-community/nasnet-panel-linux/internal/wireguard/usecase"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/publicaddr"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/xray/realitydest"
)

const (
	defaultPersonName = "My phone"
	maxPersonName     = 100
	maxDays           = 36500
	// rulePortTaken doesn't stop an apply: the run says who holds the port and
	// offers a free one.
	rulePortTaken = "port_taken"
	// maxRefused: a firewall that refuses this many ports refuses all of them.
	maxRefused = 5
)

// acmePort is where a certificate is asked for, and again at each renewal.
var acmePort = system.Port{Number: 80, Proto: "tcp"}

// The parts of the panel the setup builds with.
type (
	Nodes interface {
		LocalNodeID() uint
		GetNode(ctx context.Context, id uint) (*nodeDomain.Node, error)
		AddInbound(ctx context.Context, in *nodeDomain.Inbound) error
		DeleteInbound(ctx context.Context, id uint) error
		GetInbound(ctx context.Context, id uint) (*nodeDomain.Inbound, error)
		ListInbounds(ctx context.Context, nodeID uint) ([]*nodeDomain.Inbound, error)
		CheckRealityDest(ctx context.Context, nodeID uint, s *nodeDomain.RealitySettings) (*realitydest.Report, error)
	}
	// Tunnels are SSH and the Telegram proxy.
	Tunnels interface {
		GetInbound(ctx context.Context, id uint) (*coreDomain.CoreInbound, error)
		ListInbounds(ctx context.Context, nodeID uint) ([]*coreDomain.CoreInbound, error)
	}
	Subscriptions interface {
		CreateManual(ctx context.Context, req *subUsecase.ManualSubscriptionRequest) (*subDomain.Subscription, []string, error)
		GetByID(ctx context.Context, id uint) (*subDomain.Subscription, error)
		ListAllSubscriptions(ctx context.Context, status string, offset, limit int) ([]*subDomain.Subscription, error)
		GetSubscriptionConfig(ctx context.Context, linkKey string) (*subUsecase.SubscriptionConfigResult, error)
	}
	Remover interface {
		DeleteSubscription(ctx context.Context, id uint) error
	}
	Accounts interface {
		ListAccountsBySubscription(ctx context.Context, subID uint) ([]*accountDomain.Account, error)
	}
	Devices interface {
		CreateDevice(ctx context.Context, subID uint, in wgUsecase.CreateDeviceInput) (*wgUsecase.DeviceConfig, error)
		RemoveDevice(ctx context.Context, subID, deviceID uint) error
		ListDevices(ctx context.Context, subID uint) ([]*wgDomain.WGPeer, error)
	}
	Certificates interface {
		IssueCertHTTP01(ctx context.Context, name, domainName string) (*sniDomain.SNI, error)
		GetByDomain(ctx context.Context, domainName string) (*sniDomain.SNI, error)
		List(ctx context.Context) ([]*sniDomain.SNI, error)
		RenewCertificate(ctx context.Context, id uint) error
		Delete(ctx context.Context, id uint) error
	}
	Firewall interface {
		Detect(ctx context.Context) system.Tool
		Missing(ctx context.Context, tool system.Tool, p system.Port) ([]system.Rule, error)
		Add(ctx context.Context, r system.Rule) error
		Remove(ctx context.Context, r system.Rule) error
	}
	Ports interface {
		Holder(p system.Port) (string, bool)
		Answers(ctx context.Context, p system.Port, sni string) error
	}
	PacketCounter interface {
		Packets(ctx context.Context, p system.Port) int64
		Stop()
		Clean()
	}
)

type ServerDeps struct {
	// Base outlives the request: an apply goes on when the browser leaves.
	Base     context.Context
	Role     domain.Role
	State    *StateService
	Address  *AddressService
	Settings settingDomain.SettingUsecase
	Repo     settingDomain.SettingRepository
	BaseURL  string

	Nodes    Nodes
	Tunnels  Tunnels
	Subs     Subscriptions
	Remove   Remover
	Accounts Accounts
	Devices  Devices
	Certs    Certificates
	Firewall Firewall
	Ports    Ports
	Counter  PacketCounter
	// TryLink connects to site through a person's link, without moving any data.
	TryLink func(ctx context.Context, link, site string) error
	// Waits is whether site, without a link, takes a connection and keeps it open.
	Waits func(ctx context.Context, site string) error
	// Queued says if the queue still has work for a person's connections.
	Queued func(ctx context.Context, subID uint) (bool, error)
	Online func(email string, nodeID uint) bool
	Now    func() time.Time
}

// ServerSetup turns the wizard's answers on a VPN server into a working
// connection and its first person.
type ServerSetup struct {
	d     ServerDeps
	cover *coverPicker

	stopWait   time.Duration
	portsEvery time.Duration
	linkEvery  time.Duration

	mu      sync.Mutex
	run     domain.ServerRun
	first   map[uint]arrival // people who got through
	stopped bool
	// certifying: a certificate is being made without a run.
	certifying bool
	cancel     context.CancelFunc // of the work under way
	done       chan struct{}      // closed when it is over, its undo too

	books sync.Mutex // one change of the ledger and its ports at a time
	keep  []int      // ports of the panel itself
}

func NewServerSetup(d ServerDeps) *ServerSetup {
	if d.Base == nil {
		d.Base = context.Background()
	}
	if d.Now == nil {
		d.Now = time.Now
	}
	s := &ServerSetup{
		d: d, stopWait: stopTimeout, portsEvery: portsEvery, linkEvery: time.Second,
		first: map[uint]arrival{}, run: domain.ServerRun{Phase: domain.PhaseIdle, Steps: []domain.RunStep{}},
	}
	s.cover = &coverPicker{check: func(ctx context.Context, site string) (*realitydest.Report, error) {
		return d.Nodes.CheckRealityDest(ctx, d.Nodes.LocalNodeID(), &nodeDomain.RealitySettings{Dest: site + ":443", ServerNames: []string{site}})
	}}
	return s
}

func reject(rule, field, message string) domain.Verdict {
	return domain.Verdict{Rule: rule, Level: domain.LevelReject, Field: field, Message: message}
}

func warn(rule, field, message string) domain.Verdict {
	return domain.Verdict{Rule: rule, Level: domain.LevelWarn, Field: field, Message: message}
}

// Plan says what an apply would do. It changes nothing.
func (s *ServerSetup) Plan(ctx context.Context, req domain.ServerSetupRequest) (*domain.ServerPlan, error) {
	p := &domain.ServerPlan{Address: req.Address, Person: req.Person, Verdicts: []domain.Verdict{}}
	p.Connection = domain.PlannedConnection{Type: req.Connection.Type, Port: req.Connection.Port}
	p.Firewall = domain.PlannedFirewall{Tool: string(system.ToolNone), Opens: []string{}}

	s.planAddress(ctx, p)
	planPerson(p)
	conn, ok := connections[p.Connection.Type]
	if !ok {
		p.Verdicts = append(p.Verdicts, reject("connection_type", "connection.type", "Pick one of the connection types."))
		return p, nil
	}
	if p.Connection.Type == domain.TypeHysteria2 && p.Address.Kind != domain.KindDomain {
		p.Verdicts = append(p.Verdicts, reject("needs_domain", "connection.type", "Hysteria2 needs a domain of your own, for its certificate."))
	}
	if err := s.planPort(ctx, p, conn); err != nil {
		return nil, err
	}
	s.planFirewall(ctx, p, conn)
	// The slow check comes last, and only when nothing else is in the way.
	if p.Connection.Type == domain.TypeVLESSReality && !p.Rejected() {
		site, err := s.cover.pick(ctx)
		if err != nil {
			p.Verdicts = append(p.Verdicts, reject("cover_site", "connection.type",
				"VLESS with REALITY borrows the look of a well-known site, and none of them answered this server. Check that the server can open foreign sites, or pick another connection type."))
		}
		p.Connection.Target = site
	}
	return p, nil
}

func (s *ServerSetup) planAddress(ctx context.Context, p *domain.ServerPlan) {
	add := func(v domain.Verdict) { p.Verdicts = append(p.Verdicts, v) }
	value := strings.TrimSpace(p.Address.Value)
	switch p.Address.Kind {
	case domain.KindIP:
		ip, err := netip.ParseAddr(value)
		if err != nil || !ip.Unmap().Is4() || publicaddr.IsLoopback(ip.String()) {
			add(reject("address", "address.value", "Use an IPv4 address or a domain."))
			return
		}
		p.Address.Value = ip.Unmap().String()
		if !publicaddr.IsPublic(ip) {
			add(warn("address_private", "address.value", "This address only works inside its own network. People outside can't reach it."))
		}
	case domain.KindDomain:
		name, wrong := s.leadsHere(ctx, value)
		p.Address.Value = name
		if wrong != nil {
			add(*wrong)
		}
		if p.Rejected() {
			return
		}
		p.Certificate = s.usableCert(ctx, name) == nil
		if p.Certificate {
			if name, held := s.d.Ports.Holder(acmePort); held {
				add(reject("port_80", "address.value", fmt.Sprintf("Making the certificate needs port 80 for a moment, and %s uses it.", holderName(name))))
			}
		}
	default:
		add(reject("address", "address.kind", "Pick this server's address or a domain."))
	}
}

// leadsHere cleans a domain up and says what is wrong when it leads elsewhere.
func (s *ServerSetup) leadsHere(ctx context.Context, value string) (name string, wrong *domain.Verdict) {
	here := s.d.Address.Address(ctx)
	c := s.d.Address.checkDomain(ctx, value, here)
	var v domain.Verdict
	switch {
	case c.State == domain.DomainInvalid:
		v = reject("domain", "address.value", "This isn't a domain name people can open.")
	case c.State == domain.DomainNotFound:
		v = reject("domain", "address.value", c.Domain+" doesn't lead anywhere yet.")
	case c.State == domain.DomainHere:
		return c.Domain, nil
	case !publicaddr.Reachable(here.IP):
		// Behind a NAT we can't see through; they may well be right.
		v = warn("domain", "address.value", fmt.Sprintf("%s points to %s. Make sure that is this server.", c.Domain, strings.Join(c.Addresses, ", ")))
	case c.State == domain.DomainProxied:
		v = reject("domain", "address.value", c.Domain+" goes through a proxy. Turn the proxy off for this record.")
	default:
		v = reject("domain", "address.value", fmt.Sprintf("%s points to %s, not to this server.", c.Domain, strings.Join(c.Addresses, ", ")))
	}
	return c.Domain, &v
}

func planPerson(p *domain.ServerPlan) {
	name := strings.TrimSpace(p.Person.Name)
	if name == "" {
		name = defaultPersonName
	}
	p.Person.Name = name
	if len([]rune(name)) > maxPersonName || strings.ContainsFunc(name, unicode.IsControl) {
		p.Verdicts = append(p.Verdicts, reject("person_name", "person.name", "Use a shorter name."))
	}
	if p.Person.DataLimitBytes < 0 {
		p.Verdicts = append(p.Verdicts, reject("person_data", "person.data_limit_bytes", "The data limit can't be below zero."))
	}
	if p.Person.Days < 0 || p.Person.Days > maxDays {
		p.Verdicts = append(p.Verdicts, reject("person_days", "person.days", "Use a number of days between 0 and 36500."))
	}
}

func (s *ServerSetup) planPort(ctx context.Context, p *domain.ServerPlan, conn connection) error {
	port := p.Connection.Port
	if port < 0 || port > 65535 {
		p.Verdicts = append(p.Verdicts, reject("port", "connection.port", "Use a port between 1 and 65535."))
		return nil
	}
	inbounds, err := s.d.Nodes.ListInbounds(ctx, s.d.Nodes.LocalNodeID())
	if err != nil {
		return fmt.Errorf("read the connections of this server: %w", err)
	}
	if port == 0 {
		p.Connection.Chosen = true
		if p.Connection.Port = s.freePort(ctx, conn, inbounds, 0); p.Connection.Port == 0 {
			p.Verdicts = append(p.Verdicts, reject("port", "connection.port", "No free port was found. Type one."))
		}
		return nil
	}
	if holder, held := s.portHolder(conn, inbounds, port); held {
		p.Verdicts = append(p.Verdicts, reject(rulePortTaken, "connection.port", portTaken(port, holder)))
	}
	return nil
}

func portTaken(port int, holder string) string {
	if holder == "" {
		return fmt.Sprintf("Port %d is already used by another program on this server.", port)
	}
	return fmt.Sprintf("Port %d is already used by another program on this server: %s.", port, holder)
}

func holderName(name string) string {
	if name == "" {
		return "another program"
	}
	return name
}

// portHolder names what is on the port: a connection of this panel, running or
// not, or another program.
func (s *ServerSetup) portHolder(conn connection, inbounds []*nodeDomain.Inbound, port int) (string, bool) {
	for _, in := range inbounds {
		if in.ListensOn(port) && slices.ContainsFunc(inboundProtos(in), func(p string) bool { return slices.Contains(conn.protos, p) }) {
			if in.Remark != "" {
				return in.Remark, true
			}
			return in.Tag, true
		}
	}
	for _, p := range conn.on(port) {
		if name, held := s.d.Ports.Holder(p); held {
			return name, true
		}
	}
	return "", false
}

// PortHolder names what is on a TCP port, empty for a free one, and another port
// that is free. The connection "but" may keep its own.
func (s *ServerSetup) PortHolder(ctx context.Context, port int, but uint) (holder string, free int, err error) {
	inbounds, err := s.d.Nodes.ListInbounds(ctx, s.d.Nodes.LocalNodeID())
	if err != nil {
		return "", 0, err
	}
	conn, mine := connections[domain.TypeVLESSReality], false
	inbounds = slices.DeleteFunc(slices.Clone(inbounds), func(in *nodeDomain.Inbound) bool {
		if in.ID != but || but == 0 {
			return false
		}
		mine = in.ListensOn(port)
		return true
	})
	name, held := s.portHolder(conn, inbounds, port)
	if !held || (mine && strings.HasPrefix(name, "xray")) {
		return "", 0, nil
	}
	return holderName(name), s.freePort(ctx, conn, inbounds, port), nil
}

// freePort finds a port nothing holds, one the firewall has no rule against if
// there is any.
func (s *ServerSetup) freePort(ctx context.Context, conn connection, inbounds []*nodeDomain.Inbound, not int) int {
	candidates := slices.Clone(conn.ports)
	for p := 20443; p < 20543; p++ {
		candidates = append(candidates, p)
	}
	tool := system.ToolNone
	if s.d.Role != domain.RoleRouter {
		tool = s.d.Firewall.Detect(ctx)
	}
	refused := []int{}
	for _, p := range candidates {
		if _, held := s.portHolder(conn, inbounds, p); p == not || held {
			continue
		}
		if !s.refuses(ctx, tool, conn.on(p)) {
			return p
		}
		if refused = append(refused, p); len(refused) == maxRefused {
			break
		}
	}
	if len(refused) > 0 {
		return refused[0]
	}
	return 0
}

// refuses is whether this server's owner closed one of ports on purpose.
func (s *ServerSetup) refuses(ctx context.Context, tool system.Tool, ports []system.Port) bool {
	return slices.ContainsFunc(ports, func(p system.Port) bool {
		_, err := s.d.Firewall.Missing(ctx, tool, p)
		return errors.Is(err, system.ErrDenied)
	})
}

func (s *ServerSetup) planFirewall(ctx context.Context, p *domain.ServerPlan, conn connection) {
	// A router's firewall opens the ports of its connections by itself.
	if s.d.Role == domain.RoleRouter {
		return
	}
	tool := s.d.Firewall.Detect(ctx)
	p.Firewall.Tool = string(tool)
	if tool == system.ToolNone || p.Connection.Port == 0 {
		return
	}
	var byHand []string
	for _, port := range s.opens(p, conn) {
		if _, err := s.d.Firewall.Missing(ctx, tool, port); errors.Is(err, system.ErrUnreadable) {
			byHand = append(byHand, tool.ByHand(port))
			continue
		}
		p.Firewall.Opens = append(p.Firewall.Opens, port.String())
	}
	if len(byHand) > 0 {
		p.Verdicts = append(p.Verdicts, warn("firewall_unreadable", "firewall.tool", cantRead(tool, byHand)))
	}
}

func cantRead(tool system.Tool, byHand []string) string {
	return fmt.Sprintf("%s on this server couldn't be read, so the panel can't open the port. Open it by hand: %s", tool, strings.Join(byHand, " && "))
}

func (s *ServerSetup) opens(p *domain.ServerPlan, conn connection) []system.Port {
	ports := conn.on(p.Connection.Port)
	if p.Certificate {
		ports = append(ports, acmePort)
	}
	return ports
}
