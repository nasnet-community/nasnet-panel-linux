package usecase

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/netip"
	"os"
	"path/filepath"
	"slices"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/nasnet-community/nasnet-panel-linux/internal/network/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/network/repository"
	"github.com/nasnet-community/nasnet-panel-linux/internal/network/system"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/agent"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/dnsforward"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/dohboot"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/events"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/feed"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/geoip"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/logger"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/netmark"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/nft"
	"gorm.io/gorm"
)

const defaultMgmtCIDR = "192.168.99.1/24"

// Written once at role assignment, then frozen — renderAll never rewrites it.
const mgmtFileName = "40-nasnet-mgmt.network"

// InterfaceView is one NIC as the UI sees
type InterfaceView struct {
	WAN domain.WANConfig `json:"wan"`
	agent.NetInterface
	ID       uint             `json:"id"`
	Role     string           `json:"role"`
	Slot     string           `json:"slot"`
	Label    string           `json:"label"`
	Present  bool             `json:"present"`
	Healthy  bool             `json:"healthy"`
	Verdicts []domain.Verdict `json:"verdicts,omitempty"`
}

type UplinkView struct {
	IfName     string   `json:"if_name"`
	Slot       string   `json:"slot"`
	Label      string   `json:"label"`
	Table      int      `json:"table"`
	Addrs      []string `json:"addrs"`
	Gateway    string   `json:"gateway"`
	Healthy    bool     `json:"healthy"`
	Verdict    string   `json:"verdict"`
	ForceState string   `json:"force_state"`
}

type StateView struct {
	PendingRequestID    string            `json:"pending_request_id,omitempty"`
	LastApplyRequestID  string            `json:"last_apply_request_id,omitempty"`
	LastApplyID         uint              `json:"last_apply_id"`
	LastApplyPhase      domain.ApplyPhase `json:"last_apply_phase"`
	LastApplyError      string            `json:"last_apply_error,omitempty"`
	RouterMode          bool              `json:"router_mode"`
	TakeoverDone        bool              `json:"takeover_done"`
	Warnings            []string          `json:"warnings"`
	Uplinks             []UplinkView      `json:"uplinks"`
	PendingPlanID       uint              `json:"pending_plan_id"`
	ConfirmDeadlineUnix int64             `json:"confirm_deadline_unix"`
	// ConfirmSecondsLeft is for a countdown: the two clocks may not agree.
	ConfirmSecondsLeft int64 `json:"confirm_seconds_left"`
	// Kept out of the uplink's Healthy: that loop withdraws routes, and a dead
	// tunnel is the wrong reason to.
	VPN VPNStateView `json:"vpn"`
	// Setup is which lines this home has, read from the roles.
	Setup domain.SetupKind `json:"setup"`
}

// VPNStateView is enough for a chip on the uplink card; the detail is a tab away.
type VPNStateView struct {
	Active    bool `json:"active"`
	Connected bool `json:"connected"`
}

type PlanView struct {
	Ops      []string         `json:"ops"`
	Verdicts []domain.Verdict `json:"verdicts"`
}

type ApplyView struct {
	PlanID              uint     `json:"plan_id"`
	ConfirmDeadlineUnix int64    `json:"confirm_deadline_unix"`
	ConfirmSecondsLeft  int64    `json:"confirm_seconds_left"`
	Ops                 []string `json:"ops"`
}

type NetworkUsecase interface {
	Enumerate(ctx context.Context) ([]InterfaceView, error)
	State(ctx context.Context) (*StateView, error)
	Groups(ctx context.Context) ([]domain.WANGroup, error)
	Plan(ctx context.Context, req domain.ChangeRequest) (*PlanView, error)
	Apply(ctx context.Context, req domain.ChangeRequest) (*ApplyView, error)
	Confirm(ctx context.Context, planID uint) error
	Rollback(ctx context.Context) error
	RollbackPlan(ctx context.Context, planID uint) error
	// PanelAnswers gives a change that waited through a reboot its window again.
	PanelAnswers(ctx context.Context) error
	Reconcile(ctx context.Context) error
	StartHealthLoop(ctx context.Context, interval time.Duration)
	// SetHealthConfig swaps the probe config; live-reloaded from settings.
	SetHealthConfig(cfg HealthConfig)
	// HealthState reports the probe ladder; assembly only, never dials.
	HealthState(ctx context.Context) (*HealthView, error)
	SetUplinkForce(ctx context.Context, key, state string) error
	// StartRangesRefreshLoop keeps the domestic prefix list current, week by week.
	StartRangesRefreshLoop(ctx context.Context)
	// StartPortMapLoop keeps upstream port mappings alive. Zero uses 30s.
	StartPortMapLoop(ctx context.Context, interval time.Duration)
	// StopPortMap waits for the loop's shutdown release to finish.
	StopPortMap(ctx context.Context)
	// Upstream port mapping: status is assembly only, the rest is CRUD.
	PortMapStatus(ctx context.Context) (*PortMapStatusView, error)
	ForcePortMapProbe(ctx context.Context)
	ListPortMapRules(ctx context.Context) ([]domain.PortMapRule, error)
	CreatePortMapRule(ctx context.Context, r domain.PortMapRule, confirmed bool) ([]domain.Verdict, error)
	UpdatePortMapRule(ctx context.Context, r domain.PortMapRule, confirmed bool) ([]domain.Verdict, error)
	DeletePortMapRule(ctx context.Context, id uint) error
	RefreshDomesticRanges(ctx context.Context) error
	// The domestic list on the page, and the addresses added to it by hand.
	DomesticList(ctx context.Context) (*DomesticListView, error)
	UpdateDomesticList(ctx context.Context) error
	SaveDomesticAddr(ctx context.Context, a domain.DomesticAddr) error
	DeleteDomesticAddr(ctx context.Context, id uint) error
	// IsDomesticAddr reports whether addr falls in the LAN split's domestic ranges.
	IsDomesticAddr(ctx context.Context, addr netip.Addr) bool
	DomesticPrefixes(ctx context.Context) []netip.Prefix
	SetLabel(ctx context.Context, key, label string) error
	IngressUplinkIfName() string
	RouterWANs(ctx context.Context) []RouterWANView

	GetLAN(ctx context.Context) (*LANView, error)
	UpdateLAN(ctx context.Context, cfg domain.LANConfig) ([]domain.Verdict, *ApplyView, error)

	// The whole router setup in one change. Only one runs at a time.
	PlanSetup(ctx context.Context, req domain.SetupRequest) (*SetupPlanView, error)
	ApplySetup(ctx context.Context, req domain.SetupRequest) ([]domain.Verdict, *domain.SetupRun, error)
	SetupRun(ctx context.Context) (*domain.SetupRun, error)
	CurrentSetup(ctx context.Context) (*domain.SetupRequest, error)
	ConfirmSetup(ctx context.Context, planID uint) error
	UndoSetup(ctx context.Context) (*domain.SetupRun, error)
	// ConfirmByToken keeps the waiting setup with its one-time token.
	ConfirmByToken(ctx context.Context, token string) error
	StartSetupWatch(ctx context.Context)
	StopSetup(ctx context.Context) error

	// Radios and ScanWifi read; the rest ride the apply, since an AP or a new
	// uplink can lock the operator out.
	Radios(ctx context.Context) ([]RadioView, error)
	EnableAP(ctx context.Context, cfg domain.WifiConfig) ([]domain.Verdict, *ApplyView, error)
	DisableWifi(ctx context.Context, key string) (*ApplyView, error)
	DisableHomeWifi(ctx context.Context) (*ApplyView, error)
	// WifiPassword is for the join code; the handler audits it.
	WifiPassword(ctx context.Context, key string) (*WifiPasswordView, error)
	// The networks next to the home's own, on the same cards.
	ListWifiNetworks(ctx context.Context) ([]WifiNetworkView, error)
	SaveWifiNetwork(ctx context.Context, n domain.WifiNetwork) ([]domain.Verdict, *ApplyView, error)
	DeleteWifiNetwork(ctx context.Context, id uint) (*ApplyView, error)
	WifiNetworkPassword(ctx context.Context, id uint) (*WifiPasswordView, error)
	WifiClients(ctx context.Context) ([]WifiClient, error)
	ScanWifi(ctx context.Context, key string) ([]system.WifiNetwork, error)
	ConnectWifi(ctx context.Context, key, ssid, psk string) (*ApplyView, error)

	// Finding the lines before any port has a role. peer is the browser's
	// address, whose port is never touched. StopDetect runs before every apply.
	StartDetect(ctx context.Context, force bool, peer string) (*DetectView, error)
	DetectState(ctx context.Context, peer string) (*DetectView, error)
	StopDetect(ctx context.Context) error
	CleanDetect(ctx context.Context) error
	ScanSetupWifi(ctx context.Context, id uint) ([]SetupWifiNetwork, error)
	JoinSetupWifi(ctx context.Context, id uint, ssid, psk, peer string) (*DetectView, error)
	LeaveSetupWifi(ctx context.Context) error

	// ListDevices reports what is on the LAN bridge. Derived per request; the
	// only stored part is the operator's name for a device.
	ListDevices(ctx context.Context) (*LANDeviceList, error)
	SetDeviceLabel(ctx context.Context, mac, label string) error

	// Enable, use and disable ride the apply pipeline, and so does an edit or a
	// delete of one that is on. Role changes only redistribute flows, and the
	// rest is storage.
	ListVPNProfiles(ctx context.Context) ([]VPNProfileView, error)
	CreateVPNProfile(ctx context.Context, req CreateVPNProfileRequest) (*VPNProfileView, error)
	UpdateVPNProfile(ctx context.Context, id uint, req CreateVPNProfileRequest) (*VPNProfileView, []domain.Verdict, *ApplyView, error)
	DeleteVPNProfile(ctx context.Context, id uint) (*ApplyView, error)
	ResetVPNTraffic(ctx context.Context, id uint) error
	ParseVPNInput(ctx context.Context, raw string) (*domain.WireGuardConfig, []domain.Verdict, error)
	GenerateVPNKeypair() (priv, pub string, err error)
	EnableVPNProfile(ctx context.Context, id uint, role domain.VPNRole) ([]domain.Verdict, *ApplyView, error)
	UseVPNProfile(ctx context.Context, id uint) ([]domain.Verdict, *ApplyView, error)
	DisableVPNProfile(ctx context.Context, id uint) ([]domain.Verdict, *ApplyView, error)
	SetVPNRole(ctx context.Context, id uint, role domain.VPNRole) error
	SetVPNProfileRole(ctx context.Context, id uint, priority, weight int) error
	SetVPNProfileTransport(ctx context.Context, id uint, uplinkKey string) error
	SetPoolStrategy(ctx context.Context, strategy string) error
	SetPoolOrder(ctx context.Context, ids []uint) error
	VPNStatus(ctx context.Context) (*VPNPoolStatusView, error)

	// The free NasNet VPN. A claim fetches and stores it; turning it on is the
	// same EnableVPNProfile as any other.
	NasNetVPN(ctx context.Context) (*NasNetVPNView, error)
	ClaimNasNetVPN(ctx context.Context) (*NasNetVPNView, error)
	ClaimNasNetVPNNow(ctx context.Context) (*VPNProfileView, error)
	StopNasNetVPN(ctx context.Context) error
	StartNasNetLoop(ctx context.Context)

	// The dashboard: what works now, what moved, and when it didn't work.
	Overview(ctx context.Context) (*OverviewView, error)
	History(ctx context.Context, hours int) (*HistoryView, error)
	EventsFeed(ctx context.Context, limit int) ([]feed.Event, error)
	RetryVPN(ctx context.Context) (*VPNRetryView, error)
	FlushTraffic(ctx context.Context)

	// The flow page. All read-only: nothing here touches a packet.
	FlowGraph(ctx context.Context) (*FlowView, error)
	TraceFlow(ctx context.Context, req TraceRequest) (*TraceView, error)
	FlowConns(ctx context.Context) (*FlowConnsView, error)
	RecentNetworkEvents(ctx context.Context) ([]events.Event, error)

	ListPortForwards(ctx context.Context) ([]domain.PortForward, error)
	CreatePortForward(ctx context.Context, pf domain.PortForward, confirmed bool) ([]domain.Verdict, error)
	UpdatePortForward(ctx context.Context, pf domain.PortForward, confirmed bool) ([]domain.Verdict, error)
	DeletePortForward(ctx context.Context, id uint) error

	// The DNS page. Who is asked goes through the confirm, the rest applies at once.
	DNS(ctx context.Context) (*DNSView, error)
	DNSStatus(ctx context.Context) (*DNSStatusView, error)
	SetDNSServers(ctx context.Context, req DNSChange) ([]domain.Verdict, *ApplyView, error)
	TryDNSServer(ctx context.Context, group domain.DNSGroup, spec string) ([]dnsforward.Reply, error)
	TestDNS(ctx context.Context, name string) (*DNSTestView, error)
	ClearDNSCache(ctx context.Context) error
	SaveDNSRecord(ctx context.Context, rec domain.DNSRecord) error
	DeleteDNSRecord(ctx context.Context, id uint) error
	SetAdBlock(ctx context.Context, on bool) error
	RefreshAdList(ctx context.Context) error
	StartAdListLoop(ctx context.Context)

	// OnInboundsChanged re-derives filter_in. Called from the inbound
	// create/update/delete paths so an accept cannot drift from its inbound.
	OnInboundsChanged(ctx context.Context) error
}

