package domain

import (
	"errors"
	"time"
)

// Address is what this server looks like from outside.
type Address struct {
	IP        string `json:"ip"`
	Source    string `json:"source"` // "interface", "lookup" or "setting"
	IPv6      string `json:"ipv6"`
	Saved     string `json:"saved"`
	SavedKind string `json:"saved_kind"` // "ip", "domain" or ""
}

const (
	SourceInterface = "interface"
	SourceLookup    = "lookup"
	SourceSetting   = "setting"

	KindIP     = "ip"
	KindDomain = "domain"
)

type DomainState string

const (
	DomainHere      DomainState = "here"
	DomainElsewhere DomainState = "elsewhere"
	DomainNotFound  DomainState = "not_found"
	DomainInvalid   DomainState = "invalid"
	DomainProxied   DomainState = "proxied"
)

// DNSRecord is the one record to create or change.
type DNSRecord struct {
	Type  string `json:"type"`
	Name  string `json:"name"`
	Value string `json:"value"`
}

type DomainCheck struct {
	Domain    string      `json:"domain"`
	State     DomainState `json:"state"`
	Addresses []string    `json:"addresses"`
	Record    DNSRecord   `json:"record"`
}

type ConnectionType string

const (
	TypeVLESSReality ConnectionType = "vless_reality"
	TypeWireGuard    ConnectionType = "wireguard"
	TypeShadowsocks  ConnectionType = "shadowsocks"
	TypeHysteria2    ConnectionType = "hysteria2"
)

type AddressChoice struct {
	Kind  string `json:"kind"`
	Value string `json:"value"`
}

type Person struct {
	Name           string `json:"name"`
	DataLimitBytes int64  `json:"data_limit_bytes"`
	Days           int    `json:"days"`
}

type ConnectionChoice struct {
	Type ConnectionType `json:"type"`
	Port int            `json:"port"` // 0 picks one
}

// ServerSetupRequest is the wizard's answers on a VPN server.
type ServerSetupRequest struct {
	Address    AddressChoice    `json:"address"`
	Person     Person           `json:"person"`
	Connection ConnectionChoice `json:"connection"`
}

type PlannedConnection struct {
	Type   ConnectionType `json:"type"`
	Port   int            `json:"port"`
	Target string         `json:"target"`
	Chosen bool           `json:"chosen"` // the port was picked for them
}

type PlannedFirewall struct {
	Tool  string   `json:"tool"`
	Opens []string `json:"opens"`
}

// Verdict has the network page's levels: "reject", "confirm" and "warn".
type Verdict struct {
	Rule    string `json:"rule"`
	Level   string `json:"level"`
	Message string `json:"message"`
	Field   string `json:"field"`
}

const (
	LevelReject = "reject"
	LevelWarn   = "warn"
)

type ServerPlan struct {
	Address     AddressChoice     `json:"address"`
	Person      Person            `json:"person"`
	Connection  PlannedConnection `json:"connection"`
	Certificate bool              `json:"certificate"`
	Firewall    PlannedFirewall   `json:"firewall"`
	Verdicts    []Verdict         `json:"verdicts"`
}

// Rejected reports whether the plan can't be applied.
func (p *ServerPlan) Rejected() bool {
	for _, v := range p.Verdicts {
		if v.Level == LevelReject {
			return true
		}
	}
	return false
}

type Phase string

const (
	PhaseIdle     Phase = "idle"
	PhaseApplying Phase = "applying"
	PhaseDone     Phase = "done"
	PhaseFailed   Phase = "failed"
)

type StepState string

const (
	StepNext    StepState = "next"
	StepWorking StepState = "working"
	StepOK      StepState = "ok"
	StepFailed  StepState = "failed"
	StepUndone  StepState = "undone"
)

const (
	StepKeys        = "keys"
	StepPerson      = "person"
	StepCertificate = "certificate"
	StepPort        = "port"
	StepStart       = "start"
	StepAnswer      = "answer"
)

type RunStep struct {
	ID    string    `json:"id"`
	State StepState `json:"state"`
}

type RunError struct {
	Step     string `json:"step"`
	Message  string `json:"message"`
	Holder   string `json:"holder"`
	FreePort int    `json:"free_port"`
	// Key names the panel's own text for Message, and Params goes into it.
	Key    string         `json:"key,omitempty"`
	Params map[string]any `json:"params,omitempty"`
}

const (
	KeyPortDenied            = "portDenied"            // port
	KeyPortDeniedCertificate = "portDeniedCertificate" // port, domain
)

type RunResult struct {
	SubscriptionID uint           `json:"subscription_id"`
	UUID           string         `json:"uuid"`
	Name           string         `json:"name"`
	Link           string         `json:"link"`
	SubURL         string         `json:"sub_url"`
	Type           ConnectionType `json:"type"`
	Port           int            `json:"port"`
	// Warning is about what couldn't be tested. The setup itself is done.
	Warning string `json:"warning,omitempty"`
}

// ServerRun is one apply, running or finished.
type ServerRun struct {
	ID     string     `json:"id"`
	Phase  Phase      `json:"phase"`
	Steps  []RunStep  `json:"steps"`
	Error  *RunError  `json:"error"`
	Result *RunResult `json:"result"`
}

// FirstPhone is whether the first person got through.
type FirstPhone struct {
	Connected      bool    `json:"connected"`
	At             *string `json:"at"`
	Bytes          int64   `json:"bytes"`
	PortReached    bool    `json:"port_reached"`
	Packets        int64   `json:"packets"` // -1 when this server can't count
	SecondsWaiting int64   `json:"seconds_waiting"`
}

// OpenPortRequest names what people should be able to reach, one of the two.
type OpenPortRequest struct {
	InboundID uint `json:"inbound_id"`
	TunnelID  uint `json:"tunnel_id"`
}

type PortState string

const (
	PortOpened      PortState = "opened"
	PortAlreadyOpen PortState = "already_open"
	PortNoFirewall  PortState = "no_firewall"
	PortDenied      PortState = "denied" // by a rule of this server's owner
	PortFailed      PortState = "failed"
)

type OpenPortResult struct {
	State  PortState `json:"state"`
	Port   int       `json:"port"`
	Protos []string  `json:"protos"`
	Detail string    `json:"detail"`
}

// CertificateResult is a certificate the panel has, new or not.
type CertificateResult struct {
	ID        uint       `json:"certificate_id"`
	ExpiresAt *time.Time `json:"expires_at"` // nil for one from a file
}

var (
	ErrRunning      = errors.New("the setup is already being applied")
	ErrCertificate  = errors.New("a certificate is being made right now, try again in a moment")
	ErrRejected     = errors.New("some answers need to change first")
	ErrNoSuchPerson = errors.New("no such person")
	ErrNoSuchPort   = errors.New("no such connection")
	ErrOtherServer  = errors.New("this connection isn't on this server")
)
