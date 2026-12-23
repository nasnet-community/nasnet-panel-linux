package usecase

import (
	"context"
	"errors"
	"testing"

	"github.com/nasnet-community/nasnet-panel-linux/pkg/acme"
)

func TestACMEFallbackIsMadeOnce(t *testing.T) {
	u := &sniUsecase{}
	if _, err := u.IssueCertHTTP01(context.Background(), "x", "vpn.example.com"); err == nil || err.Error() != "ACME not configured" {
		t.Fatalf("without a fallback: %v", err)
	}
	made, broken := 0, errors.New("disk full")
	u.SetACMEFallback(func() (*acme.CertManager, error) {
		if made++; made == 1 {
			return nil, broken
		}
		return &acme.CertManager{}, nil
	})
	if u.HasPendingChallenge("vpn.example.com") || made != 0 {
		t.Fatal("only looking made a client")
	}
	if _, err := u.acme(); !errors.Is(err, broken) {
		t.Fatalf("err = %v", err)
	}
	first, err := u.acme()
	if err != nil {
		t.Fatal(err)
	}
	if again, _ := u.acme(); again != first || made != 2 {
		t.Fatalf("made %d times", made)
	}
}
