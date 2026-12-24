package usecase

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"time"

	"gorm.io/gorm"

	auditDomain "github.com/nasnet-community/nasnet-panel-linux/internal/audit/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/homevpn/domain"
	settingDomain "github.com/nasnet-community/nasnet-panel-linux/internal/setting/domain"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/logger"
)

const saveLimit = 15 * time.Second

// saved is the row of the VPN server. No login may ever be in it.
type saved struct {
	// Server is what runs, or ran before it was switched off.
	Server *server `json:"server,omitempty"`
	Held   *held   `json:"held,omitempty"`
	Job    *job    `json:"job,omitempty"`
	// Down is what still has to be taken away after a change of the way.
	Down []server `json:"down,omitempty"`
	// Cleaned are the servers whose VPS was seen to, whichever way it went. The
	// rest of a removal may have to run again.
	Cleaned []uint `json:"cleaned,omitempty"`
	Left    []left `json:"left,omitempty"`
	// Made are the people added here. The others were made under Subscriptions.
	Made     []uint `json:"made,omitempty"`
	NewCodes []uint `json:"new_codes,omitempty"`
}

// server is one VPN server with everything that belongs to it.
type server struct {
	Way    domain.Way `json:"way"`
	Off    bool       `json:"off,omitempty"`
	Domain string     `json:"domain,omitempty"`
	Home   string     `json:"home,omitempty"` // this router's public address
	Port   int        `json:"port,omitempty"`
	Site   *site      `json:"site,omitempty"`

	NodeID     uint   `json:"node_id,omitempty"` // who runs the connection
	Tag        string `json:"tag,omitempty"`     // written down before the connection is made
	InboundID  uint   `json:"inbound_id,omitempty"`
	TargetPort int    `json:"target_port,omitempty"`

	Modem   *modem                `json:"modem,omitempty"`
	Changed *domain.AddressChange `json:"changed,omitempty"`

	VPS       *vps   `json:"vps,omitempty"`
	TunnelID  uint   `json:"tunnel_id,omitempty"`
	PortalTag string `json:"portal_tag,omitempty"`
	BridgeTag string `json:"bridge_tag,omitempty"`
}

type site struct {
	Name    string             `json:"name"`
	Dest    string             `json:"dest"`
	FoundIn domain.SiteFoundIn `json:"found_in"`
	Silent  bool               `json:"silent,omitempty"`
}

type modem struct {
	OpenedBy  domain.OpenedBy `json:"opened_by"`
	Name      string          `json:"name,omitempty"`
	Outside   domain.Outside  `json:"outside"`
	CheckedAt *time.Time      `json:"checked_at,omitempty"`
}

type vps struct {
	domain.VPSInstalled
	// Ready is false until our part is on it.
	Ready bool `json:"ready,omitempty"`
	// Begun is an install that may have left something there.
	Begun bool `json:"begun,omitempty"`
	// Tried is the newer builds it didn't take.
	Tried map[domain.VPSPart]tried `json:"tried,omitempty"`
}

// left is a VPS nobody uses any more that was silent when it should have been
// cleaned. It stays until it is clean or somebody says so.
type left struct {
	domain.VPSInstalled
	At time.Time `json:"at"`
	// GaveUp is an agent that answered, but not to this panel any more.
	GaveUp bool `json:"gave_up,omitempty"`
}

// held waits for the home network to be confirmed.
type held struct {
	ID      string         `json:"id"`
	RunID   string         `json:"run_id"`
	Request domain.Request `json:"request"`
	By      by             `json:"by"`
	// HostKey is the VPS's fingerprint that was seen in the check.
	HostKey string `json:"host_key,omitempty"`
}

type job struct {
	ID       string           `json:"id"`
	SetupRun string           `json:"setup_run,omitempty"`
	Request  domain.Request   `json:"request"`
	Phase    domain.Phase     `json:"phase"`
	Attempt  int              `json:"attempt"`
	Steps    []domain.Step    `json:"steps"`
	Error    *domain.RunError `json:"error,omitempty"`
	// Broke is a failure that is still being undone.
	Broke *domain.RunError `json:"broke,omitempty"`
	// Again changes the server that is there instead of building another one.
	Again bool `json:"again,omitempty"`
	// New is what it has built so far.
	New   server `json:"new"`
	Moved bool   `json:"moved,omitempty"` // people already are on the new one
	// OldCodesEnd is a change after which codes handed out don't work any more.
	OldCodesEnd bool       `json:"old_codes_end,omitempty"`
	Person      *newPerson `json:"person,omitempty"`
}

// newPerson is written down before the person is there: a power cut must not
// leave one that nobody knows, or make a second one.
type newPerson struct {
	Name  string `json:"name"`
	After uint   `json:"after,omitempty"` // newer than everybody before
	ID    uint   `json:"id,omitempty"`
	Mine  bool   `json:"mine,omitempty"` // made by this job
}

// by is who asked.
type by struct {
	Name      string `json:"name,omitempty"`
	IP        string `json:"ip,omitempty"`
	RequestID string `json:"request_id,omitempty"`
}