type Deps struct {
	IfRepo    repository.InterfaceRepository
	GroupRepo repository.GroupRepository
	ApplyRepo repository.ApplyRepository
	LANRepo   repository.LANRepository
	// DNSRepo holds the DNS page. Nil means Automatic, with no names of its own.
	DNSRepo repository.DNSRepository
	// DomesticRepo holds addresses added to the domestic list. Nil means none.
	DomesticRepo repository.DomesticAddrRepository
	PFRepo       repository.PortForwardRepository
	// WifiRepo holds the per-radio AP and station intent. Nil means no wifi.
	WifiRepo repository.WifiRepository
	// WifiNetworks holds the networks next to the home's own. Nil means none.
	WifiNetworks repository.WifiNetworkRepository
	// DeviceLabels is optional: with no storage the device list still renders,
	// it just carries no operator-assigned names.
	DeviceLabels repository.DeviceLabelRepository
	// VPNRepo holds the profiles. Nil means nothing can be active, so the
	// foreign group blackholes.
	VPNRepo repository.VPNRepository
	// NasNetRepo holds the claim of the free VPN. Nil turns the feature off.
	NasNetRepo repository.NasNetRepository
	// NasNetDeviceID signs this machine's ID. Nil means the build can't.
	NasNetDeviceID func() (string, error)
	// NasNetAPI asks for the account. Nil uses the live API; injected in tests.
	NasNetAPI NasNetAPI
	// Nil keeps the strategy for this process only.
	PoolSettings PoolSettings
	// WG owns the tunnel interface. Nil uses the live kernel; injected in tests.
	WG system.WGDevice
	// DoH resolves the endpoint hostname before any tunnel exists. Nil uses the
	// bootstrap resolvers.
	DoH dohboot.Resolver
	// Devices reads the bridge. Nil uses the live system; injected in tests.
	Devices system.DeviceSource
	// Nftr reads live kernel nftables state for the flow page. Nil execs nft.
	Nftr system.NftReader
	// Flow reads conntrack and interface counters. Nil uses the live kernel.
	Flow system.FlowSource
	// Prober dials the internet-layer targets. Nil uses the live kernel.
	Prober TargetProber
	// Links sets a line's packet size and MAC. Nil uses the live kernel.
	Links system.LinkTuner
	// Lines and Air look for lines and listen for networks before a port has a
	// role. Nil uses the live system.
	Lines system.LineKernel
	Air   system.Air
	// RadioProber and Station drive the radios. Both nil off Linux and in tests,
	// where V11/V12 then read every radio as incapable, which fails closed.
	RadioProber system.RadioProber
	Station     system.StationClient
	// WifiWatch says what the Wi-Fi really does. Nil means nobody can tell.
	WifiWatch system.WifiWatch
	// Events is the flow page's timeline history. Nil means no history.
	Events     *events.Recorder
	Backend    system.Backend
	Nft        *nft.Manager
	Agent      agent.InterfaceLister
	Paths      system.Paths
	RouterMode bool
	EventBus   *events.EventBus
	// PanelPort is the port filter_in must keep open, or the operator is
	// locked out of the box they just firewalled.
	PanelPort int
	// HubPort is the reverse-mode node hub's port, 0 when the hub is off.
	HubPort int
	// Inbounds is optional: with no source, filter_in stays off rather than
	// dropping every VPN it does not know about.
	Inbounds InboundSource
	// TrafficRepo keeps traffic by the hour. Nil keeps it in memory only.
	TrafficRepo repository.TrafficRepository
	// PingGateway times one ping to a line's gateway. Nil uses the live kernel.
	PingGateway func(ctx context.Context, ifName, gateway string) (time.Duration, error)
	// OtherEvents adds what the rest of the panel did to the dashboard's list.
	OtherEvents func(ctx context.Context, limit int) ([]feed.Event, error)
	// PortMapRepo holds the operator's upstream mapping rules. Nil means none.
	PortMapRepo repository.PortMapRepository
	// PortMap asks the upstream router for mappings. Nil uses the live client.
	PortMap system.PortMapper

	// RangesURL is where the prefix list refreshes from; empty means the default.
	RangesURL string
	// RangesClient carries the fetch. Supplied so it can be routed like every
	// other outbound the panel makes.
	RangesClient *http.Client

	// TunnelEnds says where this router's own tunnels go over the domestic
	// lines. Nil means there are none.
	TunnelEnds func(ctx context.Context) ([]netip.AddrPort, error)
	// EndTCP ends our connections to those places. Nil uses the live kernel.
	EndTCP func(ctx context.Context, to []netip.AddrPort) (int, error)

	// PanelURL is the panel's full address on a host of this router. Asked late:
	// the port, the secret path and HTTPS are settled after this is built.
	PanelURL func(host string) string
	// SetupState remembers that this router is set up. Nil remembers nothing.
	SetupState domain.StateMarker
	// HomeVPN and HomeVPNState are the VPN server for people away from home. Nil
	// leaves it out of the setup.
	HomeVPN      domain.HomeVPNHook
	HomeVPNState domain.HomeVPNState
}

