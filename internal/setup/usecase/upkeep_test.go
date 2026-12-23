package usecase

import (
	"context"
	"crypto/tls"
	"errors"
	"os"
	"testing"
	"time"

	settingDomain "github.com/nasnet-community/nasnet-panel-linux/internal/setting/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/setup/domain"
	sniDomain "github.com/nasnet-community/nasnet-panel-linux/internal/sni/domain"
)

// A subscription link on the saved domain has to open without a warning, and
// every other name keeps the certificate the panel had.
func TestPanelServesTheDomainsCertificate(t *testing.T) {
	s, f, _ := newServer(t, domain.RoleServer)
	files := writeCert(t, "vpn.example.com")
	certPEM, err := os.ReadFile(files.CertificateFile)
	if err != nil {
		t.Fatal(err)
	}
	keyPEM, err := os.ReadFile(files.KeyFile)
	if err != nil {
		t.Fatal(err)
	}
	f.certs["vpn.example.com"] = &sniDomain.SNI{ID: 5, Domain: "vpn.example.com", Certificate: string(certPEM), PrivateKey: string(keyPEM), ExpiresAt: testNow.Add(48 * time.Hour)}
	before := &tls.Certificate{}
	base := &tls.Config{MinVersion: tls.VersionTLS12, GetCertificate: func(*tls.ClientHelloInfo) (*tls.Certificate, error) { return before, nil }}
	ask := func(c *tls.Config, name string) *tls.Certificate {
		t.Helper()
		got, err := c.GetCertificate(&tls.ClientHelloInfo{ServerName: name})
		if err != nil {
			t.Fatal(err)
		}
		return got
	}

	if ask(s.WrapTLS(base), "vpn.example.com") != before {
		t.Fatal("a domain nobody saved got its own certificate")
	}
	if err := s.d.Settings.UpdateMany(context.Background(), []*settingDomain.Setting{{Key: settingDomain.PublicAddressKey, Value: "vpn.example.com"}}); err != nil {
		t.Fatal(err)
	}
	c := s.WrapTLS(base)
	if got := ask(c, "VPN.example.com."); got == before || len(got.Certificate) == 0 {
		t.Fatal("the saved domain didn't get its certificate")
	}
	for _, name := range []string{"", "panel.example.com"} {
		if ask(c, name) != before {
			t.Errorf("%q lost the panel's certificate", name)
		}
	}
	if s.WrapTLS(nil) != nil {
		t.Error("plain HTTP turned into HTTPS")
	}
	// One that has run out is worse than the panel's own.
	f.certs["vpn.example.com"].ExpiresAt = testNow
	if ask(s.WrapTLS(base), "vpn.example.com") != before {
		t.Error("an old certificate was served")
	}
	refused := errors.New("none")
	c = s.WrapTLS(&tls.Config{MinVersion: tls.VersionTLS12, GetCertificate: func(*tls.ClientHelloInfo) (*tls.Certificate, error) { return nil, refused }})
	if _, err := c.GetCertificate(&tls.ClientHelloInfo{}); !errors.Is(err, refused) {
		t.Errorf("err = %v", err)
	}
}
