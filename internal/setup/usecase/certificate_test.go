package usecase

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"reflect"
	"runtime"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/nasnet-community/nasnet-panel-linux/internal/setup/domain"
	sniDomain "github.com/nasnet-community/nasnet-panel-linux/internal/sni/domain"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/acme"
	letsencrypt "golang.org/x/crypto/acme"
)

const vpnDomain = "vpn.example.com"

// expired is a certificate that couldn't renew itself in time.
func expired(f *fakePanel) *sniDomain.SNI {
	c := &sniDomain.SNI{
		ID: 9, Domain: vpnDomain, ExpiresAt: testNow.Add(-time.Hour),
		IsAutoIssued: true, AutoRenew: true, ChallengeType: acme.ChallengeHTTP01,
	}
	f.certs[vpnDomain] = c
	return c
}

// The old certificate still wants to renew itself, but port 80 was closed before.
func TestAFailedRenewalClosesPort80Again(t *testing.T) {
	s, f, _ := newServer(t, domain.RoleServer)
	f.open, f.failCert = []string{"22/tcp"}, errors.New("no")
	expired(f)
	if r := apply(t, s, everything()); r.Phase != domain.PhaseFailed || r.Error.Step != "certificate" {
		t.Fatalf("%+v %+v", r, r.Error)
	}
	wantOpen(t, f, "after the failure")
	if got := ledgerPorts(t, s); got != nil {
		t.Errorf("on record: %v", got)
	}
	if f.certs[vpnDomain] == nil {
		t.Error("the old certificate is gone")
	}
}

func certified(t *testing.T, s *ServerSetup, name string) domain.CertificateResult {
	t.Helper()
	out, refused, err := s.Certificate(name)
	if err != nil || refused != nil {
		t.Fatalf("%+v, %v", refused, err)
	}
	return *out
}

func TestCertificate(t *testing.T) {
	later := testNow.Add(90 * 24 * time.Hour)
	s, f, log := newServer(t, domain.RoleServer)
	f.open = []string{"22/tcp"}
	want := domain.CertificateResult{ID: 5, ExpiresAt: &later}
	if got := certified(t, s, " VPN.example.com. "); !reflect.DeepEqual(got, want) {
		t.Fatalf("%+v, want %+v", got, want)
	}
	wantOpen(t, f, "made", "80/tcp")
	changed(t, s)
	wantOpen(t, f, "while it renews itself", "80/tcp")
	// Asked again, there is nothing to do.
	did := len(f.log)
	if got := certified(t, s, vpnDomain); !reflect.DeepEqual(got, want) || len(f.log) != did {
		t.Fatalf("%+v, did %v", got, f.log[did:])
	}
	// Nothing about the wizard changes.
	if v, _ := s.d.State.View(context.Background()); v.Wizard != domain.WizardNotStarted || s.Run().Phase != domain.PhaseIdle || len(log.entries) > 0 {
		t.Errorf("wizard %s, run %+v, activity log %v", v.Wizard, s.Run(), log.actions())
	}
	delete(f.certs, vpnDomain)
	changed(t, s)
	wantOpen(t, f, "deleted")

	s, f, _ = newServer(t, domain.RoleServer)
	f.open = []string{"22/tcp"}
	expired(f)
	want.ID = 9
	if got := certified(t, s, vpnDomain); !reflect.DeepEqual(got, want) || !slices.Contains(f.log, "renew") {
		t.Fatalf("expired: %+v, did %v", got, f.log)
	}
	wantOpen(t, f, "renewed", "80/tcp")

	// A certificate from a file has no date, and one that works needs no port.
	s, f, _ = newServer(t, domain.RoleServer)
	f.held["80/tcp"], f.denied = "nginx", []string{"80/tcp"}
	f.certs["old.example.com"] = &sniDomain.SNI{ID: 3, Domain: "old.example.com"}
	if got := certified(t, s, "old.example.com"); got.ID != 3 || got.ExpiresAt != nil || len(f.log) > 0 {
		t.Fatalf("%+v, did %v", got, f.log)
	}
}

