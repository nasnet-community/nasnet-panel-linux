package usecase

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"net/netip"
	"runtime"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"gorm.io/gorm"

	accountDomain "github.com/nasnet-community/nasnet-panel-linux/internal/account/domain"
	auditDomain "github.com/nasnet-community/nasnet-panel-linux/internal/audit/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/homevpn/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/homevpn/homevpntest"
	nodeDomain "github.com/nasnet-community/nasnet-panel-linux/internal/node/domain"
	nodeUC "github.com/nasnet-community/nasnet-panel-linux/internal/node/usecase"
	settingDomain "github.com/nasnet-community/nasnet-panel-linux/internal/setting/domain"
	setupDomain "github.com/nasnet-community/nasnet-panel-linux/internal/setup/domain"
	subDomain "github.com/nasnet-community/nasnet-panel-linux/internal/subscription/domain"
	subUsecase "github.com/nasnet-community/nasnet-panel-linux/internal/subscription/usecase"
	productXray "github.com/nasnet-community/nasnet-panel-linux/pkg/product/xray"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/xray/realitydest"
)

const (
	routerID = 1
	// The login of the sample VPS. It may show up nowhere.
	password = "correct-horse-battery"
)

var testNow = time.Date(2026, 12, 24, 9, 0, 0, 0, time.UTC)

// world is everything outside the job that outlives a restart.
type world struct {
	*homevpntest.Parts
	t *testing.T

	mu          sync.Mutex
	row         string
	rows        []string // every version of it
	nodes       map[uint]*nodeDomain.Node
	inbounds    map[uint]*nodeDomain.Inbound
	tunnels     map[uint]*nodeDomain.ReverseTunnel
	people      map[uint]*subDomain.Subscription
	accounts    map[uint]*accountDomain.Account
	today       map[uint]int64
	installed   map[string]bool  // our part is on that VPS
	again       []netip.AddrPort // agents asked without their row
	last        uint
	calls       []string
	breaks      map[string][]error
	holders     map[int]string
	xrayAt      time.Time // when Xray started
	xrayPID     int64
	pushStarts  bool // the next config has Xray start again
	xrayStopped bool
	stillHas    *domain.XrayPart            // of the VPN server, in the last config this router got
	looking     func(context.Context)       // while somebody looks at a VPS
	cleaning    func(context.Context)       // while a VPS is cleaned
	resolving   func(context.Context)       // while a name is looked up
	picked      string                      // this router's Xray, picked by hand
	sending     func(context.Context) error // while the VPS gets a build
	online      map[string]bool
	down        bool // no tunnel comes up
	untested    bool // the site is silent
	siteGone    bool
	newCodes    bool // a new site turns the old names away
	asked       []domain.SiteQuery
	always      map[string]error
	audits      []auditDomain.AuditLog
	now         time.Time
	resolved    map[string]string

	epoch      int // of the panel that runs now
	ops, cutAt int
	cutAfter   bool
	cut        chan struct{}
}

func newWorld(t *testing.T) *world {
	w := &world{
		Parts: homevpntest.New(), t: t,
		nodes:    map[uint]*nodeDomain.Node{routerID: {ID: routerID, Name: "This router", IP: "127.0.0.1", ConnectMode: nodeDomain.ConnectModeLocal, IsActive: true}},
		inbounds: map[uint]*nodeDomain.Inbound{}, tunnels: map[uint]*nodeDomain.ReverseTunnel{},
		people: map[uint]*subDomain.Subscription{}, accounts: map[uint]*accountDomain.Account{},
		today: map[uint]int64{}, installed: map[string]bool{}, last: 10, breaks: map[string][]error{},
		holders: map[int]string{}, online: map[string]bool{}, now: testNow, xrayAt: testNow, xrayPID: 700,
		resolved: map[string]string{homevpntest.SiteName: "192.0.2.80"},
	}
	return w
}

// fail lets the next call of that name go wrong once, whoever has it.
func (w *world) fail(method string, err error) {
	w.Parts.Fail(method, err)
	w.mu.Lock()
	defer w.mu.Unlock()
	w.breaks[method] = append(w.breaks[method], err)
}

// failAlways lets every call of that name go wrong, until it gets nil.
func (w *world) failAlways(method string, err error) {
	w.mu.Lock()
	defer w.mu.Unlock()
	if w.always == nil {
		w.always = map[string]error{}
	}
	w.always[method] = err
}

// history is every call so far. The panel may still be at work behind a test.
func (w *world) history() []string {
	w.mu.Lock()
	defer w.mu.Unlock()
	return slices.Clone(w.calls)
}

func (w *world) saved() string {
	w.mu.Lock()
	defer w.mu.Unlock()
	return w.row
}

// broken is the failure somebody ordered for this call. The caller has mu.
func (w *world) broken(method string) error {
	if next := w.breaks[method]; len(next) > 0 {
		w.breaks[method] = next[1:]
		return next[0]
	}
	return w.always[method]
}

// plug is the world as one start of the panel sees it. After a power cut nothing
// of that panel gets through any more.
type plug struct {
	*world
	epoch int
}

