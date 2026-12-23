package usecase

import (
	"context"
	"errors"
	"fmt"
	"math"
	"net"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/nasnet-community/nasnet-panel-linux/internal/setup/domain"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/logger"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/publicaddr"
	letsencrypt "golang.org/x/crypto/acme"
)

// certTimeout and an undo have to fit in the time the web server gives an answer.
const certTimeout = 3 * time.Minute

// Certificate makes or renews the certificate of a domain that leads here, the
// way the wizard does. refused is what the person has to see to first.
func (s *ServerSetup) Certificate(name string) (cert *domain.CertificateResult, refused *domain.RunError, err error) {
	ctx, end, err := s.claimCertificate()
	if err != nil {
		return nil, nil, err
	}
	defer end()
	if cert := s.certificateFor(ctx, publicaddr.Clean(name)); cert != nil {
		return cert, nil, nil
	}
	// Let's Encrypt counts every failure, so the domain is looked at first.
	name, wrong := s.leadsHere(ctx, name)
	if wrong != nil && wrong.Level == domain.LevelReject {
		return nil, &domain.RunError{Message: wrong.Message}, nil
	}

	j := &job{s: s, id: uuid.NewString(), plan: &domain.ServerPlan{Address: domain.AddressChoice{Kind: domain.KindDomain, Value: name}}}
	if err = s.begin(ctx, j.id, nil); err == nil {
		err = guard(func() error { return j.certificate(ctx) })
	}
	if err == nil {
		// Made is made, even when the panel stops right now.
		last, cancel := context.WithTimeout(context.WithoutCancel(ctx), commitTimeout)
		defer cancel()
		err = s.changeLedger(last, (*ledger).keep)
	}
	if err != nil {
		logger.GetLogger().WithError(err).WithField("domain", name).Error("[Setup] The certificate couldn't be made; undoing it")
		left := s.undo()
		var se *stepError
		if s.stopping() || !errors.As(err, &se) {
			return nil, nil, err
		}
		return nil, &domain.RunError{Message: se.message + left, Key: se.key, Params: se.params}, nil
	}
	if cert = s.certificateFor(context.WithoutCancel(ctx), name); cert == nil {
		return nil, nil, fmt.Errorf("the new certificate for %s can't be read", name)
	}
	return cert, nil, nil
}

func (s *ServerSetup) certificateFor(ctx context.Context, name string) *domain.CertificateResult {
	c := s.usableCert(ctx, name)
	if c == nil {
		return nil
	}
	out := &domain.CertificateResult{ID: c.ID}
	if !c.ExpiresAt.IsZero() {
		at := c.ExpiresAt.UTC()
		out.ExpiresAt = &at
	}
	return out
}

// whyNoCertificate puts the answer of Let's Encrypt into plain words.
func whyNoCertificate(err error) string {
	var e *letsencrypt.Error
	var a *letsencrypt.AuthorizationError
	if errors.As(err, &a) {
		for _, sub := range a.Errors {
			if errors.As(sub, &e) {
				break
			}
		}
	} else {
		errors.As(err, &e)
	}
	if e == nil {
		var n net.Error
		if errors.As(err, &n) || errors.Is(err, context.DeadlineExceeded) {
			return "Let's Encrypt didn't answer this server in time. Check the server's internet connection, then try again."
		}
		return "The panel's log has the details."
	}
	switch kind := e.ProblemType[strings.LastIndex(e.ProblemType, ":")+1:]; strings.ToLower(kind) {
	case "connection":
		return "Let's Encrypt couldn't reach port 80 of this server from the internet; your provider may block it."
	case "dns":
		return "Let's Encrypt couldn't find where the domain leads. A new DNS record can take a while."
	case "unauthorized", "incorrectresponse":
		return "Let's Encrypt asked at the domain, and something other than this panel answered."
	case "caa":
		return "A CAA record of the domain doesn't allow Let's Encrypt."
	case "rejectedidentifier":
		return "Let's Encrypt doesn't make certificates for this domain."
	case "ratelimited":
		when := "tomorrow"
		if wait, _ := letsencrypt.RateLimit(e); wait > time.Hour {
			when = fmt.Sprintf("in %d hours", int(math.Ceil(wait.Hours())))
		} else if wait > 0 {
			when = "in an hour"
		}
		return "Let's Encrypt was asked too often. Try again " + when + "."
	}
	detail := []rune(strings.Join(strings.Fields(e.Detail), " "))
	return "Let's Encrypt refused: " + string(detail[:min(len(detail), 200)])
}