type networkUsecase struct {
	reconfigureWAN func(context.Context, string) error
	Deps
	applier *system.Applier
	health  *HealthMonitor
	dnsmasq *system.DNSMasq
	dns     dnsKeeper
	hostapd *system.Hostapd

	// The geoip sets are thousands of prefixes; compiling them on every
	// reconcile tick would be waste.
	setsMu sync.Mutex
	// Serialises the two-phase applies; the dead-man marker holds one at a time.
	planMu sync.Mutex
	// portsMu lets one look at the ports write their rows at a time.
	portsMu   sync.Mutex
	lanSets   []nft.Set
	setsBuilt bool
	// listRanges is the size of the list alone, without the ones added by hand.
	listRanges int
	// domesticPrefixes is lanSets' geoip ranges, parsed for IsDomesticAddr.
	domesticPrefixes []netip.Prefix
	// domesticList is the list's download and what it said last.
	domesticList domesticListKeeper

	// lastRolledBack is the revert this process has already reacted to.
	lastRolledBack uint
	// eraseDue: a deleted VPN or an old snapshot may still hold keys.
	eraseDue    atomic.Bool
	start       startState
	ownWifiNext time.Time // when to look again at which Wi-Fi the lines are on
	lostAPNext  time.Time // when to bring the home Wi-Fi back again
	lostAPTries int

	// tunnelWasUp keeps the per-member events edge-triggered; tunnelLastResolve
	// stops a silent tunnel re-resolving its endpoint every tick.
	tunnelWasUp       map[string]bool
	tunnelLastResolve map[string]time.Time
	// serverTries walks a silent NasNet tunnel along its servers, by profile ID.
	serverTries map[uint]serverTry
	// reconnectSince is when a silent tunnel with one server was last set up.
	reconnectSince map[string]time.Time
	// lastPoolKey detects nexthop-set changes; poolNH is the set as applied.
	lastPoolKey  string
	poolKeyKnown bool
	poolNH       []system.Nexthop

	// resolverStatus is a seam: off systemd the real probe always answers
	// "running", which leaves the flow page's check untestable.
	resolverStatus func(context.Context) system.DNSMasqStatus

	// Everything the probe ladder knows, keyed by interface name.
	healthMu      sync.Mutex
	healthCfg     HealthConfig
	inetStates    map[string]*internetState
	bootTicks     map[string]int
	rings         map[string]*healthRing
	ladders       map[string]uplinkLadder
	degradedNow   map[string]bool
	lastEffective map[string]bool
	// alone names what nothing else stands in for right now.
	alone map[string]bool
	// coldLooks counts the looks at a line that hasn't come up since the start.
	coldLooks map[string]int
	// When each line last crossed between working and not, so a card can say
	// how long it has been that way.
	effectiveSince map[string]time.Time
	// Read once per tick so the view stays pure assembly: cumulative counters
	// and each line's own routing table as the kernel reports it.
	linkBytes  map[string]system.LinkStat
	routesByIf map[string][]string
	// viaByIf is where each domestic table's default points: "" its own
	// gateway, a sibling's if_name, or "pool". A change is a failover event.
	viaByIf map[string]string
	// domesticWay is what carries domestic traffic now: a line, "pool", or ""
	// before the first look.
	domesticWay string
	// lastTransport is the deal as applied, so a tick only re-marks what moved.
	lastTransport map[string]string
	// A challenger has to hold fastestHoldTicks, or a blinking probe moves
	// live traffic.
	poolCarrier        string
	poolChallenger     string
	poolChallengeTicks int

	// Everything the port mapper holds, keyed by uplink Key.
	pmMu    sync.Mutex
	pmState map[string]*pmWANState
	pmKick  chan struct{}
	// pmDone closes once the loop has released every lease.
	pmDone chan struct{}

	// nasnetMu guards the claim's row and the profile it owns; nasnetTry lets
	// one try run at a time.
	nasnetMu       sync.Mutex
	nasnetTry      sync.Mutex
	nasnetBusy     atomic.Bool
	nasnetKickOnce sync.Once
	nasnetKick     chan struct{}
	// nasnetMoved is set when a refresh changed a tunnel that is up.
	nasnetMoved atomic.Bool

	// traffic counts bytes by the hour and keeps when each path worked.
	traffic  *trafficKeeper
	devRates deviceRates
	pingMu   sync.Mutex
	pings    map[string]gatewayPing
	retrying atomic.Bool

	// detect is the search for the lines; asker is a seam for its questions.
	detect detector
	asker  lineAsker
	// homeVPN is the line people come in by, see homevpn_lines.go.
	homeVPN homeVPNLine

	setup setupRunner
	// installed says whether a program is on this box. Nil looks for it.
	installed func(name string) bool
}

func (u *networkUsecase) dnsmasqStatus(ctx context.Context) system.DNSMasqStatus {
	if u.resolverStatus != nil {
		return u.resolverStatus(ctx)
	}
	if u.dnsmasq == nil {
		return system.DNSMasqStatus{}
	}
	return u.dnsmasq.Status(ctx)
}

func (u *networkUsecase) nftReader() system.NftReader {
	if u.Nftr != nil {
		return u.Nftr
	}
	return system.NewLiveNft()
}

func (u *networkUsecase) flowSource() system.FlowSource {
	if u.Flow != nil {
		return u.Flow
	}
	return system.NewFlowSource()
}

// vpnRouteState says what the foreign group has to leave by.
func (u *networkUsecase) vpnRouteState(ctx context.Context) VPNRouteState {
	return u.vpnPoolNow(ctx).RouteState()
}

func NewNetworkUsecase(d Deps) NetworkUsecase {
	u := &networkUsecase{
		Deps:              d,
		health:            NewHealthMonitor(d.Backend, NewKernelProbe(), DefaultDamping()),
		dnsmasq:           system.NewDNSMasq(),
		healthCfg:         DefaultHealthConfig(),
		inetStates:        map[string]*internetState{},
		bootTicks:         map[string]int{},
		rings:             map[string]*healthRing{},
		ladders:           map[string]uplinkLadder{},
		degradedNow:       map[string]bool{},
		lastEffective:     map[string]bool{},
		effectiveSince:    map[string]time.Time{},
		linkBytes:         map[string]system.LinkStat{},
		routesByIf:        map[string][]string{},
		tunnelWasUp:       map[string]bool{},
		tunnelLastResolve: map[string]time.Time{},
		traffic:           newTrafficKeeper(d.TrafficRepo),
	}
	snap := NewSnapshotter(d)
	if put := snap.RestoreNasNet; put != nil {
		// A claim may be writing the same row right now.
		snap.RestoreNasNet = func(ctx context.Context, was *domain.NasNetVPN) error {
			u.nasnetMu.Lock()
			defer u.nasnetMu.Unlock()
			return put(ctx, was)
		}
	}
	u.reconfigureWAN = system.ReconfigureWAN
	u.hostapd = system.NewHostapd(d.Paths)
	if d.RouterMode {
		if u.RadioProber == nil {
			if p, err := system.NewRadioProber(); err == nil {
				u.RadioProber = p
			}
		}
		if u.Station == nil {
			if c, err := system.NewIWDClient(); err == nil {
				u.Station = c
			}
		}
		if u.WifiWatch == nil {
			u.WifiWatch = system.NewWifiWatch()
		}
	}
	u.eraseDue.Store(true) // the power may have gone before it was done
	u.applier = &system.Applier{
		Snap:   snap,
		Repo:   d.ApplyRepo,
		Paths:  d.Paths,
		Reload: system.ReloadNetworkd,
		Before: func(ctx context.Context) {
			u.eraseDue.Store(true)
			if err := u.StopDetect(ctx); err != nil {
				logger.GetLogger().WithError(err).Warn("[Lines] the search didn't end cleanly before the apply")
			}
		},
		OnRollback: func(planID uint) {
			// Same reason as the dead-man's own path: a reverted apply must not
			// leave the one lockout-capable setting still armed.
			if u.LANRepo != nil {
				if err := u.LANRepo.DisarmInputFirewall(context.Background()); err != nil {
					_ = err
				}
			}
			u.emit(events.EventWANApplyRolledBack, map[string]any{"plan_id": planID})
		},
	}
	return u
}

func (u *networkUsecase) emit(t events.EventType, payload map[string]any) {
	if u.EventBus == nil {
		return
	}
	u.EventBus.Publish(events.Event{Type: t, Payload: payload})
}

// startState is what the panel's own start left to do: it doesn't wait for the
// network, so a port may come after it, or a part of it may fail.
type startState struct {
	mu      sync.Mutex
	settled bool // the first full pass is done
	tries   int
	at      time.Time // the next try, zero for none
	// links are the ports seen last, with the kernel's number, 0 when unknown.
	links map[string]int
}