// do is one call. change is what it does, and where a power cut can hit it.
func (p plug) do(change func() error, method string, args ...any) error {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.epoch != p.world.epoch {
		runtime.Goexit()
	}
	line := method
	for _, a := range args {
		line += fmt.Sprintf(" %v", a)
	}
	p.calls = append(p.calls, line)
	if err := p.broken(method); err != nil {
		return err
	}
	if change == nil {
		return nil
	}
	p.ops++
	if p.ops == p.cutAt && !p.cutAfter {
		p.off()
	}
	err := change()
	if p.ops == p.cutAt {
		p.off()
	}
	return err
}

func (p plug) off() {
	p.world.epoch++
	close(p.cut)
	runtime.Goexit()
}

// look reads without being a call.
func (p plug) look(read func()) {
	p.mu.Lock()
	defer p.mu.Unlock()
	read()
}

func (w *world) id() uint { w.last++; return w.last }

func (p plug) GetByKey(_ context.Context, key string) (*settingDomain.Setting, error) {
	row := ""
	var err error
	p.look(func() { row, err = p.row, p.broken("GetByKey") })
	if err != nil {
		return nil, err
	}
	if row == "" {
		return nil, gorm.ErrRecordNotFound
	}
	return &settingDomain.Setting{Key: key, Value: row}, nil
}

func (p plug) UpdateMany(_ context.Context, rows []*settingDomain.Setting) error {
	return p.do(func() error {
		p.row = rows[0].Value
		p.rows = append(p.rows, p.row)
		return nil
	}, "save")
}

func (p plug) LocalNodeID() uint { return routerID }

func (p plug) GetNodeWithSystemStats(_ context.Context, id uint) (*nodeDomain.Node, error) {
	out := &nodeDomain.Node{ID: id}
	p.look(func() { out.XrayStopped, out.XrayUptime = p.xrayStopped, int64(p.now.Sub(p.xrayAt)/time.Second) })
	return out, nil
}

func (p plug) RestartXray(_ context.Context, id uint) error {
	return p.do(func() error { p.startXray(); return nil }, "RestartXray", id)
}

func (w *world) startXray() { w.xrayAt, w.xrayPID = w.now, w.xrayPID+1 }

func (p plug) XrayPID(context.Context, uint) (pid int64, err error) {
	p.look(func() { pid = p.xrayPID })
	return pid, nil
}

func (p plug) BuiltinXray(context.Context) (version string) {
	p.look(func() { version = p.picked })
	return version
}

func (p plug) ListNodes(context.Context) (out []*nodeDomain.Node, _ error) {
	p.look(func() {
		for _, n := range p.nodes {
			c := *n
			out = append(out, &c)
		}
	})
	return out, nil
}

func (p plug) GetNode(_ context.Context, id uint) (out *nodeDomain.Node, err error) {
	p.look(func() {
		if n := p.nodes[id]; n != nil {
			c := *n
			c.XrayStopped = c.XrayStopped || (id == routerID && p.xrayStopped)
			out = &c
		} else {
			err = gorm.ErrRecordNotFound
		}
	})
	return out, err
}

func (p plug) CreateNode(_ context.Context, name, ip, country, _ string, _, agentPort int, mode string, _, _ bool) (out *nodeDomain.Node, err error) {
	err = p.do(func() error {
		n := nodeDomain.Node{ID: p.id(), Name: name, IP: ip, CountryCode: country, AgentPort: agentPort, ConnectMode: mode, IsActive: true}
		p.nodes[n.ID] = &n
		c := n
		out = &c
		return nil
	}, "CreateNode", ip)
	return out, err
}

func (p plug) UpdateNode(_ context.Context, n *nodeDomain.Node) error {
	return p.do(func() error { c := *n; p.nodes[n.ID] = &c; return nil }, "UpdateNode", n.ID)
}

func (p plug) DeleteNode(ctx context.Context, id uint, force bool) error {
	return p.do(func() error {
		for _, t := range p.tunnels {
			if *t.PortalNodeID == id {
				return errors.New("a tunnel still uses it")
			}
		}
		for in, row := range p.inbounds {
			if row.NodeID == id {
				p.dropInbound(in)
			}
		}
		delete(p.nodes, id)
		return nil
	}, "DeleteNode", id, force)
}

func copyInbound(in *nodeDomain.Inbound) *nodeDomain.Inbound {
	c := *in
	if in.RealitySettings != nil {
		r := *in.RealitySettings
		r.ServerNames = slices.Clone(r.ServerNames)
		c.RealitySettings = &r
	}
	return &c
}

func (p plug) ListInbounds(_ context.Context, node uint) (out []*nodeDomain.Inbound, _ error) {
	p.look(func() {
		for _, in := range p.inbounds {
			if in.NodeID == node {
				out = append(out, copyInbound(in))
			}
		}
	})
	return out, nil
}

func (p plug) GetInbound(_ context.Context, id uint) (out *nodeDomain.Inbound, err error) {
	p.look(func() {
		if in := p.inbounds[id]; in != nil {
			out = copyInbound(in)
		} else {
			err = gorm.ErrRecordNotFound
		}
	})
	return out, err
}

