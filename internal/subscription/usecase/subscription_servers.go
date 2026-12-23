package usecase

import (
	"cmp"
	"context"
	"strings"

	accountDomain "github.com/nasnet-community/nasnet-panel-linux/internal/account/domain"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/cache"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/product"
	xrayProvider "github.com/nasnet-community/nasnet-panel-linux/pkg/product/xray"
)

// SubServer is one config-bearing server for a subscription, used by the bot's
// per-server view.
type SubServer struct {
	InboundID   uint
	Name        string
	CountryCode string
	Protocol    string
	Online      bool
	Link        string
}

// GetSubscriptionServers returns the sub's xray servers
func (u *subscriptionUsecase) GetSubscriptionServers(ctx context.Context, subID uint) ([]SubServer, error) {
	sub, err := u.subRepo.FindByID(ctx, subID)
	if err != nil {
		return nil, err
	}

	var accounts []*accountDomain.Account
	if u.accountManager != nil {
		accounts, _ = u.accountManager.ListAccountsBySubscription(ctx, subID)
	}

	var out []SubServer
	var details []product.InboundDetail
	var names []string
	for _, acc := range accounts {
		in := acc.Inbound
		if in == nil || in.IsDisabled || in.Node == nil || !in.Node.IsActive {
			continue
		}
		if strings.EqualFold(in.Protocol, "wireguard") {
			continue
		}

		for _, detail := range acc.LinkDetails() {
			detail.ConfigID = cmp.Or(detail.ConfigID, sub.ConfigID)
			details, names = append(details, detail), append(names, product.ServerName(in, in.Node))
			out = append(out, SubServer{
				InboundID:   in.ID,
				CountryCode: detail.CountryCode,
				Protocol:    strings.ToUpper(in.Protocol),
				Online:      cache.IsOnlineOnNode(cmp.Or(acc.Email, sub.ConfigEmail), in.Node.ID),
			})
		}
	}
	for i, name := range product.TellApart(details, names) {
		out[i].Name = name
		out[i].Link, _ = xrayProvider.Link(details[i], name)
	}
	return out, nil
}
