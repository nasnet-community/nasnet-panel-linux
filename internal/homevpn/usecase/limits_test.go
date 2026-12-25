package usecase

import (
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/nasnet-community/nasnet-panel-linux/internal/homevpn/domain"
	subDomain "github.com/nasnet-community/nasnet-panel-linux/internal/subscription/domain"
)

const gb = int64(1) << 30

func to[T any](v T) *T { return &v }

func (p *panel) person(t *testing.T, id uint) domain.Person {
	t.Helper()
	v, err := p.View(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	for _, who := range v.People {
		if who.SubscriptionID == id {
			return who
		}
	}
	t.Fatalf("nobody with the number %d", id)
	return domain.Person{}
}

func (p *panel) changed(t *testing.T, id uint, c domain.PersonChange) domain.Person {
	t.Helper()
	got, err := p.ChangePerson(t.Context(), id, c)
	if err != nil {
		t.Fatal(err)
	}
	return got
}

func (w *world) count(call string) (n int) {
	for _, c := range w.history() {
		if c == call || strings.HasPrefix(c, call+" ") {
			n++
		}
	}
	return n
}

func says(err error, say string) bool {
	var no *Refused
	return errors.As(err, &no) && no.Verdicts[0].Message == say
}

func TestALimitIsReached(t *testing.T) {
	w, p := setUp(t, domain.WayPublicIP)
	ends := time.Now().Add(240 * time.Hour).UTC().Truncate(time.Second)
	reza, err := p.AddPerson(t.Context(), domain.PersonRequest{Name: "Reza", Limit: 10 * gb, EndsAt: &ends})
	if err != nil || reza.Limit != 10*gb || reza.EndsAt == nil || !reza.EndsAt.Equal(ends) || reza.Stopped != "" || reza.Shared {
		t.Fatalf("%+v %v", reza, err)
	}
	id := reza.SubscriptionID
	w.people[id].DataUsed = 10 * gb
	p.stopWhoIsDone(t.Context())
	if got := p.person(t, id); !got.On || got.Stopped != domain.StoppedByLimit || got.Used != 10*gb {
		t.Errorf("%+v", got)
	}
	// Nothing moves the switch but a click, and it can't let them in now.
	if got, err := p.TurnPerson(t.Context(), id, false); err != nil || got.On || got.Stopped != domain.StoppedByLimit {
		t.Errorf("%+v %v", got, err)
	}
	if _, err := p.TurnPerson(t.Context(), id, true); !says(err, domain.SayLimitFirst) {
		t.Errorf("%v", err)
	}
	if got := p.changed(t, id, domain.PersonChange{Limit: to(20 * gb)}); got.On || got.Stopped != "" {
		t.Errorf("a higher limit is no switch: %+v", got)
	}
	if got, err := p.TurnPerson(t.Context(), id, true); err != nil || !got.On {
		t.Errorf("%+v %v", got, err)
	}
	if got := p.changed(t, id, domain.PersonChange{Limit: to(5 * gb)}); got.Stopped != domain.StoppedByLimit || w.people[id].Status != subDomain.SubscriptionStatusTrafficExhausted {
		t.Errorf("a limit below what is used stops at once: %+v", got)
	}
	if got := p.changed(t, id, domain.PersonChange{ResetUsed: true}); got.Stopped != "" || got.Used != 0 || got.Limit != 5*gb || w.people[id].Status != subDomain.SubscriptionStatusActive {
		t.Errorf("a reset lets them in again: %+v", got)
	}
	if got := p.changed(t, id, domain.PersonChange{Name: to(" Reza 2 "), Limit: to(int64(0)), NoEnd: true}); got.Name != "Reza 2" || got.Limit != 0 || got.EndsAt != nil {
		t.Errorf("%+v", got)
	}
}

func TestTheLastDayIsOver(t *testing.T) {
	w, p := setUp(t, domain.WayVPS)
	id := p.now().Made[0]
	w.people[id].EndDate = to(time.Now().Add(-time.Minute))
	p.stopWhoIsDone(t.Context())
	if got := p.person(t, id); !got.On || got.Stopped != domain.StoppedByEnd {
		t.Errorf("%+v", got)
	}
	// A name can change without the old day being refused.
	if got := p.changed(t, id, domain.PersonChange{Name: to("Sara S")}); got.Name != "Sara S" || got.Stopped != domain.StoppedByEnd {
		t.Errorf("%+v", got)
	}
	if got := p.changed(t, id, domain.PersonChange{EndsAt: to(time.Now().Add(time.Hour))}); got.Stopped != "" || w.people[id].Status != subDomain.SubscriptionStatusActive {
		t.Errorf("%+v", got)
	}
}

func TestLimitsThatAreNone(t *testing.T) {
	_, p := setUp(t, domain.WayPublicIP)
	id := p.now().Made[0]
	past := p.d.Now().Add(-time.Second)
	for say, c := range map[string]domain.PersonChange{
		domain.SayNoPerson:  {Name: to(" ")},
		domain.SayBadLimit:  {Limit: to(int64(-1))},
		domain.SayDayPassed: {EndsAt: &past},
	} {
		if _, err := p.ChangePerson(t.Context(), id, c); !says(err, say) {
			t.Errorf("%s: %v", say, err)
		}
	}
	if _, err := p.AddPerson(t.Context(), domain.PersonRequest{Name: "Reza", Limit: domain.MaxLimit + 1}); !says(err, domain.SayBadLimit) {
		t.Errorf("%v", err)
	}
	if _, err := p.ChangePerson(t.Context(), 901, domain.PersonChange{ResetUsed: true}); !errors.Is(err, domain.ErrNoSuchPerson) {
		t.Errorf("%v", err)
	}
}

func TestNewLink(t *testing.T) {
	w, p := setUp(t, domain.WayPublicIP)
	id := p.now().Made[0]
	old, err := p.PersonLink(t.Context(), id)
	if err != nil {
		t.Fatal(err)
	}
	next, err := p.NewLink(t.Context(), id)
	if err != nil || next.Link == old.Link || next.Host != old.Host || next.Port != old.Port {
		t.Fatalf("%+v %v", next, err)
	}
	if shown, err := p.PersonLink(t.Context(), id); err != nil || shown != next {
		t.Errorf("another one is shown: %+v %v", shown, err)
	}
	if _, err := p.TurnPerson(t.Context(), id, false); err != nil {
		t.Fatal(err)
	}
	if _, err := p.NewLink(t.Context(), id); !says(err, domain.SayTurnOn) {
		t.Errorf("%v", err)
	}
	if n := w.count("RegenerateUUID"); n != 1 {
		t.Errorf("%d new accounts", n)
	}
}

// Xray lets a connection run on when its owner is taken out.
func TestOpenConnectionsEndWithTheLimit(t *testing.T) {
	w, p := setUp(t, domain.WayPublicIP)
	id, sv := p.now().Made[0], *p.now().Server
	look := func(moved int64, want int, what string) {
		t.Helper()
		w.mu.Lock()
		w.people[id].DataUsed, w.people[id].LifetimeDataUsed = moved, moved
		w.mu.Unlock()
		p.stopWhoIsDone(t.Context())
		p.findLeavers(t.Context(), sv)
		if p.anyLeft() {
			w.later(p.waits.every + 3*time.Second)
			p.cutOpen(t.Context(), sv)
		}
		if n := w.count("RestartXray"); n != want {
			t.Errorf("%s: %d restarts, want %d", what, n, want)
		}
		w.later(10 * time.Second)
	}
	for _, a := range w.accounts {
		w.online[a.Email] = true
	}
	p.changed(t, id, domain.PersonChange{Limit: to(gb)})
	look(gb-1, 0, "not there yet")
	look(gb+5, 1, "reached while connected")
	look(gb+5, 1, "still in the list of who is online")
	look(gb+7, 1, "the last traffic is counted late")
	w.later(countedLate)
	look(gb+7, 1, "nothing moves any more")
	look(gb+9, 2, "something still runs")
	p.changed(t, id, domain.PersonChange{Limit: to(2 * gb)})
	look(2*gb, 3, "let in again, and at the limit again before anybody looked")
	w.later(countedLate)
	w.mu.Lock()
	w.pushStarts = true
	w.mu.Unlock()
	look(2*gb+3, 3, "the config alone did it")
	w.later(countedLate)
	w.mu.Lock()
	w.xrayStopped = true
	w.mu.Unlock()
	look(2*gb+6, 3, "somebody stopped Xray by hand")
	if p.anyLeft() {
		t.Error("somebody is still in line")
	}
}

// Somebody who was let in a moment ago is in no config yet, so sending the next
// one ends nothing.
func TestWhoIsTakenOutHasNothingOpen(t *testing.T) {
	for what, do := range map[string]func(p *panel, id uint) error{
		"switched off": func(p *panel, id uint) error { _, err := p.TurnPerson(t.Context(), id, false); return err },
		"removed":      func(p *panel, id uint) error { return p.RemovePerson(t.Context(), id) },
		"a new link":   func(p *panel, id uint) error { _, err := p.NewLink(t.Context(), id); return err },
		"a limit below what is used": func(p *panel, id uint) error {
			_, err := p.ChangePerson(t.Context(), id, domain.PersonChange{Limit: to(gb)})
			return err
		},
	} {
		for _, way := range []domain.Way{domain.WayPublicIP, domain.WayVPS} {
			for _, starts := range []bool{false, true} {
				w, p := setUp(t, way)
				w.later(time.Hour)
				id, sv := p.now().Made[0], *p.now().Server
				w.mu.Lock()
				w.people[id].DataUsed = 2 * gb
				w.mu.Unlock()
				if err := do(p, id); err != nil {
					t.Fatalf("%s: %v", what, err)
				}
				w.mu.Lock()
				w.pushStarts = starts
				w.mu.Unlock()
				w.later(3 * time.Second)
				w.fail("PushConfigViaAgent", errors.New("no answer"))
				p.cutOpen(t.Context(), sv)
				if n := w.count("RestartXray"); n != 0 || !p.anyLeft() {
					t.Errorf("%s, %s: the config didn't get there: %d restarts, still in line %v", what, way, n, p.anyLeft())
				}
				p.cutOpen(t.Context(), sv)
				want := 1
				if starts {
					want = 0
				}
				if n := w.count("RestartXray"); n != want || p.anyLeft() {
					t.Errorf("%s, %s, the config restarts it %v: %d restarts, want %d", what, way, starts, n, want)
				}
			}
		}
	}
}

// The page Subscriptions tells nobody here what it does.
func TestWhoIsTakenOutUnderSubscriptions(t *testing.T) {
	for what, c := range map[string]struct {
		do   func(w *world, p *panel, id uint) error
		want int
	}{
		"deleted": {func(_ *world, p *panel, id uint) error { return p.d.Switches.DeleteSubscription(t.Context(), id) }, 1},
		"a new UUID": {func(_ *world, p *panel, id uint) error {
			_, err := p.d.Subs.RegenerateUUID(t.Context(), id)
			return err
		}, 1},
		"the account is off": {func(_ *world, p *panel, id uint) error {
			m, err := p.member(t.Context(), *p.now().Server, id)
			return errors.Join(err, p.d.Accounts.DisableAccount(t.Context(), m.account.ID))
		}, 1},
		"a new link here": {func(_ *world, p *panel, id uint) error { _, err := p.NewLink(t.Context(), id); return err }, 1},
		"let in here and deleted before the next look": {func(w *world, p *panel, id uint) error {
			if _, err := p.TurnPerson(t.Context(), id, false); err != nil {
				return err
			}
			p.cutOpen(t.Context(), *p.now().Server)
			p.findLeavers(t.Context(), *p.now().Server)
			w.later(time.Hour)
			_, err := p.TurnPerson(t.Context(), id, true)
			return errors.Join(err, p.d.Switches.DeleteSubscription(t.Context(), id))
		}, 2},
		"let in there and deleted before the next look": {func(w *world, p *panel, id uint) error {
			err := p.d.Switches.PauseSubscription(t.Context(), id)
			p.findLeavers(t.Context(), *p.now().Server)
			w.mu.Lock()
			for _, a := range w.accounts {
				w.online[a.Email] = true
			}
			w.mu.Unlock()
			return errors.Join(err, p.d.Switches.ResumeSubscription(t.Context(), id), p.d.Switches.DeleteSubscription(t.Context(), id))
		}, 1},
		"deleted while paused": {func(_ *world, p *panel, id uint) error {
			err := p.d.Switches.PauseSubscription(t.Context(), id)
			p.findLeavers(t.Context(), *p.now().Server)
			return errors.Join(err, p.d.Switches.DeleteSubscription(t.Context(), id))
		}, 0},
		"paused while away": {func(_ *world, p *panel, id uint) error { return p.d.Switches.PauseSubscription(t.Context(), id) }, 0},
		"nothing":           {func(*world, *panel, uint) error { return nil }, 0},
	} {
		w, p := setUp(t, domain.WayPublicIP)
		id, sv := p.now().Made[0], *p.now().Server
		p.findLeavers(t.Context(), sv)
		if err := c.do(w, p, id); err != nil {
			t.Fatalf("%s: %v", what, err)
		}
		for range 3 {
			p.findLeavers(t.Context(), sv)
			if p.anyLeft() {
				p.cutOpen(t.Context(), sv)
			}
			w.later(10 * time.Second)
		}
		if n := w.count("RestartXray"); n != c.want || p.anyLeft() {
			t.Errorf("%s: %d restarts, want %d", what, n, c.want)
		}
	}
}

// Let in there and deleted right after, with a connection that shows only later.
func TestWhoIsOnlineComesInLate(t *testing.T) {
	remove := func(p *panel, id uint) error { return p.d.Switches.DeleteSubscription(t.Context(), id) }
	newUUID := func(p *panel, id uint) error { _, err := p.d.Subs.RegenerateUUID(t.Context(), id); return err }
	for what, c := range map[string]struct {
		do       func(p *panel, id uint) error
		cut      bool // was cut off a moment before
		shows    time.Duration
		restarts int
	}{
		"deleted":                      {remove, false, 10 * time.Second, 1},
		"a new UUID":                   {newUUID, false, 10 * time.Second, 1},
		"deleted, cut a moment before": {remove, true, 40 * time.Second, 1},
		"still counted after the cut":  {remove, true, 10 * time.Second, 0},
		"nothing open":                 {newUUID, false, 2 * time.Minute, 0},
	} {
		w, p := setUp(t, domain.WayPublicIP)
		id, sv := p.now().Made[0], *p.now().Server
		m, err := p.member(t.Context(), sv, id)
		p.findLeavers(t.Context(), sv)
		if c.cut {
			_, off := p.TurnPerson(t.Context(), id, false)
			err = errors.Join(err, off)
			p.cutOpen(t.Context(), sv)
		} else {
			err = errors.Join(err, p.d.Switches.PauseSubscription(t.Context(), id))
		}
		p.findLeavers(t.Context(), sv)
		before := w.count("RestartXray")
		if err := errors.Join(err, p.d.Switches.ResumeSubscription(t.Context(), id), c.do(p, id)); err != nil {
			t.Fatalf("%s: %v", what, err)
		}
		for at := time.Duration(0); at < 3*time.Minute; at += 5 * time.Second {
			w.mu.Lock()
			w.online[m.account.Email] = at >= c.shows && at < c.shows+10*time.Second
			w.mu.Unlock()
			if p.findLeavers(t.Context(), sv); p.anyLeft() {
				p.cutOpen(t.Context(), sv)
			}
			w.later(5 * time.Second)
		}
		if n := w.count("RestartXray") - before; n != c.restarts || p.anyLeft() {
			t.Errorf("%s: %d restarts, want %d", what, n, c.restarts)
		}
	}
}

// Another way in has other accounts, and nobody left.
func TestAnotherConnectionIsNobodyLeaving(t *testing.T) {
	_, p := setUp(t, domain.WayPublicIP)
	sv := *p.now().Server
	p.findLeavers(t.Context(), sv)
	sv.InboundID += 100
	if p.findLeavers(t.Context(), sv); p.anyLeft() {
		t.Error("everybody is in line")
	}
}

// Somebody else is added right after the click, and that has Xray start again.
func TestOneStartIsEnough(t *testing.T) {
	w, p := setUp(t, domain.WayPublicIP)
	id, sv := p.now().Made[0], *p.now().Server
	if _, err := p.TurnPerson(t.Context(), id, false); err != nil {
		t.Fatal(err)
	}
	w.mu.Lock()
	w.startXray()
	w.mu.Unlock()
	if p.cutOpen(t.Context(), sv); w.count("RestartXray") != 0 || p.anyLeft() {
		t.Error("started twice within a second")
	}
}

func TestTheClickItselfHasXrayStartAgain(t *testing.T) {
	w := newWorld(t)
	p := w.boot()
	p.waits.leave = 20 * time.Millisecond
	p.start()
	if _, err := p.SetUp(t.Context(), p.request(domain.WayPublicIP)); err != nil {
		t.Fatal(err)
	}
	p.wait()
	p.looked()
	var ids []uint
	for _, name := range []string{"Reza", "Omid"} {
		who, err := p.AddPerson(t.Context(), domain.PersonRequest{Name: name})
		if err != nil {
			t.Fatal(err)
		}
		ids = append(ids, who.SubscriptionID)
	}
	for _, id := range ids {
		if _, err := p.TurnPerson(t.Context(), id, false); err != nil {
			t.Fatal(err)
		}
	}
	p.until("Xray starts again", func() bool { return w.count("RestartXray") > 0 && !p.anyLeft() })
	if n := w.count("RestartXray"); n != 1 {
		t.Errorf("%d restarts for two clicks", n)
	}
	// Nobody who was out already has anything open.
	if err := p.RemovePerson(t.Context(), ids[0]); err != nil || p.anyLeft() {
		t.Errorf("in line for nothing: %v", err)
	}
}