// sent is a config that a VPS gets. Without the tunnel people would leave from
// there, and the rule that stops them needs their connection's name.
func (p plug) sent(ctx context.Context, node uint) {
	if nodeUC.ShouldSkipPush(ctx) {
		return
	}
	p.look(func() {
		if p.pushStarts {
			p.pushStarts = false
			p.startXray()
		}
	})
	part, known := p.Xray.Part(node)
	if node == routerID {
		p.look(func() {
			if p.stillHas = nil; known {
				p.stillHas = &part
			}
		})
		return
	}
	p.look(func() {
		for _, in := range p.inbounds {
			if in.NodeID != node {
				continue
			}
			if !slices.Contains(part.InboundTags, in.Tag) {
				p.t.Errorf("the VPS gets a config that doesn't know %s: %+v", in.Tag, part)
			}
			people, tunnel := false, false
			for _, a := range p.accounts {
				people = people || a.InboundID == in.ID
			}
			for _, t := range p.tunnels {
				tunnel = tunnel || *t.PortalInboundID == in.ID
			}
			if people && !in.IsDisabled && !tunnel {
				p.t.Error("people would leave from the VPS itself")
			}
			if len(part.TunnelTags) > 0 && !tunnel {
				p.t.Errorf("the VPS is told of a tunnel that is gone: %+v", part)
			}
		}
	})
}

// pushes is what sends a config. The world looks at each.
type pushes struct {
	*homevpntest.Xray
	p plug
}

func (x pushes) PushConfigViaAgent(ctx context.Context, node uint) error {
	if err := x.Xray.PushConfigViaAgent(ctx, node); err != nil {
		return err
	}
	x.p.sent(ctx, node)
	return nil
}

func (p plug) AddInbound(ctx context.Context, in *nodeDomain.Inbound) error {
	err := p.do(func() error {
		for _, other := range p.inbounds {
			if other.NodeID == in.NodeID && (other.Port == in.Port || other.Tag == in.Tag) {
				return errors.New("this port or tag is taken")
			}
		}
		if _, known := p.Xray.Part(in.NodeID); !known {
			p.t.Errorf("Xray gets %s without the rules of the VPN server", in.Tag)
		}
		in.ID = p.id()
		p.inbounds[in.ID] = copyInbound(in)
		return nil
	}, "AddInbound", in.NodeID, in.Port)
	p.sent(ctx, in.NodeID)
	return err
}

func (p plug) UpdateInbound(ctx context.Context, in *nodeDomain.Inbound) error {
	err := p.do(func() error { p.inbounds[in.ID] = copyInbound(in); return nil }, "UpdateInbound", in.NodeID, in.Port)
	p.sent(ctx, in.NodeID)
	return err
}

func (p plug) ToggleInboundDisabled(ctx context.Context, id uint) (*nodeDomain.Inbound, error) {
	var node uint
	err := p.do(func() error {
		in := p.inbounds[id]
		node = in.NodeID
		for _, t := range p.tunnels {
			if *t.PortalInboundID == id && !in.IsDisabled {
				return errors.New("a tunnel still uses it")
			}
		}
		in.IsDisabled = !in.IsDisabled
		return nil
	}, "ToggleInboundDisabled", id)
	if err == nil {
		p.sent(ctx, node)
	}
	return nil, err
}

func (w *world) dropInbound(id uint) {
	delete(w.inbounds, id)
	for a, row := range w.accounts {
		if row.InboundID == id {
			delete(w.accounts, a)
		}
	}
}

func (p plug) DeleteInbound(_ context.Context, id uint) error {
	return p.do(func() error {
		for _, t := range p.tunnels {
			if *t.PortalInboundID == id {
				return errors.New("a tunnel still uses it")
			}
		}
		p.dropInbound(id)
		return nil
	}, "DeleteInbound", id)
}

// MigrateInbound turns the old one off, like the real one.
func (p plug) MigrateInbound(ctx context.Context, from, to uint) (*nodeUC.InboundMigrationResult, error) {
	var node uint
	err := p.do(func() error {
		if p.inbounds[from] == nil || p.inbounds[to] == nil {
			return gorm.ErrRecordNotFound
		}
		for _, a := range p.accounts {
			if a.InboundID == from {
				a.InboundID = to
			}
		}
		p.inbounds[from].IsDisabled = true
		node = p.inbounds[to].NodeID
		return nil
	}, "MigrateInbound", from, to)
	if err == nil {
		p.sent(ctx, node)
	}
	return &nodeUC.InboundMigrationResult{}, err
}

func (p plug) CheckRealityDest(_ context.Context, node uint, r *nodeDomain.RealitySettings) (out *realitydest.Report, _ error) {
	err := p.do(nil, "CheckRealityDest", node, r.Dest)
	p.look(func() { out = &realitydest.Report{OK: !p.siteGone} })
	return out, err
}

