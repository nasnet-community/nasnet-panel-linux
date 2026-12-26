package domain

import (
	"context"
	"errors"
	"fmt"
	"time"

	homevpn "github.com/nasnet-community/nasnet-panel-linux/internal/homevpn/domain"
)

// SetupKind is which internet lines this home has.
type SetupKind string

const (
	SetupNone         SetupKind = ""
	SetupTwoLines     SetupKind = "two_lines"
	SetupStarlinkOnly SetupKind = "starlink_only"
	SetupDomesticOnly SetupKind = "domestic_only"
)

func (k SetupKind) Valid() bool {
	switch k {
	case SetupTwoLines, SetupStarlinkOnly, SetupDomesticOnly:
		return true
	}
	return false
}

// SetupKindOf reads the kind from the roles. An unplugged line still counts, or
// the VPN would move to the domestic line for a loose cable.
func SetupKindOf(rows []NetworkInterface) SetupKind {
	var domestic, starlink bool
	for i := range rows {
		if rows[i].Role != RoleWAN {
			continue
		}
		domestic = domestic || rows[i].Slot.IsDomestic()
		starlink = starlink || rows[i].Slot.IsSecondary()
	}
	switch {
	case domestic && starlink:
		return SetupTwoLines
	case starlink:
		return SetupStarlinkOnly
	case domestic:
		return SetupDomesticOnly
	}
	return SetupNone
}

// Why a one-time token wasn't taken, and why a setup can't start now.
var (
	ErrNothingWaiting = errors.New("no change is waiting to be kept")
	ErrWrongToken     = errors.New("this link is not for the change that is waiting")
	// Not before the work is done: a yes says nothing about the new network yet.
	ErrStillApplying = fmt.Errorf("%w yet: the router is still working on it", ErrNothingWaiting)
	ErrSetupRunning  = errors.New("a setup is already running")
	ErrChangeWaiting = errors.New("another change is still waiting to be kept")
)

// StateMarker remembers that this router is set up.
type StateMarker interface {
	MarkApplied(ctx context.Context, kind string) error
}

// VPNServerRequest is what the setup asks of the VPN server for people away from home.
type VPNServerRequest = homevpn.Request

// HomeVPNHook is told how a setup goes. The VPN server has a job of its own
// after it, so nothing here waits for that.
type HomeVPNHook interface {
	Hold(ctx context.Context, runID string, req *VPNServerRequest) error // apply was accepted
	Begin(ctx context.Context, runID string) error                       // the home network was confirmed
	Drop(runID string)                                                   // it went back
}

// HomeVPNState is what a plan has to know about the VPN server that is there.
type HomeVPNState interface {
	// Answers is what is set up, in the wizard's own words. Nil when nothing is.
	Answers(ctx context.Context) (*VPNServerRequest, error)
	// NeedsLogin is false for a VPS that is set up already, or whose login the
	// panel still holds.
	NeedsLogin(vps homevpn.VPSRequest) bool
	// Settled is false while its own job works, and when the last one failed.
	Settled() bool
}

// HomeVPNVerdicts is what the checks of the VPN server found, as this setup's own.
func HomeVPNVerdicts(found []homevpn.Finding) []Verdict {
	out := make([]Verdict, 0, len(found))
	for _, f := range found {
		out = append(out, Verdict{Rule: homevpn.Rule, Level: Level(f.Level), Field: f.Field, Message: f.Message})
	}
	return out
}

// SetupRequest is a whole router setup in one piece. An empty psk or VPN text
// keeps what is stored.
type SetupRequest struct {
	RequestID string     `json:"request_id"`
	Setup     SetupKind  `json:"setup"`
	Domestic  *SetupLine `json:"domestic"`
	Starlink  *SetupLine `json:"starlink"`
	Home      SetupHome  `json:"home"`
	Wifi      *SetupWifi `json:"wifi"`
	VPN       SetupVPN   `json:"vpn"`
	Confirmed bool       `json:"confirmed"`
	// VPNServer is nil to leave the VPN server as it is.
	VPNServer *VPNServerRequest `json:"vpn_server"`

	// Caller is where the request came from, never read from the body.
	Caller Caller `json:"-"`
}

type SetupLine struct {
	InterfaceID uint       `json:"interface_id"`
	Label       string     `json:"label"`
	WAN         *WANConfig `json:"wan,omitempty"`
	// Join is the Wi-Fi this line comes in over. Nil for a cable.
	Join *SetupJoin `json:"join,omitempty"`
}

