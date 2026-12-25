package http

import (
	"context"

	"github.com/nasnet-community/nasnet-panel-linux/internal/homevpn/domain"
	networkDomain "github.com/nasnet-community/nasnet-panel-linux/internal/network/domain"
	setupDomain "github.com/nasnet-community/nasnet-panel-linux/internal/setup/domain"
)

// notBuilt is a service whose job is missing.
type notBuilt struct{}

func (notBuilt) View(context.Context) (domain.View, error) {
	return domain.View{State: domain.NotSetUp, People: []domain.Person{}}, nil
}

func (notBuilt) Run(context.Context) (domain.Run, error) {
	return domain.NewRun("", "", domain.PhaseIdle), nil
}

func (notBuilt) Check(context.Context) (domain.Check, error) {
	return domain.Check{State: domain.WorkIdle}, nil
}

func (notBuilt) StopCheck(context.Context) error { return nil }

func (notBuilt) ForgetLeft(context.Context) error { return nil }

func (notBuilt) Sites(context.Context) (domain.SiteSearch, error) {
	return domain.SiteSearch{State: domain.WorkIdle, Found: []domain.FoundSite{}}, nil
}

func (notBuilt) StartCheck(context.Context, domain.CheckRequest, networkDomain.Caller) (domain.CheckStarted, error) {
	return domain.CheckStarted{}, domain.ErrNotReady
}

func (notBuilt) SetUp(context.Context, domain.Request) (domain.Run, error) {
	return domain.Run{}, domain.ErrNotReady
}

func (notBuilt) Retry(context.Context, string, domain.Login) (domain.Run, error) {
	return domain.Run{}, domain.ErrNotReady
}

func (notBuilt) LeaveRun(context.Context) error { return nil }

func (notBuilt) TurnOn(context.Context, bool) (domain.View, error) {
	return domain.View{}, domain.ErrNotReady
}

func (notBuilt) SetHost(context.Context, string) (domain.View, []networkDomain.Verdict, error) {
	return domain.View{}, nil, domain.ErrNotReady
}

func (notBuilt) SearchSites(context.Context) error { return domain.ErrNotReady }

func (notBuilt) SetSite(context.Context, string) (domain.View, error) {
	return domain.View{}, domain.ErrNotReady
}

func (notBuilt) AddPerson(context.Context, domain.PersonRequest) (domain.NewPerson, error) {
	return domain.NewPerson{}, domain.ErrNotReady
}

func (notBuilt) ChangePerson(context.Context, uint, domain.PersonChange) (domain.Person, error) {
	return domain.Person{}, domain.ErrNoSuchPerson
}

func (notBuilt) NewLink(context.Context, uint) (domain.Link, error) {
	return domain.Link{}, domain.ErrNoSuchPerson
}

func (notBuilt) PersonLink(context.Context, uint) (domain.Link, error) {
	return domain.Link{}, domain.ErrNoSuchPerson
}

func (notBuilt) TurnPerson(context.Context, uint, bool) (domain.Person, error) {
	return domain.Person{}, domain.ErrNoSuchPerson
}

func (notBuilt) RemovePerson(context.Context, uint) error { return domain.ErrNoSuchPerson }

func (notBuilt) First(context.Context, uint) (setupDomain.FirstPhone, error) {
	return setupDomain.FirstPhone{}, domain.ErrNoSuchPerson
}

func (notBuilt) Remove(context.Context, domain.OnVPS) (domain.Removed, error) {
	return domain.Removed{}, domain.ErrNotSetUp
}

func (notBuilt) SetPanelAccess(context.Context, bool, bool, networkDomain.Caller) (domain.PanelAccess, error) {
	return domain.PanelAccess{}, domain.ErrNotReady
}
