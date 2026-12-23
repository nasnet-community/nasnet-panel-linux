package usecase

import (
	"context"
	"net/url"
	"path/filepath"
	"testing"

	"github.com/glebarez/sqlite"
	"github.com/nasnet-community/nasnet-panel-linux/internal/account/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/account/repository"
	nodeDomain "github.com/nasnet-community/nasnet-panel-linux/internal/node/domain"
	nodeRepo "github.com/nasnet-community/nasnet-panel-linux/internal/node/repository"
	"github.com/nasnet-community/nasnet-panel-linux/internal/provisioning"
	provDomain "github.com/nasnet-community/nasnet-panel-linux/internal/provisioning/domain"
	provRepo "github.com/nasnet-community/nasnet-panel-linux/internal/provisioning/repository"
	subDomain "github.com/nasnet-community/nasnet-panel-linux/internal/subscription/domain"
	"gorm.io/gorm"
)

const (
	vision   = "xtls-rprx-vision"
	template = "vless://{uuid}@{host}:{port}?security=reality&type=tcp"
)

type flowPanel struct {
	uc   AccountUsecase
	repo repository.AccountRepository
	db   *gorm.DB
}

func newFlowPanel(t *testing.T) *flowPanel {
	t.Helper()
	db, err := gorm.Open(sqlite.Open(filepath.Join(t.TempDir(), "panel.db")), &gorm.Config{DisableForeignKeyConstraintWhenMigrating: true})
	if err != nil {
		t.Fatal(err)
	}
	if err := db.AutoMigrate(&nodeDomain.Node{}, &nodeDomain.Inbound{}, &nodeDomain.Host{}, &subDomain.Subscription{}, &domain.Account{}, &provDomain.ProvisioningTask{}); err != nil {
		t.Fatal(err)
	}
	repo := repository.NewAccountRepository(db)
	return &flowPanel{
		uc:   NewAccountUsecase(repo, nodeRepo.NewNodeRepository(db), nil, provisioning.NewProvisioningService(provRepo.NewProvisioningRepository(db))),
		repo: repo, db: db,
	}
}

func (p *flowPanel) add(t *testing.T, row any) {
	t.Helper()
	if err := p.db.Create(row).Error; err != nil {
		t.Fatal(err)
	}
}

func (p *flowPanel) server(t *testing.T, change func(*nodeDomain.Node)) *nodeDomain.Node {
	t.Helper()
	var n int64
	p.db.Model(&nodeDomain.Node{}).Count(&n)
	node := &nodeDomain.Node{Name: "vps", UUID: string(rune('a' + n)), IP: "203.0.113.24", IsActive: true, IsOnline: true}
	p.add(t, node)
	if change != nil {
		change(node)
		if err := p.db.Save(node).Error; err != nil {
			t.Fatal(err)
		}
	}
	return node
}

func (p *flowPanel) connection(t *testing.T, node *nodeDomain.Node, flow, format string) *nodeDomain.Inbound {
	t.Helper()
	in := &nodeDomain.Inbound{
		NodeID: node.ID, Tag: "vless-in", Protocol: "vless", Port: 443, Network: "tcp", Security: "reality", LinkFormat: format,
		VLESSSettings: &nodeDomain.VLESSSettings{Flow: flow},
	}
	p.add(t, in)
	return in
}

// queued is the flow each waiting task hands to its server.
func (p *flowPanel) queued(t *testing.T) []string {
	t.Helper()
	var tasks []provDomain.ProvisioningTask
	if err := p.db.Order("id").Find(&tasks, "type = ?", provDomain.TypeAddUser).Error; err != nil {
		t.Fatal(err)
	}
	flows := []string{}
	for _, task := range tasks {
		flows = append(flows, task.UserFlow)
	}
	return flows
}

func (p *flowPanel) linkFlow(t *testing.T, id uint) string {
	t.Helper()
	link, err := p.uc.GenerateAccountLink(context.Background(), id)
	if err != nil {
		t.Fatal(err)
	}
	u, err := url.Parse(link)
	if err != nil {
		t.Fatal(err)
	}
	return u.Query().Get("flow")
}

// Xray turns a person away whose link and server disagree about the flow, so
// whoever adds them, both get the connection's.
func TestTheServerIsToldTheFlowOfTheLink(t *testing.T) {
	for _, c := range []struct{ name, flow, format, asked, want string }{
		{"made by the wizard", vision, "", "", vision},
		{"a template with it", "", template + "&flow=" + vision + "#{name}", "", vision},
		{"a template without it", vision, template, vision, ""},
		{"a connection without it", "", "", vision, ""},
	} {
		p := newFlowPanel(t)
		in := p.connection(t, p.server(t, nil), c.flow, c.format)
		if err := p.uc.CreateAccountForSubscription(context.Background(), in.ID, "manual_1", "0e4bd1a9-3c0c-4f5a-9d55-0a1c1b3f7f10", c.asked, "none", 7, 0); err != nil {
			t.Fatal(err)
		}
		acc, err := p.repo.FindByEmailAndInbound(context.Background(), "manual_1", in.ID)
		if err != nil {
			t.Fatal(err)
		}
		if got := p.queued(t); len(got) != 1 || got[0] != c.want || acc.Flow != c.want || p.linkFlow(t, acc.ID) != c.want {
			t.Errorf("%s: the server gets %q, saved %q, the link has %q, want %q", c.name, got, acc.Flow, p.linkFlow(t, acc.ID), c.want)
		}
	}
}

// Turning the flow of a connection on or off reaches people who were there before.
func TestAPausedPersonComesBackWithTheFlowOfToday(t *testing.T) {
	p := newFlowPanel(t)
	in := p.connection(t, p.server(t, nil), "", "")
	sub := uint(7)
	p.add(t, &domain.Account{InboundID: in.ID, Email: "manual_1", UUID: "u", SubscriptionID: &sub, Status: domain.AccountStatusDisabled})
	in.VLESSSettings.Flow = vision
	if err := p.db.Save(in).Error; err != nil {
		t.Fatal(err)
	}
	if err := p.uc.EnableAccountsBySubscription(context.Background(), sub); err != nil {
		t.Fatal(err)
	}
	if got := p.queued(t); len(got) != 1 || got[0] != vision {
		t.Fatalf("the server gets %q", got)
	}
}

// An account without a subscription may have a flow of its own.
func TestAnAccountOfItsOwnKeepsItsFlow(t *testing.T) {
	for _, c := range []struct{ asked, connection, want string }{
		{vision, "", vision}, {"", vision, vision}, {"", "", ""},
	} {
		p := newFlowPanel(t)
		in := p.connection(t, p.server(t, nil), c.connection, "")
		id, _, err := p.uc.CreateAccountManual(context.Background(), in.ID, "friend", "u", c.asked, "none")
		if err != nil {
			t.Fatal(err)
		}
		if got := p.queued(t); len(got) != 1 || got[0] != c.want || p.linkFlow(t, id) != c.want {
			t.Errorf("%+v: the server gets %q, the link has %q", c, got, p.linkFlow(t, id))
		}
	}
}
