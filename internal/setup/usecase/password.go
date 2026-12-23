package usecase

import (
	"context"
	"os"
	"strings"
	"sync"
	"time"

	"golang.org/x/crypto/bcrypt"
)

// CredentialsFile is where the installer leaves the password it made up. A
// typed or reset password removes it, so no file means the password isn't its own.
const CredentialsFile = "admin-credentials.env"

const maxCredentials = 4096

// InstallerPassword compares the installer's saved password with the live one.
type InstallerPassword struct {
	path string
	// hash is what login checks: the stored row, else the one from .env.
	hash func(context.Context) string

	mu      sync.Mutex
	forHash string
	forMod  time.Time
	known   bool
}

func NewInstallerPassword(path string, hash func(context.Context) string) *InstallerPassword {
	return &InstallerPassword{path: path, hash: hash}
}

// IsInstallers says false when it can't tell: no file, or one we can't read.
func (p *InstallerPassword) IsInstallers(ctx context.Context) bool {
	st, err := os.Stat(p.path)
	if err != nil || !st.Mode().IsRegular() || st.Size() > maxCredentials {
		return false
	}
	hash := p.hash(ctx)
	if hash == "" {
		return false
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	// bcrypt is slow on purpose; ask it once per password.
	if p.forHash == hash && p.forMod.Equal(st.ModTime()) {
		return p.known
	}
	data, err := os.ReadFile(p.path)
	if err != nil {
		return false
	}
	password := envValue(string(data), "ADMIN_PASSWORD")
	p.known = password != "" && bcrypt.CompareHashAndPassword([]byte(hash), []byte(password)) == nil
	p.forHash, p.forMod = hash, st.ModTime()
	return p.known
}

// envValue reads one KEY=value line, shell quoted the way the installer does.
func envValue(data, key string) string {
	for _, line := range strings.Split(data, "\n") {
		if v, ok := strings.CutPrefix(strings.TrimSpace(line), key+"="); ok {
			return unquote(v)
		}
	}
	return ""
}

// unquote undoes printf %q and plain quotes.
func unquote(v string) string {
	var b strings.Builder
	var quote byte
	for i := 0; i < len(v); i++ {
		c := v[i]
		switch {
		case quote == 0 && (c == '\'' || c == '"'):
			quote = c
		case quote != 0 && c == quote:
			quote = 0
		case c == '\\' && quote != '\'' && i+1 < len(v):
			i++
			b.WriteByte(v[i])
		default:
			b.WriteByte(c)
		}
	}
	return b.String()
}
