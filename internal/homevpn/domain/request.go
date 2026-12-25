// Package domain holds what the VPN server on a home router is made of: the
// requests, the answers and the codes the panel and its web page share.
package domain

import (
	"net/netip"
	"regexp"
	"strings"
)

// Way is how people away from home reach this router. One at a time.
type Way string

const (
	WayPublicIP Way = "public_ip"
	WayVPS      Way = "vps"
)

func (w Way) Valid() bool { return w == WayPublicIP || w == WayVPS }

// Request is what somebody wants the VPN server to be: "vpn_server" in the
// router's setup, and the body of a set-up from the settings.
type Request struct {
	On     bool        `json:"on"`
	Way    Way         `json:"way"`
	Person string      `json:"person"`
	Host   string      `json:"host"` // an own domain, empty for the address
	Port   int         `json:"port"` // 0 lets the panel choose
	Site   string      `json:"site"` // empty lets the search choose
	VPS    *VPSRequest `json:"vps"`
}

type VPSRequest struct {
	Address string `json:"address"`
	SSHPort int    `json:"ssh_port"`
	User    string `json:"user"`
	// LoginID names a login the panel holds in memory, never the login itself.
	LoginID string `json:"login_id"`
}

// WithoutSecrets is the only form that is stored or sent back.
func (r *Request) WithoutSecrets() *Request {
	if r == nil {
		return nil
	}
	c := *r
	if r.VPS != nil {
		v := *r.VPS
		v.LoginID = ""
		c.VPS = &v
	}
	return &c
}

// HoldState is what the router's setup did with the VPN server it was asked for.
type HoldState string

const (
	HoldNone    HoldState = "none"
	HoldHeld    HoldState = "held" // waits for the home network to be confirmed
	HoldStarted HoldState = "started"
	HoldDropped HoldState = "dropped" // the home network went back
)

// Hold is "vpn_server" in the setup run.
type Hold struct {
	Way   Way       `json:"way"`
	State HoldState `json:"state"`
}

type Level string

const (
	LevelReject  Level = "reject"
	LevelWarn    Level = "warn"
	LevelConfirm Level = "confirm"
)

// Rule is the rule name on every finding about the VPN server.
const Rule = "setup_vpn_server"

// Which answer a finding is about.
const (
	FieldServer     = "vpn_server"
	FieldWay        = "vpn_server.way"
	FieldPerson     = "vpn_server.person"
	FieldHost       = "vpn_server.host"
	FieldPort       = "vpn_server.port"
	FieldSite       = "vpn_server.site"
	FieldVPSAddress = "vpn_server.vps.address"
	FieldVPSLogin   = "vpn_server.vps.login_id"
	FieldHome       = "home"
	FieldLimit      = "limit_bytes"
	FieldEndsAt     = "ends_at"
)

// The web page translates these sentences, so they may not change here alone.
const (
	SayNoLine     = "A VPN server needs a home internet line."
	SayNoWay      = "Choose how people reach this router."
	SayNoPerson   = "Type a name for the first person."
	SayNotADomain = "This is not a domain name."
	SayBadPort    = "Choose a port from 1 to 65535."
	SayForeignVPS = "This address is not in Iran. The VPS needs an address there."
	SaySignIn     = "Sign in to the VPS again."
	SayTurnsOff   = "Without a home internet line the VPN server is turned off. People stay saved."
	SayNewCodes   = "Everyone needs a new QR code after this."
	SayHomeOnly   = "After this the panel opens only from home. Connect to the home network to go on."
	SayElsewhere  = "This name doesn't lead to this router yet."
	SayBadLimit   = "Type a number of gigabytes above zero, or leave it empty."
	SayDayPassed  = "Pick a day that has not passed yet."
	SayLimitFirst = "Raise the limit or reset the usage first."
	SayDayFirst   = "Pick a later end date first."
	SayTurnOn     = "Turn this person on first."
)

// Finding is one thing wrong with a request, or worth knowing before it.
type Finding struct {
	Level   Level
	Field   string
	Message string
}

// Facts is what the checks need to know about this router.
type Facts struct {
	HomeLine bool // it has a home internet line, or gets one with this setup
	InIran   func(netip.Addr) bool
	// NeedsLogin is false for a VPS that is set up already, or whose login the
	// panel still holds.
	NeedsLogin func(VPSRequest) bool
	// Now is what is set up, nil when nothing is.
	Now *Request
}

// Check looks a request over. Nil leaves the VPN server as it is.
func (r *Request) Check(f Facts) []Finding {
	if r == nil || !r.On {
		if f.Now != nil && f.Now.On && !f.HomeLine {
			return []Finding{{LevelWarn, FieldServer, SayTurnsOff}}
		}
		return nil
	}
	if !f.HomeLine {
		return []Finding{{LevelReject, FieldServer, SayNoLine}}
	}
	var out []Finding
	reject := func(field, say string) { out = append(out, Finding{LevelReject, field, say}) }
	if strings.TrimSpace(r.Person) == "" {
		reject(FieldPerson, SayNoPerson)
	}
	if r.Port < 0 || r.Port > 65535 {
		reject(FieldPort, SayBadPort)
	}
	if r.Site != "" && !IsDomain(r.Site) {
		reject(FieldSite, SayNotADomain)
	}
	switch r.Way {
	case WayPublicIP:
		if r.Host != "" && !IsDomain(r.Host) {
			reject(FieldHost, SayNotADomain)
		}
	case WayVPS:
		out = append(out, r.checkVPS(f)...)
	default:
		reject(FieldWay, SayNoWay)
	}
	if f.Now != nil && f.Now.Way.Valid() && r.Way.Valid() && f.Now.Way != r.Way {
		out = append(out, Finding{LevelWarn, FieldWay, SayNewCodes})
	}
	return out
}

func (r *Request) checkVPS(f Facts) []Finding {
	if r.VPS == nil {
		return []Finding{{LevelReject, FieldVPSAddress, SayForeignVPS}}
	}
	ip, err := netip.ParseAddr(r.VPS.Address)
	if err != nil || f.InIran == nil || !f.InIran(ip) {
		return []Finding{{LevelReject, FieldVPSAddress, SayForeignVPS}}
	}
	if f.NeedsLogin == nil || f.NeedsLogin(*r.VPS) {
		return []Finding{{LevelReject, FieldVPSLogin, SaySignIn}}
	}
	return nil
}

var domainLabel = regexp.MustCompile(`^[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$`)

// IsDomain is a full name such as vpn.example.org, never an address.
func IsDomain(name string) bool {
	labels := strings.Split(name, ".")
	last := labels[len(labels)-1]
	if len(name) > 253 || len(labels) < 2 || strings.Trim(last, "0123456789") == "" {
		return false
	}
	for _, l := range labels {
		if !domainLabel.MatchString(l) {
			return false
		}
	}
	return true
}
