package usecase

import (
	"context"
	"crypto/x509"
	"errors"
	"fmt"
	"net"
	"net/netip"

	"google.golang.org/grpc"

	"github.com/nasnet-community/nasnet-panel-linux/pkg/agent"
)

// ErrOldAgentRefused is an old agent this panel won't talk to again, however
// often it tries.
var ErrOldAgentRefused = errors.New("the certificate of the old agent isn't accepted any more")

// OldAgent is an agent whose row is gone. Only Dial leads to it.
type OldAgent struct {
	At   netip.AddrPort
	Dial func(ctx context.Context, network, address string) (net.Conn, error)
}

type oldAgentKey struct{}

var oldAgentWait = agentDialTimeout // tests are not that patient

// WithOldAgent makes GetNodeClient call it instead of looking for a row.
func WithOldAgent(ctx context.Context, a OldAgent) context.Context {
	return context.WithValue(ctx, oldAgentKey{}, a)
}

func OldAgentFrom(ctx context.Context) (OldAgent, bool) {
	a, ok := ctx.Value(oldAgentKey{}).(OldAgent)
	return a, ok
}

func (u *nodeUsecase) dialOldAgent(ctx context.Context, nodeID uint, a OldAgent) (agent.NodeClient, error) {
	creds, err := u.GetAgentCredentials(ctx, nodeID)
	if err != nil {
		return nil, fmt.Errorf("failed to get mTLS credentials for the old agent at %s: %w", a.At, err)
	}
	tlsCfg := *creds // the cached one is shared
	refused := make(chan error, 1)
	if w := u.certWatch; w != nil {
		tlsCfg.VerifyLeaf = func(leaf *x509.Certificate) error {
			err := w.Check(nodeID, leaf) // not Gate: that would list it as a node again
			if err != nil {
				select {
				case refused <- err:
				default:
				}
			}
			return err
		}
	}
	dial := func(ctx context.Context, address string) (net.Conn, error) { return a.Dial(ctx, "tcp", address) }
	client, err := agent.NewClient(a.At.String(), &tlsCfg, oldAgentWait, grpc.WithContextDialer(dial))
	if err == nil {
		return client, nil
	}
	select {
	case why := <-refused:
		return nil, fmt.Errorf("%w: %w", ErrOldAgentRefused, why)
	default:
		return nil, err
	}
}