func (p plug) SyncSingleNodeByID(_ context.Context, id uint) error {
	return p.do(func() error {
		for _, t := range p.tunnels {
			if *t.PortalNodeID == id && !p.down {
				t.State, t.StateSince, t.LastSeenAt = nodeDomain.ReverseTunnelConnected, &testNow, &p.now
			}
		}
		return nil
	}, "SyncSingleNodeByID", id)
}

func (p plug) ListReverseTunnels(_ context.Context, node uint) (out []*nodeUC.ReverseTunnelView, _ error) {
	p.look(func() {
		for _, t := range p.tunnels {
			if *t.PortalNodeID == node || *t.BridgeNodeID == node {
				c := *t
				out = append(out, &nodeUC.ReverseTunnelView{ReverseTunnel: &c})
			}
		}
	})
	return out, nil
}

func (p plug) CreateReverseTunnel(ctx context.Context, t *nodeDomain.ReverseTunnel) (*nodeUC.ReverseTunnelView, error) {
	err := p.do(func() error {
		if in := p.inbounds[*t.PortalInboundID]; in == nil || in.IsDisabled {
			return errors.New("this connection is off")
		}
		t.ID = p.id()
		t.PortalTag, t.BridgeTag = fmt.Sprintf("rvs-in-%d", t.ID), fmt.Sprintf("rvs-out-%d", t.ID)
		c := *t
		p.tunnels[t.ID] = &c
		return nil
	}, "CreateReverseTunnel", *t.PortalNodeID, *t.BridgeNodeID)
	p.sent(ctx, *t.PortalNodeID)
	return &nodeUC.ReverseTunnelView{ReverseTunnel: t}, err
}

func (p plug) DeleteReverseTunnel(ctx context.Context, id uint) error {
	var node uint
	err := p.do(func() error {
		node = *p.tunnels[id].PortalNodeID
		delete(p.tunnels, id)
		return nil
	}, "DeleteReverseTunnel", id)
	if err == nil {
		p.sent(ctx, node)
	}
	return err
}

func (p plug) CreateManual(_ context.Context, r *subUsecase.ManualSubscriptionRequest) (*subDomain.Subscription, []string, error) {
	sub := &subDomain.Subscription{Label: r.Label, IsManual: true, Status: subDomain.SubscriptionStatusActive, CreatedAt: testNow, DataLimit: r.DataLimit, EndDate: r.EndDate}
	err := p.do(func() error {
		if in := p.inbounds[r.InboundIDs[0]]; in == nil || in.IsDisabled {
			return errors.New("this connection is off")
		}
		sub.ID = p.id()
		c := *sub
		p.people[sub.ID] = &c
		return nil
	}, "CreateManual", r.Label)
	if err != nil {
		return nil, nil, err
	}
	return sub, nil, p.do(func() error { p.join(sub.ID, r.InboundIDs[0]); return nil }, "account")
}

// join gives a person an account on a connection.
func (w *world) join(sub, inbound uint) uint {
	id := w.id()
	w.accounts[id] = &accountDomain.Account{
		ID: id, InboundID: inbound, SubscriptionID: &sub, Email: fmt.Sprintf("p%d@home", sub),
		UUID: fmt.Sprintf("0e4bd1a9-3c0c-4f5a-9d55-%012d", sub), Status: accountDomain.AccountStatusActive, Source: accountDomain.AccountSourceManual,
	}
	return id
}

func (p plug) GetByID(_ context.Context, id uint) (out *subDomain.Subscription, err error) {
	p.look(func() {
		if s := p.people[id]; s != nil {
			c := *s
			out = &c
		} else {
			err = gorm.ErrRecordNotFound
		}
	})
	return out, err
}

func (p plug) ListAllSubscriptions(_ context.Context, _ string, _, limit int) (out []*subDomain.Subscription, _ error) {
	p.look(func() {
		for _, s := range p.people {
			c := *s
			out = append(out, &c)
		}
	})
	slices.SortFunc(out, func(a, b *subDomain.Subscription) int { return int(b.ID) - int(a.ID) })
	return out[:min(limit, len(out))], nil
}

func (p plug) ListDailyUsageRecords(_ context.Context, id uint, _ int) (out []*subDomain.SubscriptionDailyUsage, _ error) {
	p.look(func() {
		if n := p.today[id]; n > 0 {
			out = append(out, &subDomain.SubscriptionDailyUsage{SubscriptionID: id, Date: p.now.Truncate(24 * time.Hour), DataUsed: n})
		}
	})
	return out, nil
}

func (p plug) status(id uint, to subDomain.SubscriptionStatus, method string) error {
	return p.do(func() error { p.people[id].Status = to; return nil }, method, id)
}

func (p plug) RenameSubscription(_ context.Context, id uint, label string) error {
	return p.do(func() error { p.people[id].Label = label; return nil }, "RenameSubscription", id, label)
}

func (p plug) SetCustomDataLimit(_ context.Context, id uint, gb *float64) error {
	return p.do(func() error {
		sub, limit := p.people[id], int64(*gb*subDomain.GB)
		sub.CustomDataLimit = &limit
		if sub.Status == subDomain.SubscriptionStatusTrafficExhausted && !sub.IsDataExhausted() {
			p.letIn(id, true)
		}
		return nil
	}, "SetCustomDataLimit", id)
}

