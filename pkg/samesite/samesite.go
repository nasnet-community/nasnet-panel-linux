// Package samesite tells requests made by the panel's own pages from those
// another website made a visitor's browser send.
package samesite

import (
	"net"
	"net/http"
	"net/url"
	"strings"
)

// FromHere is false when a browser says r came from another site. Without
// Sec-Fetch-Site (plain HTTP, some WebSockets) Origin is compared with the
// address asked for, then with the panel's own addresses, which a proxy that
// rewrites Host needs. No Origin means no web page is behind it: an API client.
func FromHere(r *http.Request, own ...string) bool {
	switch r.Header.Get("Sec-Fetch-Site") {
	case "same-origin", "none":
		return true
	case "":
	default:
		return false
	}
	origin := r.Header.Get("Origin")
	if origin == "" {
		return true
	}
	from, err := url.Parse(origin)
	if err != nil || from.Host == "" {
		return false // "null" and the like
	}
	hosts := []string{r.Host}
	if fwd, _, _ := strings.Cut(r.Header.Get("X-Forwarded-Host"), ","); fwd != "" {
		hosts = append(hosts, strings.TrimSpace(fwd))
	}
	for _, h := range hosts {
		if sameHost(from, h, r.Header.Get("X-Forwarded-For") != "") {
			return true
		}
	}
	for _, o := range own {
		if u, err := url.Parse(strings.TrimSpace(o)); err == nil && u.Host != "" && sameHost(from, u.Host, false) {
			return true
		}
	}
	return false
}

// sameHost compares host and port. nginx's $host drops the port, so behind a
// proxy a host without one matches any.
func sameHost(from *url.URL, host string, proxied bool) bool {
	h, port, err := net.SplitHostPort(host)
	if err != nil {
		h, port = strings.Trim(host, "[]"), ""
	}
	if h == "" || !strings.EqualFold(from.Hostname(), h) {
		return false
	}
	fromPort := from.Port()
	if port == "" && proxied {
		return true
	}
	return orDefault(fromPort, from.Scheme) == orDefault(port, from.Scheme)
}

func orDefault(port, scheme string) string {
	if port != "" {
		return port
	}
	if scheme == "https" {
		return "443"
	}
	return "80"
}
