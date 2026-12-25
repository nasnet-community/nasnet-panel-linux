package domain

import "time"

type State string

const (
	NotSetUp    State = "not_set_up"
	SettingUp   State = "setting_up"
	Failed      State = "failed"
	NeedsLogin  State = "needs_login"
	On          State = "on"
	SwitchedOff State = "switched_off"
)

// Health is empty unless the VPN server is on.
type Health string

const (
	Working        Health = "working"
	VPNDown        Health = "vpn_down"
	LineDown       Health = "line_down"
	VPSDown        Health = "vps_down"
	PortClosed     Health = "port_closed"
	AddressChanged Health = "address_changed"
	Starting       Health = "starting"
)

// Healths is in the order they win: of two problems the page shows the earlier one.
var Healths = []Health{VPNDown, LineDown, VPSDown, PortClosed, AddressChanged, Starting, Working}

type WhyNot string

const (
	WhyNoDomesticLine WhyNot = "no_domestic_line"
	WhyNotRouterSetup WhyNot = "not_router_setup"
)

// View is the answer of GET /home-vpn: the tab, the dashboard and the settings.
type View struct {
	State          State          `json:"state"`
	Health         Health         `json:"health"`
	Way            Way            `json:"way"`
	Host           string         `json:"host"` // what the links carry
	OwnDomain      bool           `json:"own_domain"`
	Port           int            `json:"port"`
	Site           *SiteInUse     `json:"site"`
	Line           *LineInUse     `json:"line"`
	Modem          *ModemInUse    `json:"modem"` // nil for a VPS
	VPS            *VPSInUse      `json:"vps"`   // nil for a public IP
	AddressChanged *AddressChange `json:"address_changed"`
	LeftOnVPS      *LeftOnVPS     `json:"left_on_vps"` // in every state
	Stopped        *Stopped       `json:"stopped"`     // only beside a server that is there
	People         []Person       `json:"people"`
	Connected      int            `json:"connected"`
	CanSetUp       bool           `json:"can_set_up"`
	WhyNot         WhyNot         `json:"why_not"`
}

type SiteFoundIn string

const (
	FoundNearby  SiteFoundIn = "nearby"
	FoundHosting SiteFoundIn = "hosting"
	FoundKnown   SiteFoundIn = "known"
	FoundByHand  SiteFoundIn = "by_hand"
)

type SiteInUse struct {
	Name    string      `json:"name"`
	FoundIn SiteFoundIn `json:"found_in"`
	OK      bool        `json:"ok"`
}

type LineInUse struct {
	Label  string `json:"label"`
	IfName string `json:"if_name"`
}

// OpenedBy is who opened the port on the modem.
type OpenedBy string

const (
	OpenedByPanel OpenedBy = "panel"
	OpenedByHand  OpenedBy = "by_hand"
	NoModem       OpenedBy = "none"
)

// Outside is what a call from outside found.
type Outside string

const (
	OutsideReached    Outside = "reached"
	OutsideNotReached Outside = "not_reached"
	OutsideUnknown    Outside = "unknown"
)

type ModemInUse struct {
	OpenedBy  OpenedBy   `json:"opened_by"`
	Name      string     `json:"name"`
	Outside   Outside    `json:"outside"`
	CheckedAt *time.Time `json:"checked_at"`
}

// Tunnel is the router's own connection to the VPS.
type Tunnel string

const (
	TunnelConnected Tunnel = "connected"
	TunnelDown      Tunnel = "down"
)

type VPSInUse struct {
	Address string     `json:"address"`
	Port    int        `json:"port"` // the one people use, not SSH
	User    string     `json:"user"` // for signing in again
	HostKey string     `json:"host_key"`
	NodeID  uint       `json:"node_id"`
	Tunnel  Tunnel     `json:"tunnel"`
	Since   *time.Time `json:"since"`
}

type AddressChange struct {
	From string    `json:"from"`
	To   string    `json:"to"`
	At   time.Time `json:"at"`
}

// LeftOnVPS is a VPS that isn't used any more and was silent when our part
// should have gone from it. Command does it by hand, on the VPS.
type LeftOnVPS struct {
	Address string `json:"address"`
	Command string `json:"command"`
}

// Stopped is a later set-up that didn't get through. The server that is there
// goes on. GET /home-vpn/run says why.
type Stopped struct {
	Way   Way   `json:"way"`
	Needs Needs `json:"needs"`
	// OnVPS is a VPS that has our program only because of this set-up.
	OnVPS bool `json:"on_vps"`
}

// Needs is how a set-up that stopped can go on.
type Needs string

const (
	NeedsRetry      Needs = "retry"
	NeedsLoginAgain Needs = "login"
)

// StopReason is why somebody who is switched on still can't connect.
type StopReason string

const (
	StoppedByLimit StopReason = "limit"
	StoppedByEnd   StopReason = "ended"
)

type Person struct {
	SubscriptionID uint       `json:"subscription_id"`
	Name           string     `json:"name"`
	On             bool       `json:"on"` // the switch; Stopped can still keep them out
	Stopped        StopReason `json:"stopped"`
	Limit          int64      `json:"limit_bytes"` // both directions, 0 for none
	Used           int64      `json:"used_bytes"`  // since it was last reset
	EndsAt         *time.Time `json:"ends_at"`
	Shared         bool       `json:"shared"` // made under Subscriptions, and may be used elsewhere
	Online         bool       `json:"online"`
	LastSeen       *time.Time `json:"last_seen"`
	NeedsNewCode   bool       `json:"needs_new_code"`
	UsedToday      int64      `json:"used_today_bytes"`
	BitsPerSecond  int64      `json:"bits_per_second"` // right now, both directions
}

// Link is the plain vless:// link: a subscription page closes with the panel.
type Link struct {
	Link string `json:"link"`
	Host string `json:"host"`
	Port int    `json:"port"`
}

// NewPerson is the answer to adding one.
type NewPerson struct {
	Person
	Link
}

// SiteSearch is the answer of GET /home-vpn/sites. Found grows while it runs.
type SiteSearch struct {
	State WorkState   `json:"state"`
	Stage SiteFoundIn `json:"stage"`
	Found []FoundSite `json:"found"`
}

type FoundSite struct {
	Name    string      `json:"name"`
	FoundIn SiteFoundIn `json:"found_in"`
	Ms      int         `json:"ms"`
	Keeps   bool        `json:"keeps"` // codes handed out go on working with it
}

// OnVPS is what "Remove" does with the VPS.
type OnVPS string

const (
	VPSClean OnVPS = "clean"
	VPSKeep  OnVPS = "keep"
)

type RemoveRequest struct {
	VPS OnVPS `json:"vps"` // empty for a public IP
}

type VPSAfter string

const (
	VPSCleaned VPSAfter = "cleaned"
	VPSLeft    VPSAfter = "left"
	VPSSilent  VPSAfter = "unreachable"
)

type Removed struct {
	VPS VPSAfter `json:"vps"` // empty for a public IP
	// Command cleans the VPS later, for one that kept something.
	Command string `json:"command"`
}

type PanelAccess struct {
	HomeOnly bool `json:"home_only"`
}