func (p plug) SetCustomEndDate(_ context.Context, id uint, end *time.Time, custom bool) (*subDomain.Subscription, error) {
	return nil, p.do(func() error {
		sub := p.people[id]
		sub.CustomEndDate, sub.IsEndDateCustom = end, custom
		if sub.Status == subDomain.SubscriptionStatusExpired && !sub.IsExpired() {
			p.letIn(id, true)
		}
		return nil
	}, "SetCustomEndDate", id)
}

func (p plug) ResetDataUsed(_ context.Context, id uint) error {
	return p.do(func() error { p.people[id].DataUsed = 0; return nil }, "ResetDataUsed", id)
}

// letIn is what the panel does to the accounts too. The caller holds the lock.
func (w *world) letIn(id uint, in bool) {
	status := accountDomain.AccountStatusDisabled
	if in {
		status, w.people[id].Status = accountDomain.AccountStatusActive, subDomain.SubscriptionStatusActive
	}
	for _, a := range w.accounts {
		if *a.SubscriptionID == id {
			a.Status = status
		}
	}
}

func (p plug) stop(over func(*subDomain.Subscription) bool, as subDomain.SubscriptionStatus) error {
	p.look(func() {
		for id, sub := range p.people {
			if sub.Status == subDomain.SubscriptionStatusActive && over(sub) {
				sub.Status = as
				p.letIn(id, false)
			}
		}
	})
	return nil
}

func (p plug) CheckAndExpireSubscriptions(context.Context) error {
	return p.stop((*subDomain.Subscription).IsExpired, subDomain.SubscriptionStatusExpired)
}

func (p plug) CheckAndExpireByDataLimit(context.Context) error {
	return p.stop((*subDomain.Subscription).IsDataExhausted, subDomain.SubscriptionStatusTrafficExhausted)
}

func (p plug) RegenerateUUID(_ context.Context, id uint) (*subDomain.Subscription, error) {
	return nil, p.do(func() error {
		for old, a := range p.accounts {
			if *a.SubscriptionID == id {
				delete(p.accounts, old)
				now := p.accounts[p.join(id, a.InboundID)]
				now.UUID = fmt.Sprintf("0e4bd1a9-3c0c-4f5a-9d55-%012d", 5000+p.last)
				now.Email = fmt.Sprintf("p%d-%d@home", id, p.last) // part of the UUID is in it
				break
			}
		}
		return nil
	}, "RegenerateUUID", id)
}

func (p plug) PauseSubscription(_ context.Context, id uint) error {
	return p.status(id, subDomain.SubscriptionStatusPaused, "PauseSubscription")
}

func (p plug) ResumeSubscription(_ context.Context, id uint) error {
	return p.status(id, subDomain.SubscriptionStatusActive, "ResumeSubscription")
}

func (p plug) DeleteSubscription(_ context.Context, id uint) error {
	return p.do(func() error {
		delete(p.people, id)
		for a, row := range p.accounts {
			if *row.SubscriptionID == id {
				delete(p.accounts, a)
			}
		}
		return nil
	}, "DeleteSubscription", id)
}

func (p plug) accountsOf(is func(*accountDomain.Account) bool) (out []*accountDomain.Account) {
	p.look(func() {
		for _, a := range p.accounts {
			if is(a) {
				c := *a
				out = append(out, &c)
			}
		}
	})
	slices.SortFunc(out, func(a, b *accountDomain.Account) int { return cmp.Compare(a.ID, b.ID) })
	return out
}

func (p plug) ListAccountsByInbound(_ context.Context, id uint) (_ []*accountDomain.Account, err error) {
	p.look(func() { err = p.broken("ListAccountsByInbound") })
	return p.accountsOf(func(a *accountDomain.Account) bool { return a.InboundID == id }), err
}

func (p plug) ListAccountsBySubscription(_ context.Context, id uint) ([]*accountDomain.Account, error) {
	return p.accountsOf(func(a *accountDomain.Account) bool { return *a.SubscriptionID == id }), nil
}

func (p plug) EnableAccount(_ context.Context, id uint) error {
	return p.do(func() error { p.accounts[id].Status = accountDomain.AccountStatusActive; return nil }, "EnableAccount", id)
}

func (p plug) DisableAccount(_ context.Context, id uint) error {
	return p.do(func() error { p.accounts[id].Status = accountDomain.AccountStatusDisabled; return nil }, "DisableAccount", id)
}

func (p plug) DeleteAccount(_ context.Context, id uint) error {
	return p.do(func() error { delete(p.accounts, id); return nil }, "DeleteAccount", id)
}

// GenerateAccountLink is built by the panel's own link builder.
func (p plug) GenerateAccountLink(_ context.Context, id uint) (link string, err error) {
	p.look(func() {
		a := *p.accounts[id]
		in := copyInbound(p.inbounds[a.InboundID])
		in.Node = p.nodes[in.NodeID]
		a.Inbound = in
		link, err = productXray.Link(a.LinkDetails()[0], in.Remark)
	})
	return link, err
}