// startEvery is the longest wait between tries. A try restarts the home's DNS,
// and what holds the start up can go away hours later.
const startEvery = 10 * time.Minute

func (s *startState) note(err error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	switch {
	case err == nil:
		s.settled, s.tries, s.at = true, 0, time.Time{}
	case s.settled:
		s.at = time.Time{} // a failed change has its own undo
	default:
		s.at = time.Now().Add(min(10*time.Second<<min(s.tries, 10), startEvery))
		s.tries++
	}
}

func (s *startState) lastLinks() map[string]int {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.links
}

// again asks for new tries, for a network the dead-man put back.
func (s *startState) again() {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.settled, s.tries = false, 0
}

func (s *startState) due() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return !s.at.IsZero() && !time.Now().Before(s.at)
}

// newLinks are the ports that weren't there last time, and whether any came or
// went. A card pulled and put back between two looks has a new number.
func (s *startState) newLinks(now map[string]int) (fresh []string, moved bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	had := s.links
	s.links = now
	if had == nil {
		return nil, false
	}
	for name, index := range now {
		if was, ok := had[name]; !ok || (was != 0 && index != 0 && was != index) {
			fresh = append(fresh, name)
		}
	}
	for name := range had {
		if _, ok := now[name]; !ok {
			moved = true
		}
	}
	return fresh, moved || len(fresh) > 0
}

// linksNow lists the ports. Only the ones we know are asked for their number.
func (u *networkUsecase) linksNow(ctx context.Context) (map[string]int, error) {
	names, err := u.Backend.Links(ctx)
	if err != nil {
		return nil, err
	}
	links := make(map[string]int, len(names))
	for _, n := range names {
		links[n] = 0
	}
	rows, _ := u.IfRepo.List(ctx)
	for _, r := range rows {
		if _, ok := links[r.IfName]; ok {
			st, _ := u.lines().Link(ctx, r.IfName)
			links[r.IfName] = st.Index
		}
	}
	return links, nil
}

// catchUp finishes a start that failed, and takes in ports that come and go.
func (u *networkUsecase) catchUp(ctx context.Context) {
	unlock, err := u.lockHealthNetwork()
	if err != nil {
		return
	}
	defer unlock()
	came := u.portCame(ctx)
	u.ownWifi(ctx)
	if !came && !u.start.due() && !u.lostAP(ctx) {
		return
	}
	if came {
		u.start.again() // no undo stands behind this one, so a failure is tried again
	}
	if err := u.Reconcile(ctx); err != nil {
		logger.GetLogger().WithError(err).Warn("[Network] the router's start is still not complete")
	}
}

// portCame notes which ports came or went, so a new card can be used at once.
// It says whether one with a job just showed up.
func (u *networkUsecase) portCame(ctx context.Context) bool {
	links, err := u.linksNow(ctx)
	if err != nil {
		return false
	}
	had := u.start.lastLinks()
	fresh, moved := u.start.newLinks(links)
	if !moved || u.Agent == nil {
		return false
	}
	var rows []domain.NetworkInterface
	if err = u.refreshInterfaces(ctx); err == nil {
		rows, err = u.IfRepo.List(ctx)
	}
	if err != nil {
		u.start.newLinks(had) // look again on the next tick
		return false
	}
	came := slices.DeleteFunc(rows, func(r domain.NetworkInterface) bool {
		return !r.Present || r.Role == domain.RoleUnassigned || !slices.Contains(fresh, r.IfName)
	})
	// hostapd takes a replugged card back, but not into the home's bridge.
	// Stopped, it is started anew by the reconcile.
	if slices.ContainsFunc(came, func(r domain.NetworkInterface) bool { return u.makesHomeWifi(ctx, r) }) {
		if err := u.hostapd.Stopper(ctx); err != nil {
			logger.GetLogger().WithError(err).Warn("[Wi-Fi] hostapd didn't stop for a card that came back")
		}
	}
	return len(came) > 0
}

// Reconcile makes the kernel and config dir match the DB. Runs at boot before
// the agent starts, and after every change. (doesn't regenerates xray's config)
func (u *networkUsecase) Reconcile(ctx context.Context) error {
	if !u.RouterMode {
		return nil
	}
	err := u.reconcile(ctx)
	u.start.note(err)
	if err != nil {
		u.warnOpenLogin(context.WithoutCancel(ctx))
	}
	return err
}

func (u *networkUsecase) reconcile(ctx context.Context) error {
	lan := u.lanConfig(ctx)
	if lan != nil && lan.Enabled {
		// If this stops early, whoever writes the table next must not open the home
		first := nft.Ruleset{FilterForward: &nft.FilterForward{BridgeName: lan.BridgeName}}
		first.Guest, _ = u.guestNet(ctx, lan) // nor the router to its guests
		u.Nft.Seed(first)
	}
	if links, err := u.linksNow(ctx); err == nil {
		u.start.newLinks(links)
	}

	if err := u.GroupRepo.EnsureDefaults(ctx); err != nil {
		return fmt.Errorf("ensure groups: %w", err)
	}
	if !unitActive(ctx, "iwd") {
		// An iwd without a limit took its interfaces along when it stopped
		if err := system.RestoreRadios(ctx, nil); err != nil {
			logger.GetLogger().WithError(err).Warn("[Network] a Wi-Fi card has no interface")
		}
	}
	if err := u.refreshInterfaces(ctx); err != nil {
		return fmt.Errorf("refresh interfaces: %w", err)
	}

	uplinks, err := u.uplinks(ctx)
	if err != nil {
		return err
	}
	rows, err := u.IfRepo.List(ctx)
	if err != nil {
		return fmt.Errorf("list interfaces: %w", err)
	}
	if len(uplinks) == 0 && domain.SetupKindOf(rows) == "" {
		// Nothing assigned: netplan still owns the network. Touching kernel
		// state here would be a change outside the two-phase apply.
		return u.openPanelAgain(ctx, lan)
	}

	groups, err := u.GroupRepo.List(ctx)
	if err != nil {
		return fmt.Errorf("list groups: %w", err)
	}
	pool := u.vpnPoolNow(ctx)
	vpn := pool.RouteState()
	// Before anything that can fail or take its time: at boot the kernel forwards
	// already, and the rules below give traffic without a mark a domestic line.
	if err := u.fence(ctx, lan, uplinks, rows, vpn); err != nil {
		return err
	}
	if err := ReconcileRules(ctx, u.Backend, AllRules(groups, uplinks, vpn)); err != nil {
		return err
	}
	// A card that refuses a value, or a VPN that won't come up, must not keep the
	// rest from settling
	lateErr := u.applyLinkAttrs(ctx, rows)
	if err := u.applyVPNDevices(ctx); err != nil {
		lateErr = errors.Join(lateErr, fmt.Errorf("apply the tunnels: %w", err))
	}

	if err := u.applyLAN(ctx, lan, uplinks, pool); err != nil {
		var helper dnsHelperError
		if !errors.As(err, &helper) {
			return atStep(domain.StepHome, err)
		}
		lateErr = errors.Join(lateErr, atStep(domain.StepHome, err))
	}
	stepDone(ctx, domain.StepHome)
	// After the LAN: hostapd cannot enslave into a bridge that is not up yet
	if err := u.applyWifi(ctx, lan, rows); err != nil {
		return atStep(domain.StepWifi, fmt.Errorf("apply wifi: %w", err))
	}
	// Only now is no guest network using its bridge any more
	if g, err := u.guestNet(ctx, lan); err == nil && g == nil {
		if err := u.Backend.LinkDel(ctx, domain.GuestBridgeName); err != nil {
			lateErr = errors.Join(lateErr, err)
		}
	}
	stepDone(ctx, domain.StepWifi)
	bridge, on := "", lan != nil && lan.Enabled
	if on {
		bridge = lan.BridgeName
	}
	if err := ApplySysctls(ctx, u.Backend, uplinks, on, bridge); err != nil {
		return err
	}
	// Last: the LAN can restart networkd, which flushes the pool's routes out
	// to the dish along with everything else on the links it owns.
	return errors.Join(u.applyVPNRoutes(ctx, pool, uplinks), lateErr)
}

