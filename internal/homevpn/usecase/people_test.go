package usecase

import (
	"errors"
	"slices"
	"strings"
	"testing"
	"time"

	accountDomain "github.com/nasnet-community/nasnet-panel-linux/internal/account/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/homevpn/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/homevpn/homevpntest"
	subDomain "github.com/nasnet-community/nasnet-panel-linux/internal/subscription/domain"
)

// office puts somebody from Advanced on the connection.
func (w *world) office(p *panel) (sub, account uint) {
	in := p.now().Server.InboundID
	w.mu.Lock()
	defer w.mu.Unlock()
	w.people[900] = &subDomain.Subscription{ID: 900, Label: "Office", Status: subDomain.SubscriptionStatusActive}
	return 900, w.join(900, in)
}

func TestPeople(t *testing.T) {
	for _, way := range bothWays {
		w, p := setUp(t, way)
		ctx := t.Context()
		reza, err := p.AddPerson(ctx, domain.PersonRequest{Name: "  Reza\n "})
		if err != nil || reza.Name != "Reza" || !reza.On || !strings.HasPrefix(reza.Link.Link, "vless://") || reza.Port != 443 {
			t.Fatalf("%s: %+v %v", way, reza, err)
		}
		if !strings.HasSuffix(reza.Link.Link, "#NasNet%20Home") {
			t.Errorf("a phone's app calls it %s", reza.Link.Link)
		}
		if link, err := p.PersonLink(ctx, reza.SubscriptionID); err != nil || link != reza.Link {
			t.Errorf("%s: another code: %+v %v", way, link, err)
		}
		office, account := w.office(p)

		// Made here: the person as a whole. From Advanced: only this connection.
		for id, off := range map[uint]func() bool{
			reza.SubscriptionID: func() bool {
				return w.people[reza.SubscriptionID].Status == subDomain.SubscriptionStatusPaused
			},
			office: func() bool {
				return w.people[office].Status == subDomain.SubscriptionStatusActive && w.accounts[account].Status == accountDomain.AccountStatusDisabled
			},
		} {
			if got, err := p.TurnPerson(ctx, id, false); err != nil || got.On || !off() {
				t.Errorf("%s: person %d off: %+v %v", way, id, got, err)
			}
			if got, err := p.TurnPerson(ctx, id, true); err != nil || !got.On {
				t.Errorf("%s: person %d on: %+v %v", way, id, got, err)
			}
			if err := p.RemovePerson(ctx, id); err != nil {
				t.Errorf("%s: person %d: %v", way, id, err)
			}
		}
		if w.people[office] == nil || w.accounts[account] != nil || w.people[reza.SubscriptionID] != nil {
			t.Errorf("%s: the wrong one is gone", way)
		}
		_, err1 := p.PersonLink(ctx, office)
		_, err2 := p.TurnPerson(ctx, office, false)
		_, err3 := p.First(ctx, 901)
		for i, err := range []error{err1, err2, p.RemovePerson(ctx, office), err3} {
			if !errors.Is(err, domain.ErrNoSuchPerson) {
				t.Errorf("%s: %d: nobody by that number: %v", way, i, err)
			}
		}
		if v, err := p.View(ctx); err != nil || len(v.People) != 1 || v.People[0].Name != "Sara" {
			t.Errorf("%s: %+v %v", way, v.People, err)
		}
	}
}

func TestAddPersonGoesWrong(t *testing.T) {
	w, p := setUp(t, domain.WayPublicIP)
	var no *Refused
	if _, err := p.AddPerson(t.Context(), domain.PersonRequest{Name: " \t"}); !errors.As(err, &no) || no.Verdicts[0].Message != domain.SayNoPerson {
		t.Errorf("no name: %v", err)
	}
	p.until("the start is over", func() bool { p.mu.Lock(); defer p.mu.Unlock(); return p.turn == nil })
	w.fail("save", errors.New("disk I/O error"))
	if _, err := p.AddPerson(t.Context(), domain.PersonRequest{Name: "Reza"}); err == nil {
		t.Error("nobody knows that Reza was made here")
	}
	w.sound(domain.WayPublicIP, "Sara")

	p = newWorld(t).boot().start()
	_, err1 := p.AddPerson(t.Context(), domain.PersonRequest{Name: "Reza"})
	_, err2 := p.PersonLink(t.Context(), 7)
	_, err3 := p.TurnPerson(t.Context(), 7, true)
	for i, err := range []error{err1, err2, err3, p.RemovePerson(t.Context(), 7)} {
		if !errors.Is(err, domain.ErrNotSetUp) {
			t.Errorf("%d: nothing is set up: %v", i, err)
		}
	}
}

func TestWhatPeopleUse(t *testing.T) {
	w, p := setUp(t, domain.WayPublicIP)
	id := p.now().Made[0]
	used := func(bytes int64, later time.Duration) domain.Person {
		w.mu.Lock()
		w.now = w.now.Add(later)
		w.people[id].LifetimeDataUsed = bytes
		w.mu.Unlock()
		v, err := p.View(t.Context())
		if err != nil || len(v.People) != 1 {
			t.Fatalf("%+v %v", v, err)
		}
		return v.People[0]
	}
	w.today[id] = 5 << 20
	if got := used(1000, 0); got.Online || got.BitsPerSecond != 0 || got.UsedToday != 5<<20 {
		t.Errorf("%+v", got)
	}
	for _, a := range w.accounts {
		w.online[a.Email] = true
	}
	if got := used(1000+10*125, 10*time.Second); !got.Online || got.BitsPerSecond != 1000 {
		t.Errorf("%+v", got)
	}
	if got := used(1000+10*125, 30*time.Second); got.BitsPerSecond != 1000 {
		t.Errorf("between two counts: %d", got.BitsPerSecond)
	}
	if got := used(1000+10*125, 2*time.Minute); got.BitsPerSecond != 0 {
		t.Errorf("nothing for minutes: %d", got.BitsPerSecond)
	}
	if got := used(0, time.Second); got.BitsPerSecond != 0 {
		t.Errorf("counters started again: %d", got.BitsPerSecond)
	}
}

// A code with an old address is over once the new one was shown.
func TestTheNewCodeWasShown(t *testing.T) {
	w, p := family(t, domain.WayPublicIP)
	if err := w.Home.MoveTo(t.Context(), netipMust("203.0.113.99")); err != nil {
		t.Fatal(err)
	}
	v, err := p.View(t.Context())
	if err != nil || v.AddressChanged == nil || v.Health != domain.AddressChanged {
		t.Fatalf("%+v %v", v, err)
	}
	for i, one := range v.People {
		if !one.NeedsNewCode {
			t.Errorf("%s knows nothing of it", one.Name)
		}
		link, err := p.PersonLink(t.Context(), one.SubscriptionID)
		if err != nil || link.Host != "203.0.113.99" {
			t.Errorf("%+v %v", link, err)
		}
		after, err := p.View(t.Context())
		if err != nil || (after.AddressChanged == nil) != (i == len(v.People)-1) {
			t.Errorf("after %d of %d codes: %+v %v", i+1, len(v.People), after.AddressChanged, err)
		}
	}
	if got := slices.Collect(func(yield func(string) bool) {
		for _, a := range w.audits {
			if a.Action == string(auditPersonLink) && !yield(a.NewValues) {
				return
			}
		}
	}); len(got) != 2 || strings.Contains(strings.Join(got, ""), "vless") {
		t.Errorf("audit: %q", got)
	}
	if homevpntest.OutsideAddr.String() == p.now().Server.Home {
		t.Error("still the old address")
	}
}
