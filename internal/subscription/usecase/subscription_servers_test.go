package usecase

import (
	"context"
	"net/url"
	"slices"
	"strings"
	"testing"

	accountDomain "github.com/nasnet-community/nasnet-panel-linux/internal/account/domain"
	nodeDomain "github.com/nasnet-community/nasnet-panel-linux/internal/node/domain"
)

// The bot lists one button per server; two that read the same can't be told apart.
func TestServersOfAPersonHaveDifferentNames(t *testing.T) {
	f := newManualFixture(t)
	sub := f.seedSub(t, nil)
	node := &nodeDomain.Node{ID: 1, Name: "Frankfurt 1", IP: "203.0.113.24", IsActive: true}
	for i, remark := range []string{"Home", "Home", "", "Work"} {
		in := &nodeDomain.Inbound{ID: uint(20 + i), Protocol: "vless", Network: "tcp", Security: "none", Port: 1000 + i, Remark: remark, Node: node, NodeID: 1}
		f.accounts.accounts[sub.ID] = append(f.accounts.accounts[sub.ID], &accountDomain.Account{InboundID: in.ID, Inbound: in, UUID: "u"})
	}
	servers, err := f.uc.GetSubscriptionServers(context.Background(), sub.ID)
	if err != nil {
		t.Fatal(err)
	}
	var names []string
	for _, s := range servers {
		names = append(names, s.Name)
		if !strings.HasSuffix(s.Link, "#"+url.PathEscape(s.Name)) {
			t.Errorf("%q has the link %s", s.Name, s.Link)
		}
	}
	if want := []string{"Frankfurt 1 - Home 1000", "Frankfurt 1 - Home 1001", "Frankfurt 1 - VLESS", "Frankfurt 1 - Work"}; !slices.Equal(names, want) {
		t.Errorf("%q, want %q", names, want)
	}
}
