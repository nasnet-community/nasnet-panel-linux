package usecase

import (
	"context"
	"net/netip"
	"sync"
	"time"

	accountDomain "github.com/nasnet-community/nasnet-panel-linux/internal/account/domain"
	auditDomain "github.com/nasnet-community/nasnet-panel-linux/internal/audit/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/homevpn/domain"
	networkDomain "github.com/nasnet-community/nasnet-panel-linux/internal/network/domain"
	nodeDomain "github.com/nasnet-community/nasnet-panel-linux/internal/node/domain"
	nodeUC "github.com/nasnet-community/nasnet-panel-linux/internal/node/usecase"
	settingDomain "github.com/nasnet-community/nasnet-panel-linux/internal/setting/domain"
	setupDomain "github.com/nasnet-community/nasnet-panel-linux/internal/setup/domain"
	subDomain "github.com/nasnet-community/nasnet-panel-linux/internal/subscription/domain"
	subUsecase "github.com/nasnet-community/nasnet-panel-linux/internal/subscription/usecase"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/events"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/logger"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/xray/realitydest"
)

const (
	// stopWait leaves the rest of the panel its part of the time systemd gives.
	stopWait = 15 * time.Second
	// changeLimit ends a small change that hangs. It goes on when the browser leaves.
	changeLimit = 3 * time.Minute
)

// What the job needs from the services that are there anyway.
type (
	// Rows keeps the one row of the VPN server.
	Rows interface {
		GetByKey(ctx context.Context, key string) (*settingDomain.Setting, error)
		UpdateMany(ctx context.Context, rows []*settingDomain.Setting) error
	}
	Nodes interface {
		LocalNodeID() uint
		ListNodes(ctx context.Context) ([]*nodeDomain.Node, error)
		GetNode(ctx context.Context, id uint) (*nodeDomain.Node, error)
		CreateNode(ctx context.Context, name, ip, country, datacenter string, apiPort, agentPort int, connectMode string, isStealth, isPersistentStealth bool) (*nodeDomain.Node, error)
		UpdateNode(ctx context.Context, node *nodeDomain.Node) error
		DeleteNode(ctx context.Context, id uint, force bool) error

		ListInbounds(ctx context.Context, nodeID uint) ([]*nodeDomain.Inbound, error)
		GetInbound(ctx context.Context, id uint) (*nodeDomain.Inbound, error)
		AddInbound(ctx context.Context, in *nodeDomain.Inbound) error
		UpdateInbound(ctx context.Context, in *nodeDomain.Inbound) error
		ToggleInboundDisabled(ctx context.Context, id uint) (*nodeDomain.Inbound, error)
		DeleteInbound(ctx context.Context, id uint) error
		MigrateInbound(ctx context.Context, from, to uint) (*nodeUC.InboundMigrationResult, error)

		CheckRealityDest(ctx context.Context, nodeID uint, r *nodeDomain.RealitySettings) (*realitydest.Report, error)

		// GetNodeWithSystemStats says how long Xray runs already.
		GetNodeWithSystemStats(ctx context.Context, id uint) (*nodeDomain.Node, error)
		// XrayPID is 0 while Xray doesn't run. Another one means that it started again.
		XrayPID(ctx context.Context, id uint) (int64, error)
		RestartXray(ctx context.Context, id uint) error
		// BuiltinXray is the version somebody picked for this router, empty for
		// the one that comes with the panel.
		BuiltinXray(ctx context.Context) string

		// SyncSingleNodeByID looks at a node now, its tunnels too.
		SyncSingleNodeByID(ctx context.Context, nodeID uint) error
		ListReverseTunnels(ctx context.Context, nodeID uint) ([]*nodeUC.ReverseTunnelView, error)
		CreateReverseTunnel(ctx context.Context, t *nodeDomain.ReverseTunnel) (*nodeUC.ReverseTunnelView, error)
		DeleteReverseTunnel(ctx context.Context, id uint) error
	}
	Subscriptions interface {
		CreateManual(ctx context.Context, req *subUsecase.ManualSubscriptionRequest) (*subDomain.Subscription, []string, error)
		GetByID(ctx context.Context, id uint) (*subDomain.Subscription, error)
		ListAllSubscriptions(ctx context.Context, status string, offset, limit int) ([]*subDomain.Subscription, error)
		ListDailyUsageRecords(ctx context.Context, subID uint, days int) ([]*subDomain.SubscriptionDailyUsage, error)

		RenameSubscription(ctx context.Context, id uint, label string) error
		SetCustomDataLimit(ctx context.Context, id uint, limitGB *float64) error
		SetCustomEndDate(ctx context.Context, id uint, endDate *time.Time, isCustom bool) (*subDomain.Subscription, error)
		ResetDataUsed(ctx context.Context, id uint) error
		CheckAndExpireSubscriptions(ctx context.Context) error
		CheckAndExpireByDataLimit(ctx context.Context) error
		// RegenerateUUID makes new accounts, so their IDs change.
		RegenerateUUID(ctx context.Context, id uint) (*subDomain.Subscription, error)
	}
	// Switches turns whole subscriptions on and off and deletes them.
	Switches interface {
		PauseSubscription(ctx context.Context, id uint) error
		ResumeSubscription(ctx context.Context, id uint) error
		DeleteSubscription(ctx context.Context, id uint) error
	}
	Accounts interface {
		ListAccountsByInbound(ctx context.Context, inboundID uint) ([]*accountDomain.Account, error)
		ListAccountsBySubscription(ctx context.Context, subID uint) ([]*accountDomain.Account, error)
		EnableAccount(ctx context.Context, id uint) error
		DisableAccount(ctx context.Context, id uint) error
		DeleteAccount(ctx context.Context, id uint) error
		GenerateAccountLink(ctx context.Context, id uint) (string, error)
	}
	// Server is what the setup of a VPN server already can do.
	Server interface {
		// TryLink is tested=false when the site is silent: that says nothing about the link.
		TryLink(ctx context.Context, subID uint, link, site string) (tested bool, err error)
		// PortHolder is empty for a free port. The connection "but" may keep its own.
		PortHolder(ctx context.Context, port int, but uint) (holder string, free int, err error)
		First(ctx context.Context, subID uint) (setupDomain.FirstPhone, error)
	}
)