// fence puts up everything that says where traffic may go, in one write: after a
// restart it replaces a full table, and half of one would be a hole.
func (u *networkUsecase) fence(ctx context.Context, lan *domain.LANConfig, uplinks []Uplink,
	rows []domain.NetworkInterface, vpn VPNRouteState) error {

	guard := u.panelGuard(ctx, lan, uplinks, rows, vpn)
	exits := uplinks
	var sets []nft.Set
	var setsErr error
	if lan == nil || !lan.Enabled {
		// The filter goes with the home network, so forwarding ends first
		if err := u.Backend.SysctlSet(ctx, "net.ipv4.ip_forward", "0"); err != nil {
			return fmt.Errorf("stop forwarding: %w", err)
		}
	} else if sets, setsErr = u.domesticSets(ctx); setsErr != nil {
		exits, vpn = nil, VPNRouteState{} // nothing to sort by, so nothing leaves
	}
	var forwards []domain.PortForward
	if u.PFRepo != nil {
		var err error
		if forwards, err = u.PFRepo.List(ctx); err != nil {
			return fmt.Errorf("list the port forwards: %w", err)
		}
	}
	routes, err := u.wifiRoutes(ctx, lan, rows)
	if err != nil {
		return fmt.Errorf("list the wifi networks: %w", err)
	}
	guest, err := u.guestNet(ctx, lan)
	if err != nil {
		return err
	}
	if err := u.quietRouted(ctx, routes, guest); err != nil {
		return fmt.Errorf("stop the wifi: %w", err)
	}
	views, err := u.viewsFor(ctx, lan)
	if err != nil {
		return err
	}
	gateways, probes := secondaryGateways(uplinks, rows), u.healthConfigSnapshot().probeExemptIPsBySlot()
	return errors.Join(setsErr, u.Nft.Batch(ctx, func(m *nft.Manager) error {
		if err := ApplyKillSwitchState(ctx, m, uplinks, gateways, probes); err != nil {
			return err
		}
		if err := ApplyNftState(ctx, m, uplinks); err != nil {
			return err
		}
		if err := ApplyPortForwards(ctx, m, forwards, uplinks); err != nil {
			return err
		}
		if err := ApplyLANNftState(ctx, m, lan, exits, sets, vpn); err != nil {
			return err
		}
		return m.Update(ctx, func(rs *nft.Ruleset) {
			rs.PanelGuard, rs.TargetWaits, rs.WifiRoutes, rs.Guest, rs.Names = guard, true, routes, guest, nameRules(views, lan)
		})
	}))
}

// lanConfig reads the stored LAN row. A read failure is not fatal: the rest of
// the reconcile still has to run, and a missing LAN just means no LAN.
func (u *networkUsecase) lanConfig(ctx context.Context) *domain.LANConfig {
	if u.LANRepo == nil {
		return nil
	}
	cfg, err := u.LANRepo.Get(ctx)
	if err != nil {
		return nil
	}
	return cfg
}

// domesticSets compiles the list once, with what was added by hand on top.
func (u *networkUsecase) domesticSets(ctx context.Context) ([]nft.Set, error) {
	u.setsMu.Lock()
	defer u.setsMu.Unlock()
	if u.setsBuilt {
		return u.lanSets, nil
	}
	// A successful fetch wins over the build's own list, which is the floor that
	// makes a censored or unreachable upstream a non-event.
	var fetched []string
	if c, err := geoip.LoadCachedRanges(u.rangesCachePath()); err == nil && c != nil {
		fetched = c.V4
	}
	sets, err := BuildDomesticSets(fetched)
	if err != nil {
		return nil, err
	}
	u.listRanges = len(sets[0].Elements)
	own, err := u.ownDomestic(ctx)
	if err != nil {
		// Without them those addresses go through the VPN, which is safe
		logger.GetLogger().WithError(err).Warn("[Router] the domestic addresses added by hand can't be read")
	}
	sets[0].Elements = withOwn(sets[0].Elements, own)
	u.lanSets, u.setsBuilt = sets, err == nil // read them again next time
	u.domesticPrefixes = parseDomesticPrefixes(sets)
	return sets, nil
}

// applyLAN brings up the bridge and the dnsmasq that serves it. Its filter and NAT
// are part of the fence.
func (u *networkUsecase) applyLAN(ctx context.Context, lan *domain.LANConfig,
	uplinks []Uplink, pool vpnPool) error {

	if lan == nil || !lan.Enabled {
		return errors.Join(u.names().Apply(ctx, nil, nil), u.dnsmasq.Stop(ctx), u.dnsForward().Stop(ctx))
	}

	bridge := lan.BridgeName
	if bridge == "" {
		bridge = system.LANBridgeName
	}
	// The .network files are on disk but networkd has not been told yet, and
	// dnsmasq cannot bind an address that does not exist.
	if err := system.ReloadNetworkd(ctx); err != nil {
		return err
	}
	cidr := lan.CIDR
	if cidr == "" {
		cidr = system.DefaultLANCIDR
	}
	if err := waitForBridgeAddr(ctx, u.Backend, bridge, cidr, bridgeSettleTimeout); err != nil {
		// A reload re-reads .network files but never creates a .netdev, so the
		// first time the bridge is rendered only a restart brings it into being.
		if err := system.RestartNetworkd(ctx); err != nil {
			return err
		}
		if err := waitForBridgeAddr(ctx, u.Backend, bridge, cidr, bridgeWaitTimeout); err != nil {
			return err
		}
	}

	guest, err := u.guestNet(ctx, lan)
	if err != nil {
		return err
	}
	if err := u.guestBridge(ctx, guest); err != nil {
		return err
	}

	u.dns.writing.Lock()
	defer u.dns.writing.Unlock()
	names, err := u.homeDNS(ctx, *lan, uplinks, pool)
	if err != nil {
		return err
	}
	over, known := u.domesticNamesOverVPN()
	if !known {
		over, _ = u.dnsmasq.DomesticOverVPN() // a restart during an outage
	}
	names.Conf.DomesticOverVPN = over && len(pool.Tunnels) > 0
	return u.runHomeDNS(ctx, names)
}

const (
	// bridgeSettleTimeout is the short look before falling back to a restart —
	// on a reconcile where the bridge already exists, a reload is enough.
	bridgeSettleTimeout = 2 * time.Second
	// bridgeWaitTimeout is generous: networkd creates the device, then addresses
	// it, and a slow box mid-apply is exactly when this is tightest.
	bridgeWaitTimeout = 20 * time.Second
)

// waitForBridgeAddr blocks until the bridge has this very address: after a change
// it keeps the old one for a while. Failing loudly beats starting dnsmasq against
// nothing, which leaves the LAN with no DHCP at all.
func waitForBridgeAddr(ctx context.Context, be system.Backend, bridge, cidr string,
	timeout time.Duration) error {

	deadline := time.Now().Add(timeout)
	for {
		if addrs, err := be.Addrs(ctx); err == nil && system.HasAddr(addrs, bridge, cidr) {
			return nil
		}
		if time.Now().After(deadline) {
			return fmt.Errorf("%s never got the address %s, so the LAN would have no "+
				"resolver and no DHCP; check `networkctl status %s`", bridge, cidr, bridge)
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(250 * time.Millisecond):
		}
	}
}

// refreshInterfaces upserts what the agent enumerated and marks the rest absent.
func (u *networkUsecase) refreshInterfaces(ctx context.Context) error {
	if u.Agent == nil {
		return nil
	}
	// Two at once would both add the row of a new card.
	u.portsMu.Lock()
	defer u.portsMu.Unlock()
	found, err := u.Agent.ListInterfaces(ctx)
	if err != nil {
		return err
	}

	before, _ := u.IfRepo.List(ctx)
	known := map[string]bool{}
	for _, b := range before {
		known[b.Key] = true
	}

	keys := make([]string, 0, len(found))
	for _, in := range found {
		// Our own bridge is not a port. It is classified virt_bridge like any
		// other, so it would otherwise be offered as one.
		if !in.Assignable || domain.IsOwnBridge(in.IfName) {
			continue
		}
		keys = append(keys, in.Key)
		row := &domain.NetworkInterface{
			Key: in.Key, KeyKind: in.KeyKind, IfName: in.IfName,
			PermMAC: in.PermMAC, IDPath: in.IDPath, Source: in.Source,
			SourceConfidence: in.Confidence, PhyName: in.Phy,
			USBSpeedMbit: in.USBSpeedMbit, Present: true,
		}
		if err := u.IfRepo.Upsert(ctx, row); err != nil {
			return err
		}
		if !known[in.Key] {
			u.emit(events.EventInterfaceAdded, map[string]any{"key": in.Key, "if_name": in.IfName})
		}
	}
	return u.IfRepo.MarkAbsent(ctx, keys)
}

// uplinks builds the routing identities from the WAN rows.
func (u *networkUsecase) uplinks(ctx context.Context) ([]Uplink, error) {
	if u.IfRepo == nil {
		return nil, nil
	}
	rows, err := u.IfRepo.GetByRole(ctx, domain.RoleWAN)
	if err != nil {
		return nil, fmt.Errorf("list uplinks: %w", err)
	}
	return uplinksOf(rows), nil
}

func (u *networkUsecase) Enumerate(ctx context.Context) ([]InterfaceView, error) {
	rows, err := u.IfRepo.List(ctx)
	if err != nil {
		return nil, err
	}
	live := map[string]agent.NetInterface{}
	if u.Agent != nil {
		if found, err := u.Agent.ListInterfaces(ctx); err == nil {
			for _, in := range found {
				live[in.Key] = in
			}
		}
	}

	out := make([]InterfaceView, 0, len(rows))
	for _, r := range rows {
		// Rows are never deleted, so a bridge enumerated by an older build is
		// still here. It is not a port and must not be offered as one.
		if domain.IsOwnBridge(r.IfName) {
			continue
		}
		v := InterfaceView{
			ID: r.ID, Role: string(r.Role), Slot: string(r.Slot), Label: r.Label, WAN: r.WANConfig(),
			Present: r.Present, Healthy: r.Healthy,
		}
		if in, ok := live[r.Key]; ok {
			v.NetInterface = in
		} else {
			v.NetInterface = agent.NetInterface{
				IfName: r.IfName, Key: r.Key, KeyKind: r.KeyKind,
				PermMAC: r.PermMAC, IDPath: r.IDPath, Source: r.Source,
			}
		}
		out = append(out, v)
	}
	return out, nil
}