func TestACertificateThatCantBeMade(t *testing.T) {
	no := &letsencrypt.AuthorizationError{Errors: []error{&letsencrypt.Error{ProblemType: "urn:ietf:params:acme:error:connection", Detail: "http://vpn.example.com/secret"}}}
	fail := func(f *fakePanel) { f.failCert = fmt.Errorf("authorization failed: %w", no) }
	cases := []struct {
		name, domain string
		change       func(*fakePanel)
		key, says    string
		asked        bool
	}{
		{"no domain", "", nil, "", "isn't a domain name", false},
		{"an address", "203.0.113.24", nil, "", "isn't a domain name", false},
		{"another server's", "old.example.com", nil, "", "points to 198.51.100.7, not to this server", false},
		{"behind a proxy", "cdn.example.com", nil, "", "goes through a proxy", false},
		{"not there yet", "new.example.com", nil, "", "doesn't lead anywhere yet", false},
		{"port 80 is used", vpnDomain, func(f *fakePanel) { f.held["80/tcp"] = "nginx" }, "", "nginx uses it", false},
		{"port 80 is refused", vpnDomain, func(f *fakePanel) { f.denied = []string{"80/tcp"} }, "portDeniedCertificate", "a rule that refuses it", false},
		{"the firewall fails", vpnDomain, func(f *fakePanel) { f.failAdd = "80/tcp" }, "", "Port 80 couldn't be opened", false},
		{"Let's Encrypt says no", vpnDomain, fail, "", "couldn't reach port 80 of this server", true},
		{"and to a renewal", vpnDomain, func(f *fakePanel) { fail(f); expired(f) }, "", "couldn't reach port 80 of this server", true},
		{"made by hand", vpnDomain, func(f *fakePanel) { expired(f).IsAutoIssued = false }, "", "Replace or delete it first", false},
		{"made with a DNS record", vpnDomain, func(f *fakePanel) { expired(f).ChallengeType = acme.ChallengeDNS01 }, "", "Replace or delete it first", false},
	}
	for _, c := range cases {
		s, f, _ := newServer(t, domain.RoleServer)
		f.open = []string{"22/tcp"}
		if c.change != nil {
			c.change(f)
		}
		before := len(f.certs)
		out, refused, err := s.Certificate(c.domain)
		if out != nil || err != nil || refused == nil || refused.Key != c.key || !strings.Contains(refused.Message, c.says) || strings.Contains(refused.Message, "secret") {
			t.Errorf("%s: %+v, %+v, %v", c.name, out, refused, err)
			continue
		}
		if want := map[string]any{"port": 80, "domain": vpnDomain}; c.key != "" && !reflect.DeepEqual(refused.Params, want) {
			t.Errorf("%s: %v", c.name, refused.Params)
		}
		if asked := slices.Contains(f.log, "certificate") || slices.Contains(f.log, "renew"); asked != c.asked {
			t.Errorf("%s: asked Let's Encrypt: %v", c.name, asked)
		}
		wantOpen(t, f, c.name)
		if l, err := s.readLedger(context.Background()); err != nil || l.Run != nil || len(l.Ports) > 0 || len(f.certs) != before {
			t.Errorf("%s: on record %+v, %v, certificates %v", c.name, l, err, f.certs)
		}
		// Nothing is in the way of the next try.
		f.held, f.denied, f.failAdd, f.failCert = map[string]string{}, nil, "", nil
		if before == 0 {
			certified(t, s, vpnDomain)
		}
	}
}