func (p plug) TryLink(_ context.Context, sub uint, link, site string) (bool, error) {
	at := link[strings.Index(link, "@")+1 : strings.Index(link, "?")]
	err := p.do(nil, "TryLink", at, site)
	if err == nil && p.untested {
		return false, errors.New("the site is silent")
	}
	return true, err
}

func (p plug) PortHolder(_ context.Context, port int, but uint) (holder string, free int, err error) {
	err = p.do(nil, "PortHolder", port)
	p.look(func() {
		holder = p.holders[port]
		for _, in := range p.inbounds {
			if in.NodeID == routerID && in.Port == port && in.ID != but {
				holder = in.Remark
			}
		}
	})
	if holder == "" {
		return "", 0, err
	}
	return holder, 8443, err
}

func (p plug) First(_ context.Context, id uint) (setupDomain.FirstPhone, error) {
	if _, err := p.GetByID(nil, id); err != nil {
		return setupDomain.FirstPhone{}, setupDomain.ErrNoSuchPerson
	}
	return setupDomain.FirstPhone{Packets: -1}, nil
}

func (p plug) Log(_ context.Context, e *auditDomain.AuditLog) {
	p.look(func() { p.audits = append(p.audits, *e) })
}
func (p plug) List(context.Context, auditDomain.AuditListFilters) ([]*auditDomain.AuditLog, int64, error) {
	return nil, 0, nil
}
func (p plug) Cleanup(context.Context, int) (int64, error) { return 0, nil }
func (p plug) Stop()                                       {}

// during runs what a test wants to happen in the middle of a call.
func (p plug) during(ctx context.Context, which func(*world) func(context.Context)) {
	var do func(context.Context)
	p.look(func() { do = which(p.world) })
	if do != nil {
		do(ctx)
	}
}

// servers is the VPS: it remembers what is on it.
type servers struct {
	*homevpntest.VPS
	p plug
}

func (v servers) LookAtVPS(ctx context.Context, a domain.VPSAccess, port int) (domain.VPSCheck, error) {
	v.p.during(ctx, func(w *world) func(context.Context) { return w.looking })
	out, err := v.VPS.LookAtVPS(ctx, a, port)
	v.p.look(func() {
		for _, n := range v.p.nodes {
			if n.IP == a.Address.String() && v.p.installed[n.IP] && err == nil && out.Result == domain.VPSReady {
				out.Result = domain.VPSHasAgent // without its row it may be replaced
			}
		}
	})
	return out, err
}

func (v servers) InstallOnVPS(ctx context.Context, in domain.VPSInstall, tell domain.Progress) (out domain.VPSInstalled, err error) {
	if in.Access.Login.Password != password {
		return out, domain.Fail(domain.CodeVPSLogin, nil, fmt.Errorf("ssh: %s was not accepted", in.Access.Login.Password.Reveal()))
	}
	if !strings.Contains(v.p.saved(), `"begun":true`) {
		v.p.t.Error("the power may go in the middle of the install, and nothing says that it began")
	}
	if out, err = v.VPS.InstallOnVPS(ctx, in, tell); err != nil {
		return out, err
	}
	return out, v.p.do(func() error { v.p.installed[in.Access.Address.String()] = true; return nil }, "installed")
}

func (v servers) RemoveFromVPS(ctx context.Context, was domain.VPSInstalled) error {
	v.p.during(ctx, func(w *world) func(context.Context) { return w.cleaning })
	if err := v.VPS.RemoveFromVPS(ctx, was); err != nil {
		return err
	}
	answers := false
	v.p.look(func() {
		old, again := nodeUC.OldAgentFrom(ctx)
		if again {
			v.p.again = append(v.p.again, old.At)
		}
		answers = v.p.installed[was.Address.String()] && (again || v.p.nodes[was.NodeID] != nil)
	})
	if !answers {
		return domain.Fail(domain.CodeVPSUnreachable, nil, nil)
	}
	return v.p.do(func() error { delete(v.p.installed, was.Address.String()); return nil }, "removed")
}

func (v servers) UpdateVPS(ctx context.Context, on domain.VPSInstalled, u domain.VPSUpdate, tunnel uint) error {
	var sending func(context.Context) error
	v.p.look(func() { sending = v.p.sending })
	if sending != nil {
		if err := sending(ctx); err != nil {
			return err
		}
	}
	return v.VPS.UpdateVPS(ctx, on, u, tunnel)
}

// finder is the search for sites. It remembers what it was asked.
type finder struct {
	*homevpntest.Sites
	p plug
}

func (f finder) ask(q domain.SiteQuery, found domain.Site, err error) (domain.Site, error) {
	f.p.look(func() { f.p.world.asked = append(f.p.world.asked, q); found.Keeps = !f.p.newCodes })
	return found, err
}

func (f finder) FindSite(ctx context.Context, q domain.SiteQuery, tell func(domain.SiteSearch)) (domain.Site, error) {
	found, err := f.Sites.FindSite(ctx, q, tell)
	return f.ask(q, found, err)
}