func (u *networkUsecase) State(ctx context.Context) (*StateView, error) {
	st := &StateView{
		RouterMode:   u.RouterMode,
		TakeoverDone: system.TakeoverDone(u.Paths),
		Warnings:     []string{},
		Uplinks:      []UplinkView{},
	}
	if !st.TakeoverDone {
		st.Warnings = append(st.Warnings,
			"network not managed by nasnet yet — assign roles to finish setup")
	}

	uplinks, err := u.uplinks(ctx)
	if err != nil {
		return nil, err
	}
	rows, _ := u.IfRepo.GetByRole(ctx, domain.RoleWAN)
	st.Setup = domain.SetupKindOf(rows)
	byName := map[string]domain.NetworkInterface{}
	for _, r := range rows {
		byName[r.IfName] = r
	}
	addrs, _ := u.Backend.Addrs(ctx)

	for _, up := range uplinks {
		r := byName[up.IfName]
		u.healthMu.Lock()
		verdict := u.ladders[up.IfName].Verdict
		u.healthMu.Unlock()
		v := UplinkView{
			IfName: up.IfName, Slot: string(up.Slot), Label: r.Label,
			Table: up.Table, Gateway: gatewayOf(r),
			Healthy: r.Healthy, Verdict: verdict, ForceState: r.ForceState,
		}
		for _, a := range addrs {
			if a.IfName == up.IfName {
				v.Addrs = append(v.Addrs, a.CIDR)
			}
		}
		st.Uplinks = append(st.Uplinks, v)
	}

	if m, err := system.ReadMarker(u.Paths); err == nil && m != nil {
		now := u.applier.Moment()
		st.PendingPlanID, st.PendingRequestID = m.PlanID, m.RequestID
		st.ConfirmDeadlineUnix, st.ConfirmSecondsLeft = m.Deadline(now), m.SecondsLeft(now)
	}
	if u.ApplyRepo != nil {
		if rec, err := u.ApplyRepo.Latest(ctx); err == nil && rec != nil {
			st.LastApplyID, st.LastApplyPhase, st.LastApplyError, st.LastApplyRequestID = rec.ID, rec.Phase, rec.Error, rec.RequestID
		}
	}
	// Enough for a chip on the secondary uplink's card; the detail is a tab away.
	if pool := u.vpnPoolNow(ctx); pool.Active() {
		st.VPN.Active = true
		for _, tn := range pool.Tunnels {
			if s, err := u.wg().Status(ctx, tn.IfName); err == nil && s.Connected() {
				st.VPN.Connected = true
				break
			}
		}
	}
	if len(uplinks) == 0 {
		st.Warnings = append(st.Warnings, "no internet line is connected")
	}
	return st, nil
}

func (u *networkUsecase) Groups(ctx context.Context) ([]domain.WANGroup, error) {
	return u.GroupRepo.List(ctx)
}

func (u *networkUsecase) SetLabel(ctx context.Context, key, label string) error {
	row, err := u.IfRepo.GetByKey(ctx, key)
	if err != nil {
		return err
	}
	return u.IfRepo.DB().WithContext(ctx).Model(&domain.NetworkInterface{}).
		Where("id = ?", row.ID).Update("label", label).Error
}

// Plan is a dry run: validate, build the op list, write nothing.
func (u *networkUsecase) Plan(ctx context.Context, req domain.ChangeRequest) (*PlanView, error) {
	in, err := u.validationInput(ctx, req)
	if err != nil {
		return nil, err
	}
	verdicts := domain.Validate(in)
	if verdicts == nil {
		verdicts = []domain.Verdict{}
	}

	ops := []string{}
	if !domain.Rejected(verdicts) {
		plan, err := u.buildPlan(ctx, req)
		if err != nil {
			return nil, err
		}
		ops = plan.Descriptions()
	}
	return &PlanView{Ops: ops, Verdicts: verdicts}, nil
}

func (u *networkUsecase) validationInput(ctx context.Context, req domain.ChangeRequest) (domain.ValidationInput, error) {
	rows, err := u.IfRepo.List(ctx)
	if err != nil {
		return domain.ValidationInput{}, err
	}
	// V14 runs against the live LAN, not a hypothetical one: a static uplink
	// address that overlaps the configured bridge is the real failure.
	in := domain.ValidationInput{
		Rows: rows, Req: req, LAN: u.lanConfig(ctx), MgmtCIDR: defaultMgmtCIDR,
		HostapdInstalled: binaryExists("hostapd"),
		IWDInstalled:     iwdInstalled(),
		PeerIfName:       u.peerIfName(ctx, req.Caller, rows),
	}
	if u.Backend != nil {
		if addrs, err := u.Backend.Addrs(ctx); err == nil {
			in.LiveAddresses = map[string][]string{}
			lent := u.searchedPorts(rows)
			for _, a := range addrs {
				if lent[a.IfName] && strings.HasSuffix(a.CIDR, "/32") {
					continue // the search's own, gone before anything changes
				}
				in.LiveAddresses[a.IfName] = append(in.LiveAddresses[a.IfName], a.CIDR)
			}
		}
	}
	// With no prober the maps stay nil and V11/V12 read every radio as
	// incapable, which is the right answer for "unknown".
	if u.RadioProber != nil {
		if caps, err := u.RadioProber.Radios(ctx); err == nil {
			in.RadioSupportsAP, in.RadioSupportsSTA = map[string]bool{}, map[string]bool{}
			for _, c := range caps {
				in.RadioSupportsAP[c.Phy] = c.SupportsAP
				in.RadioSupportsSTA[c.Phy] = c.SupportsSTA
			}
		}
	}
	if code, err := system.ReadRegDomain(ctx); err == nil {
		in.CountryCode = code
	}
	return in, nil
}

// buildPlan turns a validated request into ops. The first apply carries the
// netplan takeover.
func (u *networkUsecase) buildPlan(ctx context.Context, req domain.ChangeRequest) (system.Plan, error) {
	plan := system.Plan{RequestID: req.RequestID}

	if !system.TakeoverDone(u.Paths) {
		plan.Ops = append(plan.Ops, system.TakeoverOps(u.Paths)...)
	}

	plan.Ops = append(plan.Ops, system.Op{
		Desc: fmt.Sprintf("assign %s to interface %d", req.Role, req.InterfaceID),
		Do: func(ctx context.Context) error {
			return u.IfRepo.DB().Transaction(func(tx *gorm.DB) error {
				if req.EvictID != nil {
					if err := u.IfRepo.SetRoleTx(ctx, tx, *req.EvictID,
						domain.RoleUnassigned, domain.SlotNone); err != nil {
						return err
					}
				}
				var row domain.NetworkInterface
				if err := tx.First(&row, req.InterfaceID).Error; err != nil {
					return err
				}
				if err := u.IfRepo.SetRoleTx(ctx, tx, req.InterfaceID, req.Role, req.Slot); err != nil {
					return err
				}
				cfg := req.WANChange(row)
				row.Role, row.Slot = req.Role, req.Slot
				if cfg != nil {
					row.SetWAN(*cfg)
				} else if req.Role == domain.RoleWAN && req.Slot.IsSecondary() {
					row.DNSServer, row.DNSServer2, row.DNSDomains = "", "", ""
				}
				return repository.SaveWANIntent(ctx, tx, row)
			})
		},
	})

	if req.WAN != nil || req.Method != "" {
		plan.Ops = append(plan.Ops, system.Op{Desc: "replace this WAN's address, gateway and DNS settings", Do: func(ctx context.Context) error {
			var row domain.NetworkInterface
			if err := u.IfRepo.DB().WithContext(ctx).First(&row, req.InterfaceID).Error; err != nil {
				return err
			}
			return u.clearWANRoutes(ctx, row.IfName)
		}})
	}

	plan.Ops = append(plan.Ops, system.Op{
		Desc: "render networkd units, rt_tables and the sysctl drop-in",
		Do:   func(ctx context.Context) error { return u.renderAll(ctx) },
	})

	plan.Ops = append(plan.Ops, system.Op{
		Desc: "install routing policy rules, nft ingress pins and sysctls",
		Do:   func(ctx context.Context) error { return u.Reconcile(ctx) },
	})

	if req.WAN != nil || req.Method != "" {
		plan.Ops = append(plan.Ops, system.Op{Desc: "activate the new settings on this WAN", Do: func(ctx context.Context) error {
			var row domain.NetworkInterface
			if err := u.IfRepo.DB().WithContext(ctx).First(&row, req.InterfaceID).Error; err != nil {
				return err
			}
			reconfigure := u.reconfigureWAN
			if reconfigure == nil {
				reconfigure = system.ReconfigureWAN
			}
			return reconfigure(ctx, row.IfName)
		}})
	}
	return plan, nil
}

