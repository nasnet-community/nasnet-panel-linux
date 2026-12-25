package linux

import (
	"bytes"
	"context"
	"crypto/sha256"
	"crypto/tls"
	"encoding/hex"
	"errors"
	"io"
	"net"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"time"
)

const (
	linkTimeout  = 3 * time.Second // for one try
	linksTimeout = 8 * time.Second // for all of them
	linkTries    = 3               // on the first link: the panel may be just starting
)

var linkPause = 700 * time.Millisecond

var (
	errOtherCert = errors.New("something else answers there, with another certificate")
	errNoAnswer  = errors.New("no answer in time")
)

// panelLink picks the link that opens from this computer. The script only knows the
// machine's own addresses, and behind NAT or a port forward those lead nowhere from here.
func (r *run) panelLink(found, fingerprint string) (link string, unreachable bool) {
	links := r.o.panelLinks(found)
	if len(links) == 0 {
		return found, false
	}
	r.log("checking that this computer can open the panel")
	ctx, cancel := context.WithTimeout(r.ctx, linksTimeout)
	defer cancel()
	tries := linkTries
	for _, link := range links {
		err := tryLink(ctx, link, fingerprint, tries)
		if err == nil {
			r.log("the panel answers at %s", link)
			return link, false
		}
		r.log("can't open %s: %v", link, err)
		tries = 1
	}
	return links[0], true
}

// panelLinks puts the typed host first, because SSH got through there.
func (o Options) panelLinks(found string) []string {
	u, err := url.Parse(found)
	if err != nil || u.Hostname() == "" {
		return nil
	}
	addr, err := o.addr()
	if err != nil || net.ParseIP(u.Hostname()) == nil {
		return []string{found} // a domain stays, its certificate is for that name
	}
	host, _, err := net.SplitHostPort(addr)
	if err != nil || strings.Contains(host, "%") {
		return []string{found} // browsers don't open fe80::1%en0
	}
	typed := *u
	typed.Host = strings.TrimSuffix(net.JoinHostPort(host, u.Port()), ":")
	return slices.Compact([]string{typed.String(), found})
}

func tryLink(ctx context.Context, link, fingerprint string, tries int) error {
	for {
		err := openLink(ctx, link, fingerprint)
		tries--
		if err == nil || tries <= 0 || errors.Is(err, errOtherCert) || errors.Is(err, errNoAnswer) {
			return err
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(linkPause):
		}
	}
}

// openLink knows the panel by its certificate or, without a fingerprint, by its page.
func openLink(ctx context.Context, link, fingerprint string) error {
	ctx, cancel := context.WithTimeout(ctx, linkTimeout)
	defer cancel()
	cfg := &tls.Config{InsecureSkipVerify: true} //nolint:gosec // the panel made its own certificate
	client := &http.Client{Transport: &http.Transport{TLSClientConfig: cfg, DisableKeepAlives: true}}
	if fingerprint != "" {
		want := strings.ToLower(strings.ReplaceAll(fingerprint, ":", ""))
		// checked in the handshake, so the panel's secret path never goes to a stranger
		cfg.VerifyConnection = func(s tls.ConnectionState) error {
			if sum := sha256.Sum256(s.PeerCertificates[0].Raw); hex.EncodeToString(sum[:]) != want {
				return errOtherCert
			}
			return nil
		}
		client.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, link, http.NoBody)
	if err != nil {
		return err
	}
	resp, err := client.Do(req)
	if err != nil {
		var wrapped *url.Error
		switch {
		case errors.Is(ctx.Err(), context.DeadlineExceeded):
			return errNoAnswer
		case errors.As(err, &wrapped):
			return wrapped.Err // the log names the link already
		}
		return err
	}
	defer func() { _ = resp.Body.Close() }()
	if fingerprint != "" {
		if resp.TLS == nil {
			return errors.New("it answers without HTTPS")
		}
		return nil
	}
	page, err := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if err != nil {
		return err
	}
	// what nasnet-tool.sh looks for in the page too
	if resp.StatusCode != http.StatusOK || !bytes.Contains(page, []byte("window.__CONFIG__")) || !bytes.Contains(page, []byte("NasNet Panel")) {
		return errors.New("the page there isn't the panel")
	}
	return nil
}
