package metrics

import (
	"crypto/rand"
	"crypto/subtle"
	"encoding/hex"
	"errors"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strings"

	"github.com/gin-gonic/gin"
	"github.com/prometheus/client_golang/prometheus/promhttp"
)

// ScrapeUser is the name the bundled Prometheus logs in with.
const ScrapeUser = "prometheus"

// Access says who may read the metrics.
type Access struct {
	Username, Password string
	// ScrapePassword is shared with the bundled Prometheus through a file.
	ScrapePassword string
}

// Endpoint serves the metrics while they are switched on: with the password
// from anywhere, without one only to this machine.
func Endpoint(a Access) gin.HandlerFunc {
	serve := promhttp.HandlerFor(Registry, promhttp.HandlerOpts{})
	hasPassword := a.Username != "" && a.Password != ""
	return func(c *gin.Context) {
		if !Enabled.Load() {
			c.Status(http.StatusNotFound)
			return
		}
		user, pass, sent := c.Request.BasicAuth()
		switch {
		case hasPassword && sent && same(user, a.Username) && same(pass, a.Password),
			a.ScrapePassword != "" && sent && same(user, ScrapeUser) && same(pass, a.ScrapePassword),
			!hasPassword && fromThisMachine(c.Request):
			serve.ServeHTTP(c.Writer, c.Request)
		case hasPassword || a.ScrapePassword != "":
			c.Header("WWW-Authenticate", `Basic realm="metrics"`)
			c.Status(http.StatusUnauthorized)
		default:
			c.String(http.StatusForbidden, "Metrics are only for this machine until a metrics user and password are set.\n")
		}
	}
}

func same(a, b string) bool { return subtle.ConstantTimeCompare([]byte(a), []byte(b)) == 1 }

// fromThisMachine judges the connection, never what a header claims. A reverse
// proxy on this machine connects from loopback too: its headers, or a Host
// that isn't loopback, give it away.
func fromThisMachine(r *http.Request) bool {
	for _, h := range []string{"X-Forwarded-For", "X-Forwarded-Host", "X-Forwarded-Proto", "X-Real-Ip", "Forwarded", "Via"} {
		if r.Header.Get(h) != "" {
			return false
		}
	}
	return loopback(r.RemoteAddr) && loopback(r.Host)
}

func loopback(addr string) bool {
	host, _, err := net.SplitHostPort(addr)
	if err != nil {
		host = strings.Trim(addr, "[]")
	}
	ip := net.ParseIP(host)
	return strings.EqualFold(host, "localhost") || (ip != nil && ip.IsLoopback())
}

// SharedPassword reads the password in path, making it on the first start.
func SharedPassword(path string) (string, error) {
	b, err := os.ReadFile(path)
	if pass := strings.TrimSpace(string(b)); err == nil && pass != "" {
		return pass, nil
	}
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		return "", err
	}
	raw := make([]byte, 32)
	if _, err := rand.Read(raw); err != nil {
		return "", err
	}
	pass := hex.EncodeToString(raw)
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return "", err
	}
	// Prometheus runs as another user; only its container shares the volume
	if err := os.WriteFile(path, []byte(pass), 0o644); err != nil {
		return "", err
	}
	return pass, nil
}
