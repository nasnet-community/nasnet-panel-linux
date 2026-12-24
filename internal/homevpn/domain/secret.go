package domain

import (
	"fmt"
	"io"
	"log/slog"
)

// Secret is a piece of a login. It goes in with a request and never comes out:
// not in JSON, not in a log line, not in an error.
type Secret string

const hidden = "[hidden]"

// Reveal is for the one place that signs in.
func (s Secret) Reveal() string { return string(s) }

func (s Secret) MarshalText() ([]byte, error) { return nil, nil }

func (s *Secret) UnmarshalText(b []byte) error {
	*s = Secret(b)
	return nil
}

func (s Secret) LogValue() slog.Value { return slog.StringValue(hidden) }

// Format answers every verb, %#v too.
func (s Secret) Format(f fmt.State, _ rune) {
	if s != "" {
		_, _ = io.WriteString(f, hidden)
	}
}

// Login is what the VPS asks for. It lives in memory only.
type Login struct {
	Password      Secret `json:"password"`
	Key           Secret `json:"key"` // PEM, instead of a password
	KeyPassphrase Secret `json:"key_passphrase"`
}

func (l Login) Empty() bool { return l.Password == "" && l.Key == "" }