// Deps is what the panel has before the router's network is up.
type Deps struct {
	Rows     Rows
	Nodes    Nodes
	Xray     XrayConfig
	Subs     Subscriptions
	Switches Switches
	Accounts Accounts
	Audit    auditDomain.AuditLogUsecase
	Bus      *events.EventBus
	Online   func(email string, nodeID uint) bool
	Now      func() time.Time
}

// Parts is the rest. It comes with Start.
type Parts struct {
	Server   Server
	Setup    HomeSetup
	Login    PanelLogin
	Sites    SiteFinder
	VPS      VPSInstaller
	Lines    HomeLines
	PublicIP PublicIPChecker
	Modem    ModemPorts
	Outside  OutsideCaller
	Address  AddressWatcher
	InIran   func(ctx context.Context, addr netip.Addr) bool
	// Resolve asks where a name leads, past every cache of this router.
	Resolve func(ctx context.Context, name string) (netip.Addr, error)
	// HasLines is false on a router nobody set up yet.
	HasLines func(ctx context.Context) (bool, error)
}

// Service is the VPN server on a home router: its job, its people and its row.
// The network service may call Hold, Begin and Drop before Start; the job then
// waits for it.
type Service struct {
	d Deps
	p Parts

	logins *vault
	waits  waits

	books sync.Mutex // one change of the row at a time

	mu      sync.Mutex
	row     saved
	unread  bool            // the row is there, but the database didn't give it
	base    context.Context // nil before Start
	stopped bool
	turn    *turn // the small change under way
	job     *running
	step    live
	check   *checking
	sites   searching
	rates   map[uint]rate
	leavers map[uint]leaver // who may still have something open and shouldn't
	in      map[uint]seen   // people who are let in, at the last look
	out     map[uint]usage  // people who are kept out, at the last look
	gone    map[uint]gone   // accounts to watch for a moment
	left    chan struct{}   // a click added to leavers
	since   time.Time       // of the last start, for "starting"
	unsure  bool            // a held request nobody could decide about yet
	half    bool            // a switch that isn't fully turned yet, or a modem nobody could ask
	said    string          // why that switch isn't, once in the log
	told    newKey          // a VPS whose new fingerprint somebody was told about
	// cleaning is closed once a silent VPS was asked to clean itself.
	cleaning chan struct{}
}

