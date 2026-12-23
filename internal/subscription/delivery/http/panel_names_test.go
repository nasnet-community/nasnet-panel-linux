package http

import (
	"context"
	"net/url"
	"slices"
	"strings"
	"testing"

	accountDomain "github.com/nasnet-community/nasnet-panel-linux/internal/account/domain"
	accountUsecase "github.com/nasnet-community/nasnet-panel-linux/internal/account/usecase"
	nodeDomain "github.com/nasnet-community/nasnet-panel-linux/internal/node/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/subscription/domain"
)

type someAccounts struct {
	accountUsecase.AccountUsecase
	list []*accountDomain.Account
}

func (s someAccounts) ListAccountsBySubscription(context.Context, uint) ([]*accountDomain.Account, error) {
	return s.list, nil
}

// On a person's own page every entry can be told from the others, and its link
// brings the same name into the app.
func TestServersOnThePageHaveDifferentNames(t *testing.T) {
	node := &nodeDomain.Node{ID: 1, Name: "Local", IP: "203.0.113.24", IsActive: true}
	in := func(id uint, remark string, hosts ...nodeDomain.Host) *accountDomain.Account {
		return &accountDomain.Account{InboundID: id, UUID: "u", Inbound: &nodeDomain.Inbound{
			ID: id, Protocol: "vless", Network: "tcp", Security: "none", Port: int(id), Remark: remark, Node: node, NodeID: 1, Hosts: hosts}}
	}
	h := &Handler{accountUsecase: someAccounts{list: []*accountDomain.Account{
		in(443, "Home"), in(8443, "Home"), in(80, ""),
		in(81, "x", nodeDomain.Host{ID: 1, Address: "a.example.com"}, nodeDomain.Host{ID: 2, Address: "b.example.com"}, nodeDomain.Host{ID: 3, Remark: "{node} by hand"}),
	}}}
	servers, _, _ := h.buildPanelServersWithStatus(context.Background(), &domain.Subscription{ID: 1, Label: "Sara", ConfigID: "u"})
	var names []string
	for _, s := range servers {
		names = append(names, s.Name)
		if !strings.HasSuffix(s.Link, "#"+url.PathEscape(s.Name)) {
			t.Errorf("%q has the link %s", s.Name, s.Link)
		}
	}
	want := []string{"Local - Home 443", "Local - Home 8443", "Local - VLESS",
		"🌍 Sara · VLESS a.example.com | ♾️", "🌍 Sara · VLESS b.example.com | ♾️", "Local by hand"}
	if !slices.Equal(names, want) {
		t.Errorf("%q\nwant %q", names, want)
	}
}
