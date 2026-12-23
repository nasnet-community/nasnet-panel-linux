package scheduler

import (
	"context"
	"slices"
	"testing"
	"time"

	sniDomain "github.com/nasnet-community/nasnet-panel-linux/internal/sni/domain"
)

type fakeCerts struct {
	certs   []*sniDomain.SNI
	renewed []uint
}

func (f *fakeCerts) GetExpiringCertificates(context.Context, int) ([]*sniDomain.SNI, error) {
	return f.certs, nil
}
func (f *fakeCerts) RenewCertificate(_ context.Context, id uint) error {
	f.renewed = append(f.renewed, id)
	return nil
}
func (f *fakeCerts) MarkExpiryNotified(context.Context, uint, int) error { return nil }

// The loop runs every minute; a certificate that failed has to wait.
func TestCertRenewalWaitsAfterAFailure(t *testing.T) {
	soon := time.Now().Add(10 * 24 * time.Hour)
	cert := func(id uint, issueError string, tried time.Duration) *sniDomain.SNI {
		return &sniDomain.SNI{ID: id, IsAutoIssued: true, AutoRenew: true, ExpiresAt: soon, IssueError: issueError, UpdatedAt: time.Now().Add(-tried)}
	}
	f := &fakeCerts{certs: []*sniDomain.SNI{
		cert(1, "", time.Minute),
		cert(2, "port 80 is shut", time.Minute),
		cert(3, "port 80 is shut", 7*time.Hour),
	}}
	(&Scheduler{sniUsecase: f}).checkCertRenewals(context.Background())
	if want := []uint{1, 3}; !slices.Equal(f.renewed, want) {
		t.Fatalf("renewed %v, want %v", f.renewed, want)
	}
}
