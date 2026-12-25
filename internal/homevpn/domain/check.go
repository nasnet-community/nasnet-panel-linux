package domain

import "time"

const (
	// PublicIPCheckLimit and VPSCheckLimit end a check that hangs.
	PublicIPCheckLimit = 30 * time.Second
	VPSCheckLimit      = 60 * time.Second
	// LoginKept is how long a login waits in memory for its job.
	LoginKept = 30 * time.Minute
)

// CheckRequest is the body of POST /home-vpn/check. Kind says which half counts.
type CheckRequest struct {
	Kind Way `json:"kind"`
	// InterfaceID is the port of the home internet line. 0 is the one that is set up.
	InterfaceID uint `json:"interface_id"`

	// Port is the one people should use, 0 for the usual one.
	Port int `json:"port"`

	OutsideInterfaceID uint `json:"outside_interface_id"` // the Starlink port
	Call               bool `json:"call"`                 // "Check again": call from outside too

	Address string `json:"address"`
	SSHPort int    `json:"ssh_port"`
	User    string `json:"user"`
	Login
	// LoginID is a login the panel still holds, to look again without typing it.
	LoginID string `json:"login_id"`
}

type CheckStarted struct {
	ID string `json:"id"`
}

// WorkState is how far a check or a search is.
type WorkState string

const (
	WorkIdle    WorkState = "idle"
	WorkRunning WorkState = "running"
	WorkDone    WorkState = "done"
)

// Check is the one check there is, running or finished.
type Check struct {
	ID          string         `json:"id"`
	Kind        Way            `json:"kind"`
	State       WorkState      `json:"state"`
	SecondsLeft int            `json:"seconds_left"`
	PublicIP    *PublicIPCheck `json:"public_ip"`
	VPS         *VPSCheck      `json:"vps"`
	Error       *RunError      `json:"error"` // the check itself broke, step is empty
}

type PublicIPResult string

const (
	PublicIPDirect        PublicIPResult = "direct"
	PublicIPModemOpens    PublicIPResult = "modem_opens"
	PublicIPForwardNeeded PublicIPResult = "forward_needed"
	PublicIPReached       PublicIPResult = "reached"
	PublicIPNotReached    PublicIPResult = "not_reached"
	// PublicIPNone only when the modem itself reports a private or shared address.
	PublicIPNone PublicIPResult = "no_public_ip"
)

// ForwardReason is why somebody has to add the port forward by hand.
type ForwardReason string

const (
	ForwardNoAnswer  ForwardReason = "no_answer"
	ForwardRefused   ForwardReason = "refused"
	ForwardPortTaken ForwardReason = "port_taken"
)

// AddressSource is who told the outside address.
type AddressSource string

const (
	FromLine   AddressSource = "line" // the router holds it itself
	FromModem  AddressSource = "modem"
	FromLookup AddressSource = "lookup"
)

// Shared says whether the provider gives this address to several customers.
type Shared string

const (
	SharedYes     Shared = "yes"
	SharedNo      Shared = "no"
	SharedLikely  Shared = "likely" // never enough to refuse
	SharedUnknown Shared = "unknown"
)

// CallResult is how a call from outside went, empty when nobody called.
type CallResult string

const (
	CallOK            CallResult = "ok"
	CallFailed        CallResult = "failed"
	CallNoOutsideLine CallResult = "no_outside_line"
	CallNoAddress     CallResult = "no_address"
)

type PortOnModem string

const (
	PortUnknown PortOnModem = "unknown"
	PortFree    PortOnModem = "free"
	PortOurs    PortOnModem = "ours"
	PortTaken   PortOnModem = "taken"
)

type PublicIPCheck struct {
	Result         PublicIPResult `json:"result"`
	Reason         ForwardReason  `json:"reason"` // only with forward_needed
	LineAddress    string         `json:"line_address"`
	Gateway        string         `json:"gateway"`
	OutsideAddress string         `json:"outside_address"`
	OutsideFrom    AddressSource  `json:"outside_from"`
	Shared         Shared         `json:"shared"`
	Modem          ModemCheck     `json:"modem"`
	Forward        Forward        `json:"forward"`
	Called         bool           `json:"called"`
	Call           CallResult     `json:"call"`
	// PortTakenBy is what has the port on this router. PortFree is another one.
	PortTakenBy string `json:"port_taken_by"`
	PortFree    int    `json:"port_free"`
}

type ModemCheck struct {
	Answered bool        `json:"answered"`
	Protocol string      `json:"protocol"` // "upnp", "natpmp", "pcp" or empty
	Name     string      `json:"name"`
	Port     PortOnModem `json:"port"`
	TakenBy  string      `json:"taken_by"`
}

// Forward is the one port forward to add on the modem by hand.
type Forward struct {
	Proto     string `json:"proto"`
	FromPort  int    `json:"from_port"`
	ToAddress string `json:"to_address"`
	ToPort    int    `json:"to_port"`
}

type VPSResult string

const (
	VPSReady          VPSResult = "ready"
	VPSForeign        VPSResult = "foreign" // refused before any connection
	VPSUnreachable    VPSResult = "unreachable"
	VPSLoginFailed    VPSResult = "login_failed"
	VPSNeedsRoot      VPSResult = "needs_root"
	VPSHostKeyChanged VPSResult = "host_key_changed"
	VPSUnsupported    VPSResult = "unsupported"
	VPSHasAgent       VPSResult = "has_agent"
	VPSHasXray        VPSResult = "has_xray"
	VPSNoSpace        VPSResult = "no_space"
	VPSMissingTool    VPSResult = "missing_tool"
)

type VPSCheck struct {
	Result   VPSResult `json:"result"`
	Address  string    `json:"address"`
	HostKey  string    `json:"host_key"`
	System   string    `json:"system"`
	Arch     string    `json:"arch"`
	Firewall string    `json:"firewall"` // "ufw", "firewalld", "nftables" or "none"
	Port     int       `json:"port"`     // the one people will use
	// PortTakenBy is what has the port that was asked for, when Port is another.
	PortTakenBy string `json:"port_taken_by"`
	// LoginID and LoginSeconds only with ready.
	LoginID      string `json:"login_id"`
	LoginSeconds int    `json:"login_seconds"`
}