func TestOneThingAtATime(t *testing.T) {
	s, f, _ := newServer(t, domain.RoleServer)
	f.onCert = func() {
		if _, _, err := s.Certificate(vpnDomain); !errors.Is(err, domain.ErrCertificate) {
			t.Errorf("a second certificate: %v", err)
		}
		if _, _, err := s.Apply(context.Background(), request(domain.TypeWireGuard, 0), admin, ""); !errors.Is(err, domain.ErrCertificate) {
			t.Errorf("the setup during a certificate: %v", err)
		}
		changed(t, s) // must not close port 80 yet
		if !slices.Contains(f.open, "80/tcp") {
			t.Error("port 80 is closed already")
		}
	}
	certified(t, s, vpnDomain)
	f.onAdd = func() {
		if _, _, err := s.Certificate(vpnDomain); !errors.Is(err, domain.ErrRunning) {
			t.Errorf("a certificate during the setup: %v", err)
		}
	}
	if r := apply(t, s, request(domain.TypeWireGuard, 0)); r.Phase != domain.PhaseDone {
		t.Fatalf("%+v", r.Error)
	}
	s.Stop()
	if _, _, err := s.Certificate("new.example.com"); err == nil {
		t.Error("a certificate was started while the panel stops")
	}
}

func TestAPowerCutWhileACertificateIsMade(t *testing.T) {
	for _, after := range []bool{false, true} {
		for cut := 1; ; cut++ {
			s, f, _ := newServer(t, domain.RoleServer)
			f.open = []string{"22/tcp"}
			f.ops, f.cutAt, f.cutAfter = 0, cut, after
			finished, over := false, make(chan struct{})
			go func() {
				defer close(over)
				_, _, _ = s.Certificate(vpnDomain)
				finished = true
				runtime.Goexit()
			}()
			<-over
			f.cutAt = 0
			again := restart(t, s)
			made := f.certs[vpnDomain] != nil
			if open := slices.Contains(f.open, "80/tcp"); open != made {
				t.Errorf("cut at %d (after: %v): certificate %v, port 80 open %v", cut, after, made, open)
			}
			if l, err := again.readLedger(context.Background()); err != nil || l.Run != nil || (len(l.Ports) > 0) != made {
				t.Errorf("cut at %d (after: %v): on record %+v, %v", cut, after, l, err)
			}
			if r := again.Run(); r.Phase != domain.PhaseIdle {
				t.Errorf("cut at %d (after: %v): the wizard says %+v", cut, after, r)
			}
			if finished {
				if cut < 6 || !made {
					t.Fatalf("only %d places to cut, made %v", cut-1, made)
				}
				break
			}
		}
	}
}

func TestWhyNoCertificate(t *testing.T) {
	says := func(kind, detail string) error {
		return fmt.Errorf("failed to create order: %w", &letsencrypt.Error{ProblemType: "urn:ietf:params:acme:error:" + kind, Detail: detail})
	}
	limited := func(after string) error {
		return &letsencrypt.Error{ProblemType: "urn:ietf:params:acme:error:rateLimited", Header: http.Header{"Retry-After": {after}}}
	}
	for want, err := range map[string]error{
		"couldn't find where the domain leads":    says("dns", ""),
		"something other than this panel":         says("unauthorized", ""),
		"CAA record":                              says("caa", ""),
		"doesn't make certificates":               says("rejectedIdentifier", ""),
		"Try again in 35 hours.":                  limited("123000"),
		"Try again in an hour.":                   limited("600"),
		"Try again tomorrow.":                     says("rateLimited", ""),
		"refused: The order is bad":               says("malformed", "The order\n is bad"),
		"didn't answer this server in time":       &url.Error{Op: "Get", URL: "https://acme.example/dir", Err: context.DeadlineExceeded},
		"The panel's log has the details.":        errors.New("open /opt/panel/acme: permission denied"),
		"refused: " + strings.Repeat("x", 200):    says("other", strings.Repeat("x", 500)),
		"Let's Encrypt couldn't reach port 80 of": says("connection", ""),
	} {
		if got := whyNoCertificate(err); !strings.Contains(got, want) || len(got) > 250 {
			t.Errorf("%v: %q, want %q", err, got, want)
		}
	}
}
