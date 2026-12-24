package vps

import (
	"bytes"
	"compress/gzip"
	"context"
	"crypto/sha256"
	"crypto/x509"
	"encoding/hex"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/nasnet-community/nasnet-panel-linux/internal/homevpn/domain"
	nodeDomain "github.com/nasnet-community/nasnet-panel-linux/internal/node/domain"
	nodeUC "github.com/nasnet-community/nasnet-panel-linux/internal/node/usecase"
	"github.com/nasnet-community/nasnet-panel-linux/internal/remotenodes/agentops"
	"github.com/nasnet-community/nasnet-panel-linux/internal/remotenodes/artifacts"
	"github.com/nasnet-community/nasnet-panel-linux/internal/remotenodes/pki"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/agent/certs"
)

// Certs is the panel's certificate service.
type Certs interface {
	HasCA(ctx context.Context) bool
	InitializeCA(ctx context.Context, cfg *certs.CAConfig) (*nodeDomain.AgentCertificate, error)
	GetCA(ctx context.Context) (*nodeDomain.AgentCertificate, error)
	GetCertificateBundle(ctx context.Context, nodeID uint) (*nodeUC.CertBundle, error)
	GenerateEphemeralClientCert(ctx context.Context) (*nodeDomain.AgentCertificate, error)
}

// authority signs with the panel's CA, for as long as one call runs.
type authority struct {
	ctx   context.Context
	certs Certs
	pem   []byte
	cert  *x509.Certificate
}

var _ agentops.Authority = (*authority)(nil)

func newAuthority(ctx context.Context, c Certs) (*authority, error) {
	if !c.HasCA(ctx) {
		if _, err := c.InitializeCA(ctx, nil); err != nil {
			return nil, err
		}
	}
	ca, err := c.GetCA(ctx)
	if err != nil {
		return nil, err
	}
	cert, err := certs.ParseCertificate(ca.Certificate)
	return &authority{ctx: ctx, certs: c, pem: ca.Certificate, cert: cert}, err
}

func (a *authority) CertPEM() []byte                { return a.pem }
func (a *authority) Certificate() *x509.Certificate { return a.cert }

func (a *authority) IssueNodeCert(id uint, _, host string, _ time.Time) (*pki.Issued, error) {
	b, err := a.certs.GetCertificateBundle(a.ctx, id)
	if err != nil {
		return nil, err
	}
	is, leaf, err := issued(b.AgentCert, b.AgentKey)
	if err != nil {
		return nil, err
	}
	// it is made for the address in the node's row
	return is, leaf.VerifyHostname(host)
}

func (a *authority) IssueHubClientCert(time.Time) (*pki.Issued, error) {
	c, err := a.certs.GenerateEphemeralClientCert(a.ctx)
	if err != nil {
		return nil, err
	}
	is, _, err := issued(c.Certificate, c.PrivateKey)
	return is, err
}

func issued(cert, key []byte) (*pki.Issued, *x509.Certificate, error) {
	leaf, err := certs.ParseCertificate(cert)
	if err != nil {
		return nil, nil, err
	}
	return &pki.Issued{
		CertPEM: cert, KeyPEM: bytes.Clone(key), Serial: leaf.SerialNumber.String(),
		NotBefore: leaf.NotBefore.UTC(), NotAfter: leaf.NotAfter.UTC(),
	}, leaf, nil
}

// XrayBuilds is the panel's store of Xray builds.
type XrayBuilds interface {
	Pinned() string
	EnsureAndLoad(version, arch string) (build []byte, sum string, err error)
}

// kit is what goes to one VPS, packed.
type kit struct {
	agent *artifacts.Agent
	xray  *artifacts.Xray
}

func (k *kit) Agent(context.Context, string) (*artifacts.Agent, error) { return k.agent, nil }
func (k *kit) Xray(context.Context, string) (*artifacts.Xray, error)   { return k.xray, nil }
func (k *kit) size() int64                                             { return int64(len(k.agent.Gz) + len(k.xray.Gz)) }

