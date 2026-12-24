package usecase

import (
	"context"
	"crypto/tls"
	"crypto/x509"
	"encoding/pem"
	"errors"
	"net"
	"net/netip"
	"testing"
	"time"

	"google.golang.org/grpc"
	"google.golang.org/grpc/credentials"

	"github.com/nasnet-community/nasnet-panel-linux/internal/node/certwatch"
	"github.com/nasnet-community/nasnet-panel-linux/internal/node/domain"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/agent/certs"
	pb "github.com/nasnet-community/nasnet-panel-linux/pkg/agent/pb"
)

type oldServer struct {
	pb.UnimplementedNodeAgentServer
}

func (oldServer) GetVersion(context.Context, *pb.Empty) (*pb.VersionInfo, error) {
	return &pb.VersionInfo{AgentVersion: "old"}, nil
}

type oneCA struct {
	CertificateUsecase
	ca *certs.CertificateInfo
}

func (c oneCA) GetCA(context.Context) (*domain.AgentCertificate, error) {
	return &domain.AgentCertificate{Certificate: c.ca.Certificate}, nil
}

func (c oneCA) GenerateEphemeralClientCert(context.Context) (*domain.AgentCertificate, error) {
	hub, err := certs.GenerateMasterCert(nil, c.ca.Certificate, c.ca.PrivateKey)
	if err != nil {
		return nil, err
	}
	return &domain.AgentCertificate{Certificate: hub.Certificate, PrivateKey: hub.PrivateKey}, nil
}

type watchStore struct {
	certwatch.Store
	revoked []string
}

func (s watchStore) ListRevokedSerialNumbers(context.Context) ([]string, error) {
	return s.revoked, nil
}

// serveOldAgent is an agent this panel once installed as node 12.
func serveOldAgent(t *testing.T, ca *certs.CertificateInfo) (netip.AddrPort, string) {
	t.Helper()
	cert, err := certs.GenerateAgentCert(&certs.AgentCertConfig{NodeID: 12, NodeName: "VPS", IPAddresses: []string{"127.0.0.1"}}, ca.Certificate, ca.PrivateKey)
	if err != nil {
		t.Fatal(err)
	}
	pair, err := tls.X509KeyPair(cert.Certificate, cert.PrivateKey)
	if err != nil {
		t.Fatal(err)
	}
	pool := x509.NewCertPool()
	pool.AppendCertsFromPEM(ca.Certificate)
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	s := grpc.NewServer(grpc.Creds(credentials.NewTLS(&tls.Config{
		Certificates: []tls.Certificate{pair}, ClientCAs: pool, ClientAuth: tls.RequireAndVerifyClientCert, MinVersion: tls.VersionTLS12,
	})))
	pb.RegisterNodeAgentServer(s, oldServer{})
	go func() { _ = s.Serve(l) }()
	t.Cleanup(s.Stop)
	block, _ := pem.Decode(cert.Certificate)
	leaf, err := x509.ParseCertificate(block.Bytes)
	if err != nil {
		t.Fatal(err)
	}
	return netip.MustParseAddrPort(l.Addr().String()), leaf.SerialNumber.String()
}

// The row of a VPS goes even when the VPS is silent. Its agent can still be
// reached later, without a login and only over the line it was given.
func TestAnAgentWithoutItsRow(t *testing.T) {
	ca, err := certs.GenerateCA(nil)
	if err != nil {
		t.Fatal(err)
	}
	at, serial := serveOldAgent(t, ca)
	patient := oldAgentWait
	oldAgentWait = 2 * time.Second
	t.Cleanup(func() { oldAgentWait = patient })
	for name, c := range map[string]struct {
		id     uint
		strict bool
		no     error
	}{
		"its certificate is revoked with the row": {id: 12},
		"strict mode takes no revoked one":        {id: 12, strict: true, no: certwatch.ErrRevoked},
		"it belongs to another node by now":       {id: 11, no: ErrOldAgentRefused},
	} {
		watch := certwatch.New(watchStore{revoked: []string{serial}})
		if err := watch.RefreshRevoked(t.Context()); err != nil {
			t.Fatal(err)
		}
		watch.SetStrict(c.strict)
		u := &nodeUsecase{nodeRepo: newFakeNodeRepo(), certUC: oneCA{ca: ca}, credCache: map[uint]*cachedCreds{}, certWatch: watch}
		if _, err := u.GetNodeClient(t.Context(), c.id); err == nil || errors.Is(err, ErrOldAgentRefused) {
			t.Errorf("%s: found without a row: %v", name, err)
		}
		dialed := make(chan string, 100)
		client, err := u.GetNodeClient(WithOldAgent(t.Context(), OldAgent{At: at, Dial: func(ctx context.Context, network, address string) (net.Conn, error) {
			dialed <- network + " " + address
			return (&net.Dialer{}).DialContext(ctx, network, address)
		}}), c.id)
		if first := <-dialed; first != "tcp "+at.String() {
			t.Errorf("%s: dialed %s", name, first)
		}
		if _, seen := watch.Sighting(c.id); seen {
			t.Errorf("%s: it is listed as a node again", name)
		}
		if c.no != nil {
			if !errors.Is(err, c.no) || !errors.Is(err, ErrOldAgentRefused) {
				t.Errorf("%s: %v", name, err)
			}
			continue
		}
		if err != nil {
			t.Fatalf("%s: %v", name, err)
		}
		if v, err := client.GetVersion(t.Context()); err != nil || v.AgentVersion != "old" {
			t.Errorf("%s: %+v %v", name, v, err)
		}
		_ = client.Close()
	}
}
