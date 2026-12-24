package usecase

import (
	"crypto/rand"
	"encoding/hex"
	"errors"
	"strings"
	"sync"
	"time"

	"github.com/nasnet-community/nasnet-panel-linux/internal/homevpn/domain"
)

// keyLine is how long a line of a key is at least when it says anything.
const keyLine = 16

// vault holds the one VPS login the panel knows right now. It is memory only
// and forgets it by itself.
type vault struct {
	keeps time.Duration

	mu    sync.Mutex
	id    string
	vps   domain.VPSAccess
	until time.Time
	timer *time.Timer
}

func newVault(keeps time.Duration) *vault { return &vault{keeps: keeps} }

func (v *vault) put(vps domain.VPSAccess) string {
	vps.Dial = nil // the line it was checked over is closed by now
	id := newID()
	v.mu.Lock()
	defer v.mu.Unlock()
	v.id, v.vps = id, vps
	v.rest()
	return id
}

// rest is for whoever holds mu: from now on nobody uses the login.
func (v *vault) rest() {
	if v.timer != nil {
		v.timer.Stop()
	}
	id := v.id
	v.until = time.Now().Add(v.keeps)
	v.timer = time.AfterFunc(v.keeps, func() {
		v.mu.Lock()
		defer v.mu.Unlock()
		if v.id == id && !v.until.IsZero() && !time.Now().Before(v.until) {
			v.forget()
		}
	})
}

func (v *vault) forget() {
	if v.timer != nil {
		v.timer.Stop()
	}
	v.id, v.vps, v.until, v.timer = "", domain.VPSAccess{}, time.Time{}, nil
}

func (v *vault) wipe() {
	v.mu.Lock()
	defer v.mu.Unlock()
	v.forget()
}

// use stops the clock while a job works with the login.
func (v *vault) use() {
	v.mu.Lock()
	defer v.mu.Unlock()
	if v.timer != nil {
		v.timer.Stop()
		v.timer = nil
	}
	v.until = time.Time{}
}

func (v *vault) release() {
	v.mu.Lock()
	defer v.mu.Unlock()
	if v.id != "" {
		v.rest()
	}
}

// at is the login for the VPS at address.
func (v *vault) at(address string) (domain.VPSAccess, bool) {
	v.mu.Lock()
	defer v.mu.Unlock()
	return v.vps, v.id != "" && v.vps.Address.String() == address
}

func (v *vault) has(id, address string) bool {
	v.mu.Lock()
	defer v.mu.Unlock()
	return id != "" && v.id == id && v.vps.Address.String() == address
}

// secondsLeft is 0 for a login that is gone.
func (v *vault) secondsLeft(id string) int {
	v.mu.Lock()
	defer v.mu.Unlock()
	switch {
	case id == "" || v.id != id:
		return 0
	case v.until.IsZero():
		return int(v.keeps.Seconds())
	}
	return max(0, int(time.Until(v.until).Round(time.Second).Seconds()))
}

// hide keeps the login out of a text, whatever an SSH library put in it.
func (v *vault) hide(text string) string {
	v.mu.Lock()
	login := v.vps.Login
	v.mu.Unlock()
	return hideLogin(text, login)
}

func hideLogin(text string, login domain.Login) string {
	secrets := []string{login.Password.Reveal(), login.Key.Reveal(), login.KeyPassphrase.Reveal()}
	for line := range strings.Lines(login.Key.Reveal()) {
		// A parser may repeat a single line of the key.
		if line = strings.TrimSpace(line); len(line) >= keyLine && !strings.HasPrefix(line, "-----") {
			secrets = append(secrets, line)
		}
	}
	for _, secret := range secrets {
		if secret != "" {
			text = strings.ReplaceAll(text, secret, "[hidden]")
		}
	}
	return text
}

// clean is a failure that may be written down and shown.
func (v *vault) clean(err error) *domain.Problem { return cleaned(err, v.hide) }

func cleaned(err error, hide func(string) string) *domain.Problem {
	p := *domain.ProblemOf(err)
	if p.Cause != nil {
		p.Cause = errors.New(hide(p.Cause.Error()))
	}
	params := domain.Params{}
	for name, value := range p.Params {
		if text, ok := value.(string); ok {
			value = hide(text)
		}
		params[name] = value
	}
	if p.Params = nil; len(params) > 0 {
		p.Params = params
	}
	return &p
}

func newID() string {
	b := make([]byte, 16)
	if _, err := rand.Read(b); err != nil {
		panic(err) // the system has no randomness left: nothing here is safe then
	}
	return hex.EncodeToString(b)
}
