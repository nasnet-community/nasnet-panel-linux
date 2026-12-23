// Package domain holds the panel's setup state and what a VPN server setup asks for.
package domain

import (
	"context"
	"errors"
)

type Role string

const (
	RoleRouter Role = "router"
	RoleServer Role = "server"
)

type Mode string

const (
	ModeEasy     Mode = "easy"
	ModeAdvanced Mode = "advanced"
)

func (m Mode) Valid() bool { return m == ModeEasy || m == ModeAdvanced }

type WizardState string

const (
	WizardNotStarted WizardState = "not_started"
	WizardInProgress WizardState = "in_progress"
	WizardSkipped    WizardState = "skipped"
	WizardDone       WizardState = "done"
)

func (w WizardState) Valid() bool {
	switch w {
	case WizardNotStarted, WizardInProgress, WizardSkipped, WizardDone:
		return true
	}
	return false
}

// Kinds of router setup. A VPN server has none.
const (
	KindTwoLines     = "two_lines"
	KindStarlinkOnly = "starlink_only"
	KindDomesticOnly = "domestic_only"
)

func ValidKind(k string) bool {
	return k == "" || k == KindTwoLines || k == KindStarlinkOnly || k == KindDomesticOnly
}

// View is what GET /setup answers.
type View struct {
	Role            Role        `json:"role"`
	Mode            Mode        `json:"mode"`
	Wizard          WizardState `json:"wizard"`
	Step            string      `json:"step"`
	Setup           string      `json:"setup"`
	NewInstall      bool        `json:"new_install"`
	FinishedAt      *string     `json:"finished_at"`
	DefaultPassword bool        `json:"default_password"`
}

// Actor is who changed something, for the audit log.
type Actor struct {
	Name      string
	IP        string
	RequestID string
}

// StateMarker is how an applied setup reports itself.
type StateMarker interface {
	MarkApplied(ctx context.Context, kind string) error
}

// Confirmer keeps an applied router setup from being undone.
type Confirmer interface {
	ConfirmByToken(ctx context.Context, token string) error
}

var (
	ErrBadMode    = errors.New("mode must be easy or advanced")
	ErrBadWizard  = errors.New("wizard must be not_started, in_progress or skipped")
	ErrBadStep    = errors.New("the step name is too long")
	ErrBadKind    = errors.New("unknown kind of setup")
	ErrOnlyByDone = errors.New("the setup is finished only by applying it")
)
