package usecase

import (
	"context"
	"errors"
	"testing"

	accountDomain "github.com/nasnet-community/nasnet-panel-linux/internal/account/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/node/domain"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/xray"
)

// v140File is the file v1.4.0 wrote: a saved flow, else the connection's.
func v140File(t *testing.T, in *domain.Inbound, people []*accountDomain.Account) string {
	t.Helper()
	var users []*xray.User
	for _, a := range people {
		flow := a.Flow
		if flow == "" {
			flow = in.VLESSSettings.Flow
		}
		users = append(users, &xray.User{Email: a.Email, UUID: a.UUID, Flow: flow, NoFlow: true})
	}
	raw, err := xray.NewFullConfigBuilder(&domain.Node{Inbounds: []domain.Inbound{*in}}).WithUsers(map[string][]*xray.User{in.Tag: users}).WithAPI(false, 0).Build()
	if err != nil {
		t.Fatal(err)
	}
	return raw
}

// A server gets its config again, which restarts Xray, only when its file has
// somebody's flow wrong, and only once whatever comes of it.
func TestConfigsAnOldPanelGotWrong(t *testing.T) {
	const vision = "xtls-rprx-vision"
	sub := uint(7)
	encrypted := &domain.VLESSSettings{Flow: vision, Encryption: "mlkem768x25519plus.x", Decryption: "mlkem768x25519plus.y"}
	for _, c := range []struct {
		name, network, format string
		v                     *domain.VLESSSettings
		sub                   *uint
		saved                 string
		pushed                bool
	}{
		{"the file is right, only the running Xray wasn't", "tcp", "", &domain.VLESSSettings{Flow: vision}, &sub, "", false},
		{"no flow anywhere", "tcp", "", &domain.VLESSSettings{}, &sub, "", false},
		{"vision over xhttp", "xhttp", "", &domain.VLESSSettings{Flow: vision}, &sub, "", true},
		{"vision over xhttp with encryption", "xhttp", "", encrypted, &sub, "", false},
		{"a template without it", "tcp", "vless://{uuid}@{host}:{port}?type=tcp", &domain.VLESSSettings{Flow: vision}, &sub, "", true},
		{"no subscription, so no flow in the link", "tcp", "", &domain.VLESSSettings{Flow: vision}, nil, "", true},
		{"no subscription, a flow of its own", "tcp", "", &domain.VLESSSettings{}, nil, vision, false},
	} {
		for _, pushErr := range []error{nil, errors.New("xray failed to start")} {
			in := &domain.Inbound{Tag: "vless-in", Protocol: "vless", Port: 443, Network: c.network, Security: "reality", LinkFormat: c.format, VLESSSettings: c.v}
			people := []*accountDomain.Account{{Email: "manual_1", UUID: "u", Flow: c.saved, SubscriptionID: c.sub, Status: accountDomain.AccountStatusActive, Inbound: in}}
			u := &nodeUsecase{accountRepo: &serviceAccounts{list: people}}
			file, pushes := v140File(t, in, people), 0
			read := func(context.Context, *domain.Node) (string, error) { return file, nil }
			push := func(context.Context, *domain.Node) error { pushes++; return pushErr }
			if !u.rewriteWrongFlows(context.Background(), &domain.Node{ID: 3, IsActive: true}, read, push) {
				t.Errorf("%s: looked at again (push: %v)", c.name, pushErr)
			}
			if (pushes == 1) != c.pushed || pushes > 1 {
				t.Errorf("%s: %d pushes, want %v", c.name, pushes, c.pushed)
			}
		}
	}
}

type activeNodes struct{ serviceNodes }

func (r *activeNodes) ListActiveNodes(context.Context) ([]*domain.Node, error) { return r.nodes, nil }

// One that can't be reached or was stopped by hand waits its turn.
func TestConfigsOfServersThatAreAway(t *testing.T) {
	u := &nodeUsecase{nodeRepo: &activeNodes{serviceNodes{nodes: []*domain.Node{
		{ID: 3, IsActive: true, IsOnline: true, ConnectMode: domain.ConnectModeReverse}, {ID: 4, IsActive: true, IsOnline: true, XrayStopped: true},
		{ID: 5, IsActive: true, IsOnline: true}, {ID: 6, IsActive: true},
	}}}}
	done := map[uint]bool{5: true}
	if left, away, err := u.RewriteWrongFlows(context.Background(), done); err != nil || left != 2 || away != 1 || len(done) != 1 {
		t.Fatalf("left %d, away %d, done %v, %v", left, away, done, err)
	}
}