// renderAll writes every owned file. mgmt is written once and never re-rendered:
// a role change elsewhere must not touch the reserved recovery port.
func (u *networkUsecase) renderAll(ctx context.Context) error {
	rows, err := u.IfRepo.List(ctx)
	if err != nil {
		return err
	}

	lan := u.lanConfig(ctx)
	lanOn := lan != nil && lan.Enabled
	bridge := ""
	if lanOn {
		bridge = lan.BridgeName
		if bridge == "" {
			bridge = system.LANBridgeName
		}
	}

	var files []system.UplinkFile
	// Named even with no tunnel up: "empty" beats "no such table".
	tables := map[int]string{system.WGTable: system.WGTableName}
	for _, slot := range domain.SecondarySlots() {
		tables[vpnViaTableFor(uplinkIndexFor(slot))] = system.WGTableName + "-" + string(slot)
	}
	var uplinkNames []string
	// Written once and frozen, so it survives the prune while the role exists.
	mgmtFile := ""

	if lanOn {
		files = append(files, system.RenderLANNetdev(bridge), system.RenderLANNetwork(*lan))
	}

	for _, in := range rows {
		// The port holding the lan role is enslaved like any other member; the
		// bridge itself is the device we created.
		if lanOn && in.Present && (in.Role == domain.RoleLAN || in.Role == domain.RoleLANMember) {
			if wantsLANMemberUnit(in) {
				if f := system.RenderLANMember(in, bridge); f.Name != "" {
					files = append(files, f)
				}
			}
			continue
		}
		switch in.Role {
		case domain.RoleWAN:
			table := tableFor(in.Slot)
			if table == 0 {
				return fmt.Errorf("uplink %s has no slot, so it has no routing table", in.IfName)
			}
			if _, taken := tables[table]; taken {
				return fmt.Errorf("two uplinks claim the %s slot", in.Slot)
			}
			files = append(files, system.RenderUplink(in, table))
			tables[table] = "nasnet-" + string(in.Slot)
			uplinkNames = append(uplinkNames, in.IfName)
		case domain.RoleMgmt:
			mgmtFile = mgmtFileName
			mgmtPath := filepath.Join(u.Paths.NetworkdDir, mgmtFileName)
			if _, err := os.Stat(mgmtPath); os.IsNotExist(err) {
				files = append(files, system.RenderMgmt(in, defaultMgmtCIDR))
			}
		}
	}

	// A role that went away takes its file with it, or networkd keeps applying it.
	keep := []string(nil)
	if mgmtFile != "" {
		keep = append(keep, mgmtFile)
	}
	if err := system.WriteFilesExactly(u.Paths.NetworkdDir, files, keep...); err != nil {
		return err
	}
	// Must take effect before the reload or networkd removes the rules we install next
	if err := system.EnsureNetworkdConf(ctx, u.Paths); err != nil {
		return err
	}
	if err := os.MkdirAll(u.Paths.RTTablesDir, 0o755); err != nil {
		return err
	}
	if err := os.WriteFile(filepath.Join(u.Paths.RTTablesDir, "nasnet.conf"),
		[]byte(system.RenderRTTables(tables)), 0o644); err != nil {
		return err
	}
	if err := os.MkdirAll(u.Paths.SysctlDir, 0o755); err != nil {
		return err
	}
	sysctl := system.RenderSysctl(uplinkNames, false)
	if lanOn {
		sysctl = system.RenderSysctlWithLAN(uplinkNames, bridge)
	}
	return os.WriteFile(filepath.Join(u.Paths.SysctlDir, "99-nasnet-router.conf"),
		[]byte(sysctl), 0o644)
}

func (u *networkUsecase) Apply(ctx context.Context, req domain.ChangeRequest) (*ApplyView, error) {
	u.planMu.Lock()
	defer u.planMu.Unlock()
	in, err := u.validationInput(ctx, req)
	if err != nil {
		return nil, err
	}
	for _, v := range domain.Validate(in) {
		if v.Level == domain.LevelReject || (v.Level == domain.LevelConfirm && !req.Confirmed) {
			return nil, fmt.Errorf("%s: %s", v.Rule, v.Message)
		}
	}
	// The request connection may disappear as its own WAN is reconfigured.
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 75*time.Second)
	defer cancel()
	plan, err := u.buildPlan(ctx, req)
	if err != nil {
		return nil, err
	}
	takeover := !system.TakeoverDone(u.Paths)

	rec, err := u.send(ctx, plan, takeover)
	if err != nil {
		// A failed apply restores database intent as well as files and routes.
		if marker, readErr := system.ReadMarker(u.Paths); readErr == nil && marker == nil {
			recovery, cancel := context.WithTimeout(context.WithoutCancel(ctx), time.Minute)
			defer cancel()
			_ = u.Reconcile(recovery)
		}
		return nil, err
	}
	view := applyViewOf(rec)
	u.emit(events.EventWANApplied, map[string]any{"plan_id": rec.ID, "ops": view.Ops})
	return view, nil
}

// send applies a plan. It waits for a health check, the timer or the clearing up
// after the last change: they all have the network again and again, for a moment.
func (u *networkUsecase) send(ctx context.Context, plan system.Plan, takeover bool) (rec *domain.ApplyRecord, err error) {
	err = whenFree(ctx, func() error {
		rec, err = u.applier.Apply(ctx, plan, takeover)
		return err
	})
	return rec, err
}

// shouldReconcileAfterRollback reports whether rec is a revert this process has
// not already reacted to.
func shouldReconcileAfterRollback(rec *domain.ApplyRecord, lastSeen uint) bool {
	return rec != nil && rec.Phase == domain.PhaseRolledBack && rec.ID != lastSeen
}

// watchForRollback re-derives the runtime after the dead-man fires. It runs in
// its own process, so the restored intent would otherwise sit in the database
// with nothing acting on it — a reverted LAN change left dnsmasq down.
func (u *networkUsecase) watchForRollback(ctx context.Context) {
	unlock, err := u.lockHealthNetwork()
	if err != nil {
		return
	}
	defer unlock()
	if u.ApplyRepo == nil {
		return
	}
	rec, err := u.ApplyRepo.Latest(ctx)
	if err != nil || !shouldReconcileAfterRollback(rec, u.lastRolledBack) {
		return
	}
	// catchUp tries a failure again, slower each time. On every tick it would
	// restart the home's DNS without end.
	u.start.again()
	u.lastRolledBack = rec.ID
	if err := u.Reconcile(ctx); err != nil {
		u.emit(events.EventWANApplyRolledBack, map[string]any{
			"plan_id": rec.ID, "error": err.Error(),
		})
	}
}

// roleSnapshot is what a role change has to be able to undo.
type roleSnapshot struct {
	ID   uint
	Role domain.InterfaceRole
	Slot domain.UplinkSlot
}

func (u *networkUsecase) rolesOf(ctx context.Context, ids ...any) []roleSnapshot {
	rows, err := u.IfRepo.List(ctx)
	if err != nil {
		return nil
	}
	want := map[uint]bool{}
	for _, id := range ids {
		switch v := id.(type) {
		case uint:
			want[v] = true
		case *uint:
			if v != nil {
				want[*v] = true
			}
		}
	}
	var out []roleSnapshot
	for _, r := range rows {
		if want[r.ID] {
			out = append(out, roleSnapshot{ID: r.ID, Role: r.Role, Slot: r.Slot})
		}
	}
	return out
}

func (u *networkUsecase) restoreRoles(ctx context.Context, snaps []roleSnapshot) {
	for _, s := range snaps {
		_ = u.IfRepo.SetRoleTx(ctx, nil, s.ID, s.Role, s.Slot)
	}
}

func (u *networkUsecase) Confirm(ctx context.Context, planID uint) error {
	// Asked before the wait for the lock: a yes given during the work says nothing
	// about the network that comes after it.
	m, err := system.ReadMarker(u.Paths)
	switch {
	case errors.Is(err, system.ErrMarkerBroken): // the applier can mend it
	case err != nil:
		return err
	case m == nil:
		return errors.New("nothing to confirm")
	case m.Working:
		return domain.ErrStillApplying
	case planID == 0:
		planID = m.PlanID
	}
	u.planMu.Lock()
	defer u.planMu.Unlock()
	return u.confirmLocked(ctx, planID)
}

func (u *networkUsecase) confirmLocked(ctx context.Context, planID uint) error {
	if err := u.proves(ctx); err != nil {
		return err
	}
	m, _ := system.ReadMarker(u.Paths)
	if err := whenFree(ctx, func() error { return u.applier.Confirm(ctx, planID) }); err != nil {
		return err
	}
	if m != nil {
		u.setupKept(ctx, m.PlanID)
		if m.VPNChosen {
			u.vpnChosen(ctx)
		}
	}
	u.eraseDeletedVPNs(ctx)
	return nil
}

