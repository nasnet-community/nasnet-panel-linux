package usecase

import (
	"context"
	"crypto/tls"
	"strings"
	"sync"
	"time"

	settingDomain "github.com/nasnet-community/nasnet-panel-linux/internal/setting/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/setup/domain"
	sniDomain "github.com/nasnet-community/nasnet-panel-linux/internal/sni/domain"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/logger"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/publicaddr"
)

const (
	certCache = time.Minute
	// stopTimeout leaves the rest of the panel its part of the time systemd gives.
	stopTimeout = 15 * time.Second
)

// Start takes back what an earlier run left half done and keeps what the setup
// made working.
func (s *ServerSetup) Start(ctx context.Context) {
	s.d.Counter.Clean()
	s.resume(ctx)
	if s.d.Role != domain.RoleServer {
		return
	}
	s.reopenPorts(ctx)
	go s.watchPorts(ctx)
	go s.d.Address.Run(ctx)
}

// Stop ends a setup under way and waits until it is taken back. What takes
// longer than the wait is on record, and the next start goes on with it.
func (s *ServerSetup) Stop() {
	s.mu.Lock()
	s.stopped = true
	cancel, done := s.cancel, s.done
	s.mu.Unlock()
	if done != nil {
		cancel()
		select {
		case <-done:
		case <-time.After(s.stopWait):
			logger.GetLogger().Warn("[Setup] A setup is still being undone; the next start finishes it")
		}
	}
	s.d.Counter.Stop()
}

// claim makes run the one thing the setup works on. end has to be called when
// it is over; Stop waits for that.
func (s *ServerSetup) claim(run domain.ServerRun) (ctx context.Context, end func(), err error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if ctx, end, err = s.take(applyTimeout); err == nil {
		s.run = run
	}
	return ctx, end, err
}

// claimCertificate is claim without a run, so the wizard's last one stays.
func (s *ServerSetup) claimCertificate() (ctx context.Context, end func(), err error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	ctx, over, err := s.take(certTimeout)
	if err != nil {
		return nil, nil, err
	}
	s.certifying = true
	return ctx, func() {
		s.mu.Lock()
		s.certifying = false
		s.mu.Unlock()
		over()
	}, nil
}

// take is for whoever holds mu.
func (s *ServerSetup) take(limit time.Duration) (ctx context.Context, end func(), err error) {
	switch {
	case s.stopped:
		return nil, nil, errPanelStopped
	case s.run.Phase == domain.PhaseApplying:
		return nil, nil, domain.ErrRunning
	case s.certifying:
		return nil, nil, domain.ErrCertificate
	}
	ctx, cancel := context.WithTimeout(s.d.Base, limit)
	done := make(chan struct{})
	s.cancel, s.done = cancel, done
	return ctx, func() { cancel(); close(done) }, nil
}

func (s *ServerSetup) stopping() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.stopped || s.d.Base.Err() != nil
}

// usableCert is the saved certificate for name, while it still has time left.
func (s *ServerSetup) usableCert(ctx context.Context, name string) *sniDomain.SNI {
	cert, err := s.d.Certs.GetByDomain(ctx, name)
	if err != nil || cert == nil {
		return nil
	}
	// No date means a certificate from a file, which someone else looks after.
	if !cert.ExpiresAt.IsZero() && s.d.Now().Add(24*time.Hour).After(cert.ExpiresAt) {
		return nil
	}
	return cert
}

func (s *ServerSetup) domainName(ctx context.Context) string {
	v, err := s.d.Settings.GetByKey(ctx, settingDomain.PublicAddressKey)
	if v = publicaddr.Clean(v); err != nil || !publicaddr.IsPublicName(v) {
		return ""
	}
	return v
}

// WrapTLS serves the saved domain's own certificate to whoever asks for that
// name, so a subscription link on the domain opens without a warning.
func (s *ServerSetup) WrapTLS(base *tls.Config) *tls.Config {
	if base == nil {
		return nil
	}
	var mu sync.Mutex
	var cached *tls.Certificate
	var cachedFor string
	var at time.Time
	own := func(name string) *tls.Certificate {
		name = strings.TrimSuffix(strings.ToLower(name), ".")
		if name == "" {
			return nil
		}
		mu.Lock()
		defer mu.Unlock()
		if time.Since(at) > certCache {
			cached, cachedFor, at = nil, "", time.Now()
			ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			defer cancel()
			if d := s.domainName(ctx); d != "" {
				if c := s.usableCert(ctx, d); c != nil && !c.UsePathMode {
					if pair, err := tls.X509KeyPair([]byte(c.Certificate), []byte(c.PrivateKey)); err == nil {
						cached, cachedFor = &pair, d
					}
				}
			}
		}
		if name != cachedFor {
			return nil
		}
		return cached
	}
	cfg, next := base.Clone(), base.GetCertificate
	cfg.GetCertificate = func(h *tls.ClientHelloInfo) (*tls.Certificate, error) {
		if c := own(h.ServerName); c != nil {
			return c, nil
		}
		if next != nil {
			return next(h)
		}
		// Falls through to the certificates in the config.
		return nil, nil
	}
	return cfg
}