type SetupJoin struct {
	SSID string `json:"ssid"`
	PSK  string `json:"psk"`
}

type SetupHome struct {
	InterfaceIDs []uint `json:"interface_ids"`
	CIDR         string `json:"cidr"`
	DHCPLow      string `json:"dhcp_low,omitempty"`
	DHCPHigh     string `json:"dhcp_high,omitempty"`
}

type SetupWifi struct {
	InterfaceID uint   `json:"interface_id"`
	SSID        string `json:"ssid"`
	PSK         string `json:"psk"`
	BothBands   bool   `json:"both_bands"`
	// SSID5G is the name on 5 GHz when each band has its own.
	SSID5G string `json:"ssid_5g,omitempty"`
}

type SetupVPN struct {
	Source string `json:"source"` // VPNSourceNasNet or VPNSourceOwn
	Text   string `json:"text,omitempty"`
	Name   string `json:"name,omitempty"`
}

// WithoutSecrets is the only form that is stored or sent back.
func (r SetupRequest) WithoutSecrets() SetupRequest {
	line := func(l *SetupLine) *SetupLine {
		if l == nil {
			return nil
		}
		c := *l
		if l.Join != nil {
			c.Join = &SetupJoin{SSID: l.Join.SSID}
		}
		return &c
	}
	r.Domestic, r.Starlink = line(r.Domestic), line(r.Starlink)
	if r.Wifi != nil {
		w := *r.Wifi
		w.PSK = ""
		r.Wifi = &w
	}
	r.VPN.Text = ""
	r.VPNServer = r.VPNServer.WithoutSecrets()
	r.Home.InterfaceIDs = append([]uint{}, r.Home.InterfaceIDs...)
	return r
}

type SetupPhase string

const (
	SetupIdle       SetupPhase = "idle"
	SetupApplying   SetupPhase = "applying"
	SetupWaiting    SetupPhase = "waiting"
	SetupKept       SetupPhase = "kept"
	SetupRolledBack SetupPhase = "rolled_back"
	SetupFailed     SetupPhase = "failed"
)

type SetupStepID string

const (
	StepDomestic SetupStepID = "domestic"
	StepStarlink SetupStepID = "starlink"
	StepVPN      SetupStepID = "vpn"
	StepHome     SetupStepID = "home"
	StepWifi     SetupStepID = "wifi"
	StepPage     SetupStepID = "page"
)

type SetupStepState string

const (
	StepNext    SetupStepState = "next"
	StepWorking SetupStepState = "working"
	StepWaiting SetupStepState = "waiting"
	StepOK      SetupStepState = "ok"
	StepFailed  SetupStepState = "failed"
)

type SetupStep struct {
	ID        SetupStepID    `json:"id"`
	State     SetupStepState `json:"state"`
	LatencyMs *int           `json:"latency_ms"`
	Detail    string         `json:"detail"`
}

// Why a setup was undone.
const (
	UndoNotOpened  = "not_opened"
	UndoStepFailed = "step_failed"
	UndoByHand     = "by_hand"
)

// How the setup's VPN is doing.
const (
	SetupVPNNone       = "none"
	SetupVPNGetting    = "getting"
	SetupVPNConnecting = "connecting"
	SetupVPNConnected  = "connected"
	SetupVPNFailed     = "failed"
)

type SetupVPNState struct {
	Source      string `json:"source"`
	State       string `json:"state"`
	NextTryUnix *int64 `json:"next_try_unix"`
	Error       string `json:"error"`
}

type SetupError struct {
	Step    SetupStepID `json:"step"`
	Message string      `json:"message"`
}

// SetupRun is one setup from its start until it is kept or undone.
type SetupRun struct {
	ID             string        `json:"id"`
	PlanID         uint          `json:"plan_id"`
	Phase          SetupPhase    `json:"phase"`
	Setup          SetupKind     `json:"setup"`
	StartedAt      *time.Time    `json:"started_at"`
	DeadlineUnix   *int64        `json:"deadline_unix"`
	SecondsLeft    *int64        `json:"seconds_left"`
	Steps          []SetupStep   `json:"steps"`
	AddressChanges bool          `json:"address_changes"`
	PanelURLs      []string      `json:"panel_urls"`
	ConfirmToken   string        `json:"confirm_token"`
	VPN            SetupVPNState `json:"vpn"`
	VPNServer      homevpn.Hold  `json:"vpn_server"`
	UndoReason     string        `json:"undo_reason"`
	Error          *SetupError   `json:"error"`
	Request        *SetupRequest `json:"request"`
}