func (f finder) CheckSite(ctx context.Context, q domain.SiteQuery, name string) (domain.Site, error) {
	found, err := f.Sites.CheckSite(ctx, q, name)
	return f.ask(q, found, err)
}

// panel is one start of the panel in the world.
type panel struct {
	*Service
	w    *world
	stop context.CancelFunc
}

// boot starts the panel. The last one, if any, is dead from now on.
func (w *world) boot() *panel {
	w.mu.Lock()
	w.epoch++
	w.cut = make(chan struct{})
	w.stillHas = nil // a panel that starts sends its config anew
	p := plug{w, w.epoch}
	w.mu.Unlock()
	ctx, stop := context.WithCancel(context.Background())
	w.t.Cleanup(stop)
	s := New(ctx, Deps{
		Rows: p, Nodes: p, Xray: pushes{w.Xray, p}, Subs: p, Switches: p, Accounts: p, Audit: p,
		Online: func(email string, _ uint) (on bool) { p.look(func() { on = w.online[email] }); return on },
		Now:    func() (now time.Time) { p.look(func() { now = w.now }); return now },
	})
	s.waits = waits{address: 5 * time.Millisecond, tunnel: 5 * time.Millisecond, every: time.Millisecond, ask: time.Millisecond, look: time.Hour, people: time.Hour, leave: time.Hour, line: time.Hour, settle: time.Minute, busy: 50 * time.Millisecond}
	s.half = true // until the first look is over
	return &panel{s, w, stop}
}

// looked waits for the look at everything that comes after a start.
func (p *panel) looked() {
	p.w.t.Helper()
	p.until("the look after the start is over", func() bool { p.mu.Lock(); defer p.mu.Unlock(); return !p.half && p.turn == nil })
}

func (p *panel) start() *panel {
	w := p.w
	plugged := plug{w, w.epoch}
	p.Start(p.context(), Parts{
		Server: plugged, Setup: w.Home, Login: w.Home, Sites: finder{w.Sites, plugged}, VPS: servers{w.VPS, plugged}, Lines: w.Home,
		PublicIP: w.Home, Modem: w.Home, Outside: w.Home, Address: w.Home,
		InIran: func(_ context.Context, ip netip.Addr) bool { return ip != netip.MustParseAddr("198.51.100.45") },
		Resolve: func(ctx context.Context, name string) (ip netip.Addr, err error) {
			plugged.during(ctx, func(w *world) func(context.Context) { return w.resolving })
			plugged.look(func() { ip, err = netip.ParseAddr(w.resolved[name]) })
			return ip, err
		},
		HasLines: func(context.Context) (bool, error) { return true, nil },
	})
	return p
}

func (p *panel) context() context.Context {
	ctx, stop := context.WithCancel(context.Background())
	last := p.stop
	p.stop = func() { stop(); last() }
	p.w.t.Cleanup(stop)
	return ctx
}

// wait ends with the job, or with the power.
func (p *panel) wait() domain.Run {
	p.w.t.Helper()
	late := time.After(20 * time.Second)
	for {
		p.mu.Lock()
		job, busy := p.job, p.row.working()
		p.mu.Unlock()
		if job == nil && !busy {
			break
		}
		var done chan struct{}
		if job != nil {
			done = job.done
		}
		select {
		case <-done:
			select {
			case <-p.w.cut:
				return domain.Run{}
			case <-time.After(time.Millisecond):
			}
		case <-p.w.cut:
			return domain.Run{}
		case <-time.After(5 * time.Millisecond):
		case <-late:
			p.w.t.Fatalf("the job never ends: %+v", p.now().Job)
		}
	}
	run, err := p.Run(context.Background())
	if err != nil {
		p.w.t.Fatal(err)
	}
	return run
}

func (p *panel) until(what string, is func() bool) {
	p.w.t.Helper()
	for range 5000 {
		if is() {
			return
		}
		time.Sleep(time.Millisecond)
	}
	p.w.t.Fatalf("never: %s", what)
}

// cutDuring does something with the power about to go. False when it was over,
// with everything behind it, before that.
func (w *world) cutDuring(p *panel, do func()) bool {
	w.t.Helper()
	done := make(chan struct{})
	go func() { defer close(done); do() }()
	select {
	case <-done:
	case <-w.cut:
		return true
	}
	for range 20000 {
		p.mu.Lock()
		over := p.job == nil && !p.row.working() && p.turn == nil && len(p.row.Down) == 0
		p.mu.Unlock()
		select {
		case <-w.cut:
			return true
		default:
		}
		if over {
			return false
		}
		time.Sleep(time.Millisecond)
	}
	w.t.Fatal("neither the power cut nor the end came")
	return false
}