// turn is one small change. Only one is under way at a time.
type turn struct {
	over    chan struct{}
	giveWay func() // ends it early for somebody else, nil when it can't
	long    bool   // it may take minutes, so a click doesn't wait for it
}

// running is the job under way.
type running struct {
	cancel context.CancelFunc
	done   chan struct{}
}

// waits is how long the job is patient. Tests are not.
type waits struct {
	address, tunnel, every, queue time.Duration
	ask                           time.Duration // between two questions to the internet
	look                          time.Duration
	people                        time.Duration // between two looks at limits and last days
	leave                         time.Duration // more people may leave meanwhile, and one restart is enough for all
	line                          time.Duration // longer than a line that is gone counts as up
	settle                        time.Duration
	busy                          time.Duration // longer than a network change waits for its yes
}

// New reads what is saved, so the first Xray config already knows it.
func New(ctx context.Context, d Deps) *Service {
	if d.Now == nil {
		d.Now = time.Now
	}
	s := &Service{
		d: d, logins: newVault(domain.LoginKept), rates: map[uint]rate{},
		leavers: map[uint]leaver{}, out: map[uint]usage{}, gone: map[uint]gone{}, left: make(chan struct{}, 1),
		waits: waits{address: time.Minute, tunnel: 90 * time.Second, every: 2 * time.Second, ask: 10 * time.Second, look: time.Minute, people: 10 * time.Second, leave: 3 * time.Second, line: 30 * time.Second, settle: 90 * time.Second, busy: 4 * time.Minute},
	}
	s.unread = true
	if err := s.known(ctx); err != nil {
		logger.GetLogger().WithError(err).Error("[HomeVPN] Trying again later")
	}
	d.Xray.UseHomeVPN(s)
	return s
}

// Start goes on with what the last panel left and watches over what is on.
func (s *Service) Start(ctx context.Context, p Parts) {
	s.mu.Lock()
	s.p, s.base, s.since = p, ctx, s.d.Now()
	s.mu.Unlock()
	up := s.goOn(ctx)
	go func() {
		// Somebody else may read the row first, and still nobody took up its job.
		for ; !up; up = s.goOn(ctx) {
			select {
			case <-ctx.Done():
				return
			case <-time.After(s.waits.look):
			}
		}
		go s.waitForLine(ctx)
		go s.watchPeople(ctx)
		s.watch(ctx)
	}()
	go p.Address.WatchHomeAddress(ctx, s.knownAddress, s.addressChanged)
}

// Stop ends the job where it is. The next start goes on from there.
func (s *Service) Stop() {
	s.mu.Lock()
	s.stopped = true
	job, check := s.job, s.check
	var small chan struct{}
	if t := s.turn; t != nil {
		if small = t.over; t.giveWay != nil {
			t.giveWay()
		}
	}
	s.mu.Unlock()
	if check != nil {
		check.cancel()
	}
	late := time.After(stopWait)
	for _, done := range []chan struct{}{small, doneOf(job)} {
		if done == nil {
			continue
		}
		if job != nil && done == job.done {
			job.cancel()
		}
		select {
		case <-done:
		case <-late:
			logger.GetLogger().Warn("[HomeVPN] The VPN server is still busy; the next start goes on with it")
			return
		}
	}
	s.logins.wipe()
}