func (u *networkUsecase) PanelAnswers(ctx context.Context) error {
	if err := u.lockPlan(ctx); err != nil {
		return err
	}
	defer u.planMu.Unlock()
	return whenFree(ctx, func() error { return u.applier.Rearm(ctx) })
}

func (u *networkUsecase) Rollback(ctx context.Context) error {
	return u.RollbackPlan(ctx, 0)
}

func (u *networkUsecase) RollbackPlan(ctx context.Context, planID uint) error {
	u.planMu.Lock()
	defer u.planMu.Unlock()
	m, _ := system.ReadMarker(u.Paths)
	var did bool
	err := whenFree(ctx, func() (err error) {
		did, err = u.applier.RollbackPlan(context.WithoutCancel(ctx), false, planID)
		return err
	})
	if did && m != nil {
		u.setupUndone(m.PlanID, domain.UndoByHand)
	}
	if err == nil && did {
		return u.Reconcile(context.WithoutCancel(ctx))
	}
	return err
}

// IngressUplinkIfName is the first domestic line, for the one consumer that
// takes a single name. Clients may arrive on any domestic.
func (u *networkUsecase) IngressUplinkIfName() string {
	names := u.ingressUplinkIfNames(context.Background())
	if len(names) == 0 {
		return ""
	}
	return names[0]
}

// ingressUplinkIfNames lists every present domestic uplink in slot order.
func (u *networkUsecase) ingressUplinkIfNames(ctx context.Context) []string {
	if !u.RouterMode {
		return nil
	}
	uplinks, err := u.uplinks(ctx)
	if err != nil {
		return nil
	}
	var doms []Uplink
	for _, up := range uplinks {
		if up.Slot.IsDomestic() {
			doms = append(doms, up)
		}
	}
	sort.Slice(doms, func(i, j int) bool { return doms[i].UplinkIndex < doms[j].UplinkIndex })
	names := make([]string, 0, len(doms))
	for _, d := range doms {
		names = append(names, d.IfName)
	}
	return names
}

// StartHealthLoop probes each uplink and applies one route operation per change.
func (u *networkUsecase) StartHealthLoop(ctx context.Context, interval time.Duration) {
	go func() {
		next := interval
		for {
			select {
			case <-ctx.Done():
				return
			case <-time.After(next):
				u.watchForRollback(ctx)
				u.eraseDeletedVPNs(ctx)
				u.catchUp(ctx)
				u.probeOnce(ctx)
				u.checkVPNHealth(ctx)
				u.recordTraffic(ctx)
				if next = interval; u.comingBack() {
					next = interval * 2 / 5 // someone waits for this one
				}
			}
		}
	}()
}

func (u *networkUsecase) probeOnce(ctx context.Context) {
	unlock, err := u.lockHealthNetwork()
	if err != nil {
		return
	}
	defer unlock()
	uplinks, err := u.uplinks(ctx)
	if err != nil {
		return
	}
	rows, err := u.IfRepo.GetByRole(ctx, domain.RoleWAN)
	if err != nil {
		return
	}
	gwByIf, forceByIf, idByIf := map[string]string{}, map[string]string{}, map[string]uint{}
	learnedByIf := map[string]string{}
	for _, r := range rows {
		gwByIf[r.IfName], forceByIf[r.IfName], idByIf[r.IfName] = "", r.ForceState, r.ID
		if r.Method == domain.MethodStatic {
			gwByIf[r.IfName] = r.StaticGateway
		}
		learnedByIf[r.IfName] = r.LearnedGateway
	}

	// Measured first, routed second: the domestic group decides as one.
	type observed struct {
		up                Uplink
		gw, force         string
		gatewayUp, inetUp bool
		inetKnown         bool
		results           []ProbeResult
		routeErr          error
	}
	cfg := u.healthConfigSnapshot()
	u.cacheLinkFacts(ctx, uplinks)
	u.noteAlone(uplinks)
	obs := make([]observed, 0, len(uplinks))

	for _, up := range uplinks {
		gw := gwByIf[up.IfName]
		if gw == "" {
			// DHCP uplink: the gateway is whatever its own table holds. Remember
			// it, because failover deletes the route we read it from.
			if routes, err := u.Backend.RouteList(ctx, up.Table); err == nil {
				for _, r := range routes {
					if r.Dest == "default" && r.Gateway != "" && r.OifName == up.IfName {
						gw = r.Gateway
					}
				}
			}
			if gw != "" && gw != learnedByIf[up.IfName] {
				// Only a stored gateway is a changed gateway: a failing write
				// would otherwise announce the same move every tick.
				if err := u.IfRepo.SetLearnedGateway(ctx, idByIf[up.IfName], gw); err == nil {
					u.emit(events.EventWANGatewayChanged, map[string]any{"if_name": up.IfName, "gateway": gw})
					learnedByIf[up.IfName] = gw
				}
				// The kill switch names this gateway; the probe has to get past
				// it. Re-arm every leg, or the others lose their exemption.
				if up.Slot.IsSecondary() {
					gws := map[string]string{}
					for _, s := range secondariesOf(uplinks) {
						if g := gwByIf[s.IfName]; g != "" {
							gws[s.IfName] = g
						} else {
							gws[s.IfName] = learnedByIf[s.IfName]
						}
					}
					_ = ApplyKillSwitchState(ctx, u.Nft, uplinks, gws,
						u.healthConfigSnapshot().probeExemptIPsBySlot())
				}
			}
			if gw == "" {
				gw = learnedByIf[up.IfName]
			}
		}

		force := forceByIf[up.IfName]
		damping := u.health.Damping
		if u.isAlone(up.IfName) {
			damping = damping.alone()
		}
		gatewayUp, _, err := u.health.observe(ctx, up, gw, force, damping)
		if err != nil {
			continue
		}

		targets := cfg.targetsFor(up.Slot)
		var mark uint32
		if up.Slot.IsSecondary() {
			// Only a secondary leg meets the kill switch.
			mark = netmark.PinMark(netmark.PinProbe)
		}
		results := probeAll(ctx, u.targetProber(), up.IfName, mark, targets)
		// A forced or gateway-dead uplink cannot blame its targets; skip the damper.
		inetUp := true
		inetKnown := len(targets) > 0 && gatewayUp && force == ""
		if inetKnown {
			inetUp, _ = u.inetState(up.IfName).observe(anyUp(results), u.internetLimits(up.IfName), time.Now())
			u.ring(up.IfName).push(tickSample(time.Now(), results))
		}
		u.observeDegraded(up, cfg, u.ring(up.IfName))

		o := observed{up: up, gw: gw, force: force, gatewayUp: gatewayUp,
			inetUp: inetUp, inetKnown: inetKnown, results: results}
		if up.Slot.IsSecondary() {
			o.routeErr = u.applyRouteState(ctx, up, gw, secondaryRouteState(gatewayUp))
		}
		obs = append(obs, o)
	}

	var dom []domesticObs
	for _, o := range obs {
		if o.up.Slot.IsDomestic() {
			dom = append(dom, domesticObs{Up: o.up, Gateway: o.gw, GatewayUp: o.gatewayUp,
				InternetUp: o.inetUp, ForcedDown: o.force == "down",
				NeverCame: u.neverCame(ctx, o.up.IfName, o.gatewayUp)})
		}
	}
	if len(dom) > 0 {
		plan := domesticRoutePlan(dom, cfg.FailoverToVPN && !vpnRidesDomestic(uplinks), u.poolConnectedNow(ctx))
		u.endTunnelsOnMove(ctx, plan)
		for _, r := range plan {
			err := u.applyDomesticRoute(ctx, r)
			for i := range obs {
				if obs[i].up.IfName == r.Up.IfName {
					obs[i].routeErr = err
				}
			}
		}
	}
	u.pruneVia(uplinks)
	if err := u.syncDomesticNames(ctx, uplinks); err != nil {
		logger.GetLogger().WithError(err).Warn("[Network] The home's resolver couldn't follow the failover")
	}

	for _, o := range obs {
		u.storeLadder(ctx, o.up, o.force, o.gatewayUp, o.inetUp, o.inetKnown, o.results)
		// Kernel refused the route op: recording a recovery would be a lie.
		effective := o.gatewayUp && o.inetUp && o.routeErr == nil
		if u.effectiveChanged(o.up.IfName, effective) {
			_ = u.IfRepo.SetHealth(ctx, idByIf[o.up.IfName], effective)
			t := events.EventWANDown
			if effective {
				t = events.EventWANUp
			}
			u.emit(t, map[string]any{"if_name": o.up.IfName, "slot": string(o.up.Slot),
				"gateway": o.gatewayUp, "internet": o.inetUp})
		}
	}

	// After the uplink dampers, before the tunnels are probed: a moved tunnel
	// gets its new mark and this tick already measures it there.
	_ = u.applyTransportAssignments(ctx)

	u.probePool(ctx, u.healthConfigSnapshot())

	if addrs, err := u.Backend.Addrs(ctx); err == nil {
		for _, v := range LeaseVerdicts(addrs, uplinks, false, "") {
			u.emit(events.EventWANLeaseWarning, map[string]any{
				"rule": v.Rule, "level": string(v.Level), "message": v.Message,
			})
		}
	}
}