func whoAsks(ctx context.Context) by {
	a := auditDomain.ActorFrom(ctx)
	return by{Name: a.Name, IP: a.IP, RequestID: a.RequestID}
}

func (v saved) working() bool { return v.Job != nil && v.Job.Phase == domain.PhaseWorking }

// host is what the links carry.
func (v server) host() string {
	switch {
	case v.Domain != "":
		return v.Domain
	case v.VPS != nil:
		return v.VPS.Address.String()
	}
	return v.Home
}

// there says if any part of it may exist.
func (v server) there() bool { return v.Tag != "" || (v.VPS != nil && v.NodeID != 0) }

// sameWayIn is whether a code for v leads to other too. An own name does as
// long as it points here.
func (v server) sameWayIn(other server) bool {
	return v.Port == other.Port && (v.Domain != "" || v.VPS != nil || v.Home == other.Home)
}

// same is whether both are the same one, at different moments.
func (v server) same(other server) bool { return v.Tag == other.Tag && v.NodeID == other.NodeID }

// all is every server in the row, to change it there.
func (v *saved) all() []*server {
	var out []*server
	for i := range v.Down {
		out = append(out, &v.Down[i])
	}
	if v.Server != nil {
		out = append(out, v.Server)
	}
	if v.Job != nil {
		out = append(out, &v.Job.New)
	}
	return out
}

func (v server) installed() bool { return v.VPS != nil && v.VPS.Ready }

// onVPS says if this server is, or will be, on the VPS at address.
func (v *server) onVPS(address string) bool {
	return v != nil && v.VPS != nil && v.VPS.Address.String() == address
}

func (s *Service) read(ctx context.Context) (saved, error) {
	var v saved
	row, err := s.d.Rows.GetByKey(ctx, settingDomain.HomeVPNStateKey)
	if errors.Is(err, gorm.ErrRecordNotFound) || (err == nil && row.Value == "") {
		return v, nil
	}
	if err != nil {
		return v, err
	}
	if err := json.Unmarshal([]byte(row.Value), &v); err != nil {
		// Holding on to it would block every later set-up.
		logger.GetLogger().WithError(err).Error("[HomeVPN] The row of the VPN server can't be read; starting a new one")
		return saved{}, nil
	}
	return v, nil
}

// known makes sure that the row was read. A change made without it would write
// over a VPN server that is there.
func (s *Service) known(ctx context.Context) error {
	s.books.Lock()
	defer s.books.Unlock()
	return s.readOnce(ctx)
}

func (s *Service) readOnce(ctx context.Context) error {
	s.mu.Lock()
	unread := s.unread
	s.mu.Unlock()
	if !unread {
		return nil
	}
	row, err := s.read(ctx)
	if err != nil {
		return fmt.Errorf("read how the VPN server is set up: %w", err)
	}
	s.mu.Lock()
	s.row, s.unread = row, false
	s.mu.Unlock()
	return nil
}

// now is a copy that nobody else changes.
func (s *Service) now() saved {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.row.copy()
}

func (v saved) copy() saved {
	b, err := json.Marshal(v)
	if err != nil {
		panic(fmt.Sprintf("copy the VPN server's row: %v", err)) // plain fields only
	}
	var c saved
	if err := json.Unmarshal(b, &c); err != nil {
		panic(fmt.Sprintf("copy the VPN server's row: %v", err))
	}
	return c
}

// save writes a change down before anybody sees it. It isn't cut short by a
// panel that stops: what is written is where the next start goes on.
func (s *Service) save(ctx context.Context, change func(*saved)) error {
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), saveLimit)
	defer cancel()
	s.books.Lock()
	defer s.books.Unlock()
	if err := s.readOnce(ctx); err != nil {
		return err
	}
	next := s.now()
	change(&next)
	b, err := json.Marshal(next)
	if err != nil {
		return err
	}
	row := settingDomain.SetupSetting(settingDomain.HomeVPNStateKey, string(b))
	if err := s.d.Rows.UpdateMany(settingDomain.AllowProtectedWrite(ctx), []*settingDomain.Setting{row}); err != nil {
		return fmt.Errorf("save the VPN server: %w", err)
	}
	s.mu.Lock()
	s.row = next.copy()
	s.mu.Unlock()
	return nil
}

// saveJob is save for the job under way.
func (s *Service) saveJob(ctx context.Context, change func(*job)) error {
	return s.save(ctx, func(v *saved) {
		if v.Job != nil {
			change(v.Job)
		}
	})
}

// saveServer is save for the server that is there.
func (s *Service) saveServer(ctx context.Context, change func(*server)) error {
	return s.save(ctx, func(v *saved) {
		if v.Server != nil {
			change(v.Server)
		}
	})
}

func with(ids []uint, more ...uint) []uint {
	for _, id := range more {
		if !slices.Contains(ids, id) {
			ids = append(ids, id)
		}
	}
	return ids
}

func without(ids []uint, id uint) []uint {
	return slices.DeleteFunc(ids, func(x uint) bool { return x == id })
}