func doneOf(j *running) chan struct{} {
	if j == nil {
		return nil
	}
	return j.done
}

// goOn picks up what the last panel left: a held request and a job. False when
// the row can't be read yet.
func (s *Service) goOn(ctx context.Context) bool {
	if err := s.known(ctx); err != nil {
		logger.GetLogger().WithError(err).Error("[HomeVPN] Trying again later")
		return false
	}
	s.settleHeld(ctx)
	s.resume(ctx)
	return true
}

// claimNow makes the caller the only one who changes something, or refuses. Then
// other is the small change under way, nil for a job.
func (s *Service) claimNow() (end func(), other *turn, err error) { return s.take(turn{}) }

// aside is claimNow for the panel's own long work: its context ends as soon as
// somebody else wants to change something.
func (s *Service) aside(ctx context.Context) (context.Context, func(), error) {
	ctx, stop := context.WithCancel(ctx)
	end, _, err := s.take(turn{giveWay: stop})
	if err != nil {
		stop()
		return nil, nil, err
	}
	return ctx, func() { stop(); end() }, nil
}

func (s *Service) take(mine turn) (end func(), other *turn, err error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.stopped {
		return nil, nil, domain.ErrStopping
	}
	if s.job != nil || s.row.working() {
		return nil, nil, domain.ErrBusy
	}
	if s.turn != nil {
		if s.turn.giveWay != nil {
			s.turn.giveWay()
		}
		return nil, s.turn, domain.ErrBusy
	}
	mine.over = make(chan struct{})
	s.turn = &mine
	return func() {
		s.mu.Lock()
		s.turn = nil
		s.mu.Unlock()
		close(mine.over)
	}, nil, nil
}

// claim waits for a small change of somebody else, but not for a job. A click
// doesn't wait for a long one either: the page would give up before it is done.
func (s *Service) claim(ctx context.Context, mine turn, click bool) (end func(), err error) {
	if err := s.known(ctx); err != nil {
		return nil, err
	}
	for {
		end, other, err := s.take(mine)
		if other == nil || (click && other.long) {
			return end, err
		}
		select {
		case <-other.over:
		case <-ctx.Done():
			return nil, ctx.Err()
		}
	}
}

// claimLater is claim for the panel's own work: it waits for a job too.
func (s *Service) claimLater(ctx context.Context) (end func(), err error) {
	for {
		if end, err = s.claim(ctx, turn{}, false); err == nil {
			return end, nil
		}
		select {
		case <-ctx.Done():
			return nil, ctx.Err()
		case <-time.After(s.waits.every):
		}
	}
}

// change is claim for a request: the work goes on when the browser leaves.
func (s *Service) change(ctx context.Context) (context.Context, func(), error) {
	end, err := s.claim(ctx, turn{}, true)
	if err != nil {
		return nil, nil, err
	}
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), changeLimit)
	return ctx, func() { cancel(); end() }, nil
}

// tryLater has the watch look at the switch again in a minute.
func (s *Service) tryLater() {
	s.mu.Lock()
	s.half = true
	s.mu.Unlock()
}

// forgetLogin also ends a check under way, or it would bring its own login back.
func (s *Service) forgetLogin() {
	s.mu.Lock()
	s.dropCheck()
	s.mu.Unlock()
	s.logins.wipe()
}

// SetPanelAccess closes or opens the panel's login from outside.
func (s *Service) SetPanelAccess(ctx context.Context, homeOnly, confirmed bool, from networkDomain.Caller) (domain.PanelAccess, error) {
	got, verdicts, err := s.p.Login.SetPanelAccess(ctx, homeOnly, confirmed, from)
	if err != nil {
		return got, err
	}
	if len(verdicts) > 0 {
		return got, &Refused{Verdicts: verdicts}
	}
	s.audit(ctx, auditPanelAccess, map[string]any{"home_only": got.HomeOnly})
	return got, nil
}