// getIn makes sure that everybody can use the server that is there.
func (p *panel) getIn(names ...string) {
	w := p.w
	w.t.Helper()
	sv := p.now().Server
	if sv == nil || sv.Off {
		w.t.Fatalf("no server is on: %+v", sv)
	}
	in, err := p.inboundOf(context.Background(), *sv)
	if err != nil || in == nil || in.IsDisabled {
		w.t.Fatalf("the connection is %+v %v", in, err)
	}
	w.mu.Lock()
	defer w.mu.Unlock()
	var got []string
	for _, a := range w.accounts {
		if a.InboundID != in.ID {
			w.t.Errorf("account %d is on connection %d, not on %d", a.ID, a.InboundID, in.ID)
		}
		got = append(got, w.people[*a.SubscriptionID].Label)
	}
	slices.Sort(got)
	slices.Sort(names)
	if !slices.Equal(got, names) || len(w.people) != len(names) {
		w.t.Errorf("people %v (%d in all), want %v", got, len(w.people), names)
	}
}

// swept waits until nothing is left to take down.
func (p *panel) swept() {
	p.w.t.Helper()
	for range 2000 {
		if len(p.now().Down) == 0 {
			return
		}
		time.Sleep(time.Millisecond)
	}
	p.w.t.Fatalf("still there: %+v", p.now().Down)
}

func publicIP() domain.Request {
	return domain.Request{On: true, Way: domain.WayPublicIP, Person: "Sara"}
}

// overVPS signs in, as the wizard's check does.
func (p *panel) overVPS() domain.Request {
	id := p.logins.put(domain.VPSAccess{Address: homevpntest.VPSAddr, SSHPort: 22, User: "root", HostKey: homevpntest.HostKey, Login: domain.Login{Password: password}})
	return domain.Request{On: true, Way: domain.WayVPS, Person: "Sara",
		VPS: &domain.VPSRequest{Address: homevpntest.VPSAddr.String(), SSHPort: 22, User: "root", LoginID: id}}
}

func (p *panel) request(way domain.Way) domain.Request {
	if way == domain.WayVPS {
		return p.overVPS()
	}
	return publicIP()
}

// setUp is a panel with a VPN server that is on.
func setUp(t *testing.T, way domain.Way) (*world, *panel) {
	t.Helper()
	w := newWorld(t)
	p := w.boot().start()
	if _, err := p.SetUp(t.Context(), p.request(way)); err != nil {
		t.Fatal(err)
	}
	if run := p.wait(); run.Phase != domain.PhaseDone {
		t.Fatalf("%s: %+v", run.Phase, run.Error)
	}
	p.looked()
	return w, p
}

// sound says what doesn't fit together: one VPN server, one person of each
// name, and nothing left of a way that isn't used.
func (w *world) sound(way domain.Way, names ...string) {
	w.t.Helper()
	w.mu.Lock()
	defer w.mu.Unlock()
	node := uint(routerID)
	for id := range w.nodes {
		if way == domain.WayVPS && id != routerID {
			node = id
		}
	}
	if want := map[domain.Way][3]int{"": {1, 0, 0}, domain.WayPublicIP: {1, 1, 0}, domain.WayVPS: {2, 1, 1}}[way]; [3]int{len(w.nodes), len(w.inbounds), len(w.tunnels)} != want {
		w.t.Errorf("%d servers, %d connections and %d tunnels, want %v", len(w.nodes), len(w.inbounds), len(w.tunnels), want)
	}
	if way != domain.WayVPS && len(w.installed) != 0 {
		w.t.Errorf("our part is still on %v", w.installed)
	}
	if way == "" && w.stillHas != nil {
		w.t.Errorf("this router's config still has %+v", *w.stillHas)
	}
	var got []string
	for _, a := range w.accounts {
		in := w.inbounds[a.InboundID]
		if in == nil || in.NodeID != node || in.IsDisabled {
			w.t.Errorf("account %d is on %+v, not on the running connection", a.ID, in)
		}
		got = append(got, w.people[*a.SubscriptionID].Label)
	}
	slices.Sort(got)
	slices.Sort(names)
	if !slices.Equal(got, names) || len(w.people) != len(names) {
		w.t.Errorf("people %v (%d in all), want %v", got, len(w.people), names)
	}
}

// quiet makes sure the login never got into the row.
func (w *world) quiet() {
	w.t.Helper()
	w.mu.Lock()
	defer w.mu.Unlock()
	for _, row := range w.rows {
		if strings.Contains(row, password) || strings.Contains(row, "login_id") && !strings.Contains(row, `"login_id":""`) {
			w.t.Fatalf("the login is in the row: %s", row)
		}
	}
	if logs.has(password) {
		w.t.Fatal("the login is in the log")
	}
	for _, a := range w.audits {
		if strings.Contains(fmt.Sprintf("%+v", a), password) {
			w.t.Fatalf("the login is in the audit log: %+v", a)
		}
	}
}

// cutOr waits for the power cut. False when the job got to its end first.
func (w *world) cutOr(p *panel) bool {
	w.t.Helper()
	late := time.After(20 * time.Second)
	for {
		p.mu.Lock()
		done := p.job == nil && p.row.Job != nil && !p.row.working() && p.turn == nil
		p.mu.Unlock()
		select {
		case <-w.cut:
			return true
		case <-late:
			w.t.Fatal("neither the power cut nor the end came")
		case <-time.After(time.Millisecond):
		}
		if done {
			select {
			case <-w.cut:
				return true
			default:
				return false
			}
		}
	}
}