// agentPath is empty for a processor there is no agent for. The VPS says itself
// what it has, and nothing else it says may get into a path.
func (i *Installer) agentPath(arch string) string {
	if !known(arch) {
		return ""
	}
	return filepath.Join(i.d.AgentDir, "nasnet-agent-linux-"+arch)
}

func known(arch string) bool { return arch == "amd64" || arch == "arm64" }

// fetch gets both builds.
func (i *Installer) fetch(ctx context.Context, arch string) (*kit, error) {
	return within(ctx, func() (*kit, error) { return i.pack(arch) })
}

// within doesn't wait longer than ctx. The store may download a build, and knows
// no context.
func within[T any](ctx context.Context, get func() (T, error)) (T, error) {
	type answer struct {
		it  T
		err error
	}
	got := make(chan answer, 1)
	go func() {
		it, err := get()
		got <- answer{it, err}
	}()
	select {
	case a := <-got:
		return a.it, a.err
	case <-ctx.Done():
		var none T
		return none, ctx.Err()
	}
}

func (i *Installer) pack(arch string) (*kit, error) {
	version, err := os.ReadFile(filepath.Join(i.d.AgentDir, "VERSION"))
	if err != nil {
		return nil, err
	}
	plain, err := os.ReadFile(i.agentPath(arch))
	if err != nil {
		return nil, err
	}
	a := &artifacts.Agent{Version: strings.TrimSpace(string(version)), Arch: arch, PlainSize: int64(len(plain)), PlainSHA256: sum(plain)}
	if a.Gz, err = packed(plain); err != nil {
		return nil, err
	}
	a.GzSHA256 = sum(a.Gz)

	plain, hash, err := i.d.Xray.EnsureAndLoad(i.d.Xray.Pinned(), arch)
	if err != nil {
		return nil, err
	}
	x := &artifacts.Xray{Version: i.d.Xray.Pinned(), Arch: arch, PlainSize: int64(len(plain)), PlainSHA256: hash}
	x.Gz, err = packed(plain)
	return &kit{agent: a, xray: x}, err
}

func sum(b []byte) string {
	h := sha256.Sum256(b)
	return hex.EncodeToString(h[:])
}

func packed(b []byte) ([]byte, error) {
	var out bytes.Buffer
	w := gzip.NewWriter(&out)
	if _, err := w.Write(b); err != nil {
		return nil, err
	}
	err := w.Close()
	return out.Bytes(), err
}

// steps turns the steps of both halves into one line with one percentage.
type steps struct {
	tell      domain.Progress
	total     int64
	agentPort int

	mu     sync.Mutex
	at     string
	before int64 // what earlier uploads took
}

func (s *steps) hear(st agentops.Step) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if st.State != agentops.StateRunning || st.Name == s.at {
		return
	}
	s.at = st.Name
	if s.tell != nil {
		s.tell("", -1)
	}
}

func (s *steps) bytes(sent, total int64) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.tell != nil {
		all := s.before + sent
		s.tell(fmt.Sprintf("%d of %d MB", all>>20, (s.total+1<<20-1)>>20), int(all*100/s.total))
	}
	if sent == total {
		s.before += total
	}
}

// what is where it stopped, for "The install stopped at …".
func (s *steps) what() string {
	s.mu.Lock()
	defer s.mu.Unlock()
	switch s.at {
	case agentops.StepDownloadAgent, agentops.StepDownloadXray:
		return "the files it needs"
	case agentops.StepCertificate:
		return "the certificate"
	case agentops.StepPrepareServer:
		return "the first files"
	case agentops.StepUploadAgent, agentops.StepUploadXray:
		return "the upload"
	case agentops.StepStartAgent:
		return "the start"
	case agentops.StepCheckAgent:
		return fmt.Sprintf("the call to port %d", s.agentPort)
	case agentops.StepCheckXray:
		return "the last check"
	}
	return "the first look"
}
