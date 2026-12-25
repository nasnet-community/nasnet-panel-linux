package domain

import (
	"errors"
	"fmt"
	"strings"
)

type Phase string

const (
	PhaseIdle       Phase = "idle"
	PhaseHeld       Phase = "held"
	PhaseWorking    Phase = "working"
	PhaseFailed     Phase = "failed"
	PhaseNeedsLogin Phase = "needs_login"
	PhaseDone       Phase = "done"
)

type StepID string

const (
	StepSignIn  StepID = "sign_in"
	StepInstall StepID = "install"
	StepModem   StepID = "modem"
	StepSite    StepID = "site"
	StepStart   StepID = "start"
	StepConnect StepID = "connect"
	StepPerson  StepID = "person" // no stage of its own on the page
	StepTest    StepID = "test"
)

// StepsOf is the order the job works in, and the page shows.
func StepsOf(w Way) []StepID {
	switch w {
	case WayPublicIP:
		return []StepID{StepModem, StepSite, StepStart, StepPerson, StepTest}
	case WayVPS:
		return []StepID{StepSignIn, StepInstall, StepSite, StepStart, StepConnect, StepPerson, StepTest}
	}
	return []StepID{}
}

type StepState string

const (
	StepNext    StepState = "next"
	StepWorking StepState = "working"
	StepOK      StepState = "ok"
	StepWarn    StepState = "warn"
	StepFailed  StepState = "failed"
)

type Step struct {
	ID     StepID    `json:"id"`
	State  StepState `json:"state"`
	Detail string    `json:"detail"`
	// Percent is for a step that can tell, such as the upload.
	Percent *int `json:"percent"`
}

// Run is the job that sets the VPN server up, running or finished.
type Run struct {
	ID      string     `json:"id"`
	Way     Way        `json:"way"`
	Phase   Phase      `json:"phase"`
	Port    int        `json:"port"` // the one it sets up, 0 while nobody knows
	Attempt int        `json:"attempt"`
	Steps   []Step     `json:"steps"`
	Error   *RunError  `json:"error"`
	Result  *RunResult `json:"result"`
}

// NewRun is a run before its first step.
func NewRun(id string, w Way, phase Phase) Run {
	r := Run{ID: id, Way: w, Phase: phase, Steps: []Step{}}
	for _, s := range StepsOf(w) {
		r.Steps = append(r.Steps, Step{ID: s, State: StepNext})
	}
	return r
}

type RunError struct {
	Step    StepID         `json:"step"`
	Code    Code           `json:"code"`
	Message string         `json:"message"` // English, for a page that doesn't know the code
	Params  map[string]any `json:"params"`
}

type RunResult struct {
	SubscriptionID uint   `json:"subscription_id"`
	Name           string `json:"name"`
	Link
}

// Code is what went wrong, for the page to say and to offer the way out.
type Code string

const (
	CodeNoSite         Code = "no_site"
	CodePortTaken      Code = "port_taken" // port, holder, free
	CodeStartFailed    Code = "start_failed"
	CodeModemRefused   Code = "modem_refused" // a warning, the job goes on
	CodeVPSUnreachable Code = "vps_unreachable"
	CodeVPSLogin       Code = "vps_login"
	CodeVPSLoginGone   Code = "vps_login_gone"
	CodeVPSHostKey     Code = "vps_host_key"
	CodeVPSUnfit       Code = "vps_unfit" // why
	CodeVPSInUse       Code = "vps_in_use"
	CodeInstallFailed  Code = "install_failed" // what
	CodeTunnelDown     Code = "tunnel_down"
	CodeNoDisk         Code = "no_disk"
	CodeInternal       Code = "internal"
)

// Messages has {{name}} where a param goes.
var Messages = map[Code]string{
	CodeNoSite:         "No site that fits was found.",
	CodePortTaken:      "Port {{port}} is used by {{holder}}.",
	CodeStartFailed:    "The VPN server didn't start.",
	CodeModemRefused:   "The modem didn't open the port.",
	CodeVPSUnreachable: "The VPS doesn't answer.",
	CodeVPSLogin:       "The VPS didn't accept the login.",
	CodeVPSLoginGone:   "The panel restarted. Sign in to the VPS again.",
	CodeVPSHostKey:     "This is not the same VPS as before.",
	CodeVPSUnfit:       "This VPS can't be used: {{why}}.",
	CodeVPSInUse:       "Another panel uses this VPS.",
	CodeInstallFailed:  "The install stopped at {{what}}. Nothing is left on the VPS.",
	CodeTunnelDown:     "The router can't connect to the VPN server on the VPS.",
	CodeNoDisk:         "The router has no room left.",
	CodeInternal:       "Something went wrong here.",
}

// Params goes into a code's sentence.
type Params map[string]any

// Problem is a failure a person can be told about.
type Problem struct {
	Code   Code
	Params Params
	// Cause is for the log. Error leaves it out: it may repeat what was typed.
	Cause error
}

// Fail makes a Problem. Params and cause may be nil.
func Fail(code Code, params Params, cause error) *Problem {
	return &Problem{Code: code, Params: params, Cause: cause}
}

func (p *Problem) Error() string {
	say, ok := Messages[p.Code]
	if !ok {
		say = Messages[CodeInternal]
	}
	for name, v := range p.Params {
		say = strings.ReplaceAll(say, "{{"+name+"}}", fmt.Sprint(v))
	}
	return say
}

func (p *Problem) Unwrap() error { return p.Cause }

// ProblemOf turns any failure into one that has a code.
func ProblemOf(err error) *Problem {
	var p *Problem
	switch {
	case err == nil:
		return nil
	case errors.As(err, &p):
		return p
	}
	return Fail(CodeInternal, nil, err)
}

// At is the problem as the run shows it.
func (p *Problem) At(step StepID) *RunError {
	return &RunError{Step: step, Code: p.Code, Message: p.Error(), Params: p.Params}
}

// What a call is refused with. The page shows the sentence as it is.
var (
	ErrNotReady     = errors.New("the VPN server can't be set up in this version yet")
	ErrBusy         = errors.New("the VPN server is being set up or updated right now, wait until that is done")
	ErrStopping     = errors.New("the panel is stopping, try again in a moment")
	ErrNetworkBusy  = errors.New("the network is being changed right now, try again when that is done")
	ErrNotSetUp     = errors.New("the VPN server is not set up")
	ErrNoSuchPerson = errors.New("no such person")
	ErrWentBack     = errors.New("the VPS in Iran went back to its old version: the connection didn't return with the new one")
)

// ErrUntouched comes along with a failed install that changed nothing on the VPS.
var ErrUntouched = errors.New("nothing was changed on the VPS")
