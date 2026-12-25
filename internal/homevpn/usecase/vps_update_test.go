package usecase

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/nasnet-community/nasnet-panel-linux/internal/homevpn/domain"
	nodeUC "github.com/nasnet-community/nasnet-panel-linux/internal/node/usecase"
)

var (
	newXray  = domain.VPSUpdate{Part: domain.PartXray, From: "26.11.9", To: "26.12.1"}
	newAgent = domain.VPSUpdate{Part: domain.PartAgent, From: "v1.5.0", To: "v1.6.0", Build: "b1"}
	wentBack = fmt.Errorf("%w: no tunnel", domain.ErrWentBack)
)

// behind is a panel that ships newer builds than its VPS has.
func behind(t *testing.T, newer ...domain.VPSUpdate) (*world, *panel) {
	t.Helper()
	w, p := setUp(t, domain.WayVPS)
	w.VPS.Newer = newer
	return w, p
}

func (w *world) sent() (out []string) {
	for _, c := range w.List() {
		if what, ok := strings.CutPrefix(c, "UpdateVPS "); ok {
			out = append(out, what)
		}
	}
	return out
}

func (w *world) updatesNoted() (out []string) {
	w.mu.Lock()
	defer w.mu.Unlock()
	for _, a := range w.audits {
		if a.Action == string(auditUpdate) {
			out = append(out, a.Source+" "+a.ActorName+" "+a.NewValues)
		}
	}
	return out
}

func TestTheVPSFollowsThePanel(t *testing.T) {
	w, p := behind(t, newXray, newAgent)
	sv := p.now().Server
	if wait := p.updateVPS(t.Context()); wait != lookWorking {
		t.Errorf("looks again in %s", wait)
	}
	want := []string{fmt.Sprintf("%d %d xray 26.12.1", sv.NodeID, sv.TunnelID), fmt.Sprintf("%d %d agent v1.6.0", sv.NodeID, sv.TunnelID)}
	if got := w.sent(); !slices.Equal(got, want) {
		t.Errorf("sent %q, want %q", got, want)
	}
	noted := []string{
		`system  {"from":"26.11.9","part":"xray","result":"updated","to":"26.12.1"}`,
		`system  {"from":"v1.5.0","part":"agent","result":"updated","to":"v1.6.0"}`,
	}
	if got := w.updatesNoted(); !slices.Equal(got, noted) {
		t.Errorf("noted %q", got)
	}
	// A VPS that has everything is only asked.
	p.updateVPS(t.Context())
	if len(w.sent()) != 2 || p.now().Server.VPS.Tried != nil {
		t.Errorf("sent %q, noted %+v", w.sent(), p.now().Server.VPS.Tried)
	}
	w.sound(domain.WayVPS, "Sara")
}

// The version somebody picked for this router counts, not the shipped one.
func TestTheVPSGetsTheRoutersXray(t *testing.T) {
	w, p := behind(t)
	w.mu.Lock()
	w.picked = "26.12.5"
	w.mu.Unlock()
	p.updateVPS(t.Context())
	if want := fmt.Sprintf("NewerForVPS %d 26.12.5", p.now().Server.NodeID); !w.did(want) {
		t.Errorf("did %q", w.List())
	}
}

func TestTheVPSIsUpdatedAfterAStart(t *testing.T) {
	w, p := setUp(t, domain.WayVPS)
	p.stop()
	line := w.Home.Line
	w.Home.SetLine(domain.LineStatus{InterfaceID: 3})
	w.VPS.Newer = []domain.VPSUpdate{newXray, newAgent}
	p = w.boot()
	p.waits.look = time.Millisecond
	p.start()
	time.Sleep(20 * time.Millisecond)
	if w.did("NewerForVPS") {
		t.Error("asked without the line")
	}
	w.Home.SetLine(line)
	p.until("the VPS has both", func() bool { return len(w.updatesNoted()) == 2 })
	time.Sleep(20 * time.Millisecond)
	asked := 0
	for _, c := range w.List() {
		if strings.HasPrefix(c, "NewerForVPS") {
			asked++
		}
	}
	if asked != 1 || len(w.sent()) != 2 {
		t.Errorf("asked %d times, sent %q", asked, w.sent())
	}
}

func TestAFailedUpdateWaits(t *testing.T) {
	w, p := behind(t, newXray)
	for n, pause := range []time.Duration{lookBroken, 2 * lookBroken, 4 * lookBroken} {
		w.Parts.Fail("UpdateVPS", errors.New("the line broke"))
		if wait := p.updateVPS(t.Context()); wait != lookBroken || len(w.sent()) != n+1 {
			t.Fatalf("try %d: again in %s, sent %q", n+1, wait, w.sent())
		}
		w.later(pause - time.Second)
		// A restart doesn't make it impatient.
		p.stop()
		p = w.boot().start()
		p.looked()
		if wait := p.updateVPS(t.Context()); wait != lookBroken || len(w.sent()) != n+1 {
			t.Fatalf("after try %d: again in %s, sent %q", n+1, wait, w.sent())
		}
		w.later(time.Second)
	}
	if got := w.updatesNoted(); got != nil {
		t.Errorf("noted %q", got)
	}
	if p.updateVPS(t.Context()); len(w.VPS.Newer) != 0 || p.now().Server.VPS.Tried != nil {
		t.Errorf("left %+v, noted %+v", w.VPS.Newer, p.now().Server.VPS.Tried)
	}
	if got := (tried{Times: 1000}).next().Sub(time.Time{}); got <= lookWorking || got > 24*time.Hour {
		t.Errorf("the longest pause is %s", got)
	}
}

// A build that cut people off is over. The next one isn't.
func TestAVersionThatWentBack(t *testing.T) {
	w, p := behind(t, newXray, newAgent)
	w.Parts.Fail("UpdateVPS", wentBack)
	p.updateVPS(t.Context())
	if got := w.updatesNoted(); len(got) != 1 || !strings.Contains(got[0], `"result":"went_back"`) {
		t.Errorf("noted %q", got)
	}
	for range 3 {
		w.later(48 * time.Hour)
		p.updateVPS(t.Context())
	}
	if got := w.sent(); len(got) != 2 || !strings.HasSuffix(got[1], "agent v1.6.0") {
		t.Fatalf("sent %q", got)
	}
	next := newXray
	next.To = "26.12.8"
	w.VPS.Newer = []domain.VPSUpdate{next}
	p.updateVPS(t.Context())
	if got := w.sent(); len(got) != 3 || !strings.HasSuffix(got[2], "xray 26.12.8") {
		t.Errorf("sent %q", got)
	}
	// Two builds can share a version.
	w.Parts.Fail("UpdateVPS", wentBack)
	w.VPS.Newer = []domain.VPSUpdate{newAgent}
	p.updateVPS(t.Context())
	again := newAgent
	again.Build = "b2"
	w.VPS.Newer = []domain.VPSUpdate{again}
	if p.updateVPS(t.Context()); len(w.sent()) != 5 {
		t.Errorf("sent %q", w.sent())
	}
}

// Without the home internet line nobody can come back, whatever the VPS runs.
func TestTheLineWasGoneMeanwhile(t *testing.T) {
	w, p := behind(t, newXray)
	line := w.Home.Line
	w.mu.Lock()
	w.sending = func(context.Context) error {
		w.Home.SetLine(domain.LineStatus{InterfaceID: 3})
		return wentBack
	}
	w.mu.Unlock()
	p.updateVPS(t.Context())
	w.mu.Lock()
	w.sending = nil
	w.mu.Unlock()
	w.Home.SetLine(line)
	w.later(lookBroken)
	if p.updateVPS(t.Context()); len(w.sent()) != 1 || len(w.VPS.Newer) != 0 {
		t.Errorf("sent %q", w.sent())
	}
}

func TestNoUpdateWhileSomethingElseIsOn(t *testing.T) {
	for name, first := range map[string]func(w *world, p *panel){
		"a small change": func(_ *world, p *panel) {
			end, _, err := p.claimNow()
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(end)
		},
		"a set-up": func(_ *world, p *panel) {
			p.mustSave(t.Context(), func(v *saved) { v.Job.Phase = domain.PhaseWorking })
		},
		"switched off":  func(_ *world, p *panel) { _, _ = p.TurnOn(t.Context(), false) },
		"removed":       func(_ *world, p *panel) { _, _ = p.Remove(t.Context(), domain.VPSClean) },
		"not on it yet": func(_ *world, p *panel) { p.mustSave(t.Context(), func(v *saved) { v.Server.VPS.Ready = false }) },
	} {
		w, p := behind(t, newXray)
		first(w, p)
		if wait := p.updateVPS(t.Context()); wait != 0 || w.did("NewerForVPS") || len(w.sent()) != 0 {
			t.Errorf("%s: again in %s, did %q", name, wait, w.List())
		}
	}
}

// Sending takes minutes on a slow line. A person who changes something, or a
// panel that stops, doesn't wait for it.
func TestAnUpdateGivesWay(t *testing.T) {
	for name, other := range map[string]func(p *panel) error{
		"a person is added": func(p *panel) error {
			_, err := p.AddPerson(t.Context(), domain.PersonRequest{Name: "Reza"})
			return err
		},
		"switched off":    func(p *panel) error { _, err := p.TurnOn(t.Context(), false); return err },
		"the panel stops": func(p *panel) error { p.Stop(); return nil },
	} {
		w, p := behind(t, newXray)
		started := make(chan struct{})
		w.mu.Lock()
		w.sending = func(ctx context.Context) error {
			close(started)
			select {
			case <-ctx.Done():
				return ctx.Err()
			case <-time.After(10 * time.Second):
				return errors.New("nobody stopped it")
			}
		}
		w.mu.Unlock()
		over := make(chan time.Duration, 1)
		go func() { over <- p.updateVPS(context.Background()) }()
		<-started
		if err := other(p); err != nil {
			t.Errorf("%s: %v", name, err)
		}
		if wait := <-over; wait != lookBroken {
			t.Errorf("%s: again in %s", name, wait)
		}
		if sv := p.now().Server; sv.VPS.Tried != nil || len(w.updatesNoted()) != 0 {
			t.Errorf("%s: counts as a failed try: %+v %q", name, sv.VPS.Tried, w.updatesNoted())
		}
		p.mu.Lock()
		if p.turn != nil {
			t.Errorf("%s: it still counts as under way", name)
		}
		p.mu.Unlock()
	}
}

// updated is the node service behind the Nodes page.
type updated struct {
	nodeUC.NodeUsecase
	w   *world
	err error
}

func (u updated) UpdateXrayVersion(_ context.Context, id uint, version string) error {
	_ = plug{u.w, u.w.epoch}.do(nil, "UpdateXrayVersion", id, version)
	return u.err
}

func (u updated) BulkUpdateXrayVersion(ctx context.Context, ids []uint, version string) map[uint]*nodeUC.NodeBulkActionResult {
	out := map[uint]*nodeUC.NodeBulkActionResult{}
	for _, id := range ids {
		out[id] = &nodeUC.NodeBulkActionResult{Success: u.UpdateXrayVersion(ctx, id, version) == nil}
	}
	return out
}

func (w *world) usualWay() (out []string) {
	for _, c := range w.history() {
		if strings.HasPrefix(c, "UpdateXrayVersion") {
			out = append(out, c)
		}
	}
	return out
}

func TestXrayByHandOnTheRouter(t *testing.T) {
	broke := errors.New("the line broke")
	for _, c := range []struct {
		name  string
		newer []domain.VPSUpdate
		fail  error
		first func(p *panel)
		sent  int
		err   error
	}{
		{name: "the VPS goes first", newer: []domain.VPSUpdate{newXray, newAgent}, sent: 1},
		{name: "the VPS has it", newer: []domain.VPSUpdate{newAgent}},
		{name: "people were cut off", newer: []domain.VPSUpdate{newXray}, fail: wentBack, sent: 1, err: domain.ErrWentBack},
		{name: "the VPS is out of reach", newer: []domain.VPSUpdate{newXray}, fail: broke, sent: 1},
		{name: "a set-up is under way", newer: []domain.VPSUpdate{newXray}, first: func(p *panel) {
			p.mustSave(t.Context(), func(v *saved) { v.Job.Phase = domain.PhaseWorking })
		}},
	} {
		w, p := behind(t, c.newer...)
		if c.first != nil {
			c.first(p)
		}
		if c.fail != nil {
			w.Parts.Fail("UpdateVPS", c.fail)
		}
		before := 0
		real := updated{w: w}
		var said []string
		ctx := nodeUC.WithXrayUpdateProgress(t.Context(), func(_, detail string) {
			said, before = append(said, detail), len(w.usualWay())
		})
		err := Kept(real, p.Service).UpdateXrayVersion(ctx, routerID, "26.12.1")
		if !errors.Is(err, c.err) || (err != nil) != (c.err != nil) || len(w.sent()) != c.sent {
			t.Errorf("%s: %v, sent %q", c.name, err, w.sent())
		}
		want := []string{"UpdateXrayVersion 1 26.12.1"}
		if c.err != nil {
			want = nil
		}
		if got := w.usualWay(); !slices.Equal(got, want) || before != 0 || len(said) != 1 {
			t.Errorf("%s: this router did %q, said %q", c.name, got, said)
		}
	}
}

// The usual way would send the VPS to GitHub.
func TestXrayByHandOnTheVPS(t *testing.T) {
	w, p := behind(t, newXray)
	id := p.now().Server.NodeID
	k := Kept(updated{w: w}, p.Service)
	if err := k.UpdateXrayVersion(t.Context(), id, "26.12.1"); err != nil || len(w.sent()) != 1 {
		t.Errorf("%v, sent %q", err, w.sent())
	}
	if err := k.UpdateXrayVersion(t.Context(), id, "26.11.1"); !errors.Is(err, errNotNewer) {
		t.Errorf("an older one: %v", err)
	}
	// A person may send again what the panel gave up.
	w.VPS.Newer = []domain.VPSUpdate{newXray}
	w.Parts.Fail("UpdateVPS", wentBack)
	for _, want := range []error{domain.ErrWentBack, nil} {
		if err := k.UpdateXrayVersion(t.Context(), id, "26.12.1"); err != want { // the page has words for just this one
			t.Errorf("%v, want %v", err, want)
		}
	}
	if len(w.sent()) != 3 || p.now().Server.VPS.Tried != nil {
		t.Errorf("sent %q, noted %+v", w.sent(), p.now().Server.VPS.Tried)
	}
	if got := w.usualWay(); got != nil {
		t.Errorf("the usual way: %q", got)
	}
}

func TestXrayByHandOnMany(t *testing.T) {
	const others, here = "UpdateXrayVersion 77 26.12.1", "UpdateXrayVersion 1 26.12.1"
	back, notNewer, broke := domain.ErrWentBack.Error(), errNotNewer.Error(), errors.New("the line broke")
	for _, c := range []struct {
		name        string
		newer       []domain.VPSUpdate
		fail        error
		vps, router string // what they say, empty when they have it
		sent        int
		did         []string
	}{
		{name: "both get it", newer: []domain.VPSUpdate{newXray}, sent: 1, did: []string{others, here}},
		{name: "the VPS has it", vps: notNewer, did: []string{others, here}},
		{name: "people were cut off", newer: []domain.VPSUpdate{newXray}, fail: wentBack, vps: back, router: back, sent: 1, did: []string{others}},
		{name: "the line broke once", newer: []domain.VPSUpdate{newXray}, fail: broke, vps: broke.Error(), sent: 2, did: []string{others, here}},
	} {
		for _, routerFirst := range []bool{true, false} {
			w, p := behind(t, slices.Clone(c.newer)...)
			if c.fail != nil {
				w.Parts.Fail("UpdateVPS", c.fail)
			}
			id := p.now().Server.NodeID
			ids := []uint{routerID, id, 77, routerID}
			if !routerFirst {
				ids = []uint{id, 77, id, routerID}
			}
			got := Kept(updated{w: w}, p.Service).BulkUpdateXrayVersion(t.Context(), ids, "26.12.1")
			if len(got) != 3 || !got[77].Success {
				t.Fatalf("%s: %+v", c.name, got)
			}
			for who, want := range map[uint]string{id: c.vps, routerID: c.router} {
				if got[who].Error != want || got[who].Success != (want == "") {
					t.Errorf("%s, this router first %v: %d says %+v, want %q", c.name, routerFirst, who, got[who], want)
				}
			}
			if did := w.usualWay(); !slices.Equal(did, c.did) || len(w.sent()) != c.sent {
				t.Errorf("%s: did %q, sent %q", c.name, did, w.sent())
			}
		}
	}
}

// Somebody gives the VPS an Xray, and that takes minutes. A click meanwhile hears
// so at once, and nothing ends what was asked for.
func TestNoClickWaitsForAnXrayByHand(t *testing.T) {
	w, p := behind(t, newXray)
	started, goOn := make(chan struct{}), make(chan struct{})
	w.mu.Lock()
	w.sending = func(ctx context.Context) error {
		close(started)
		select {
		case <-goOn:
			return nil
		case <-ctx.Done():
			return ctx.Err()
		}
	}
	w.mu.Unlock()
	k := Kept(updated{w: w}, p.Service)
	give := func(id uint) chan error {
		over := make(chan error, 1)
		go func() { over <- k.UpdateXrayVersion(context.Background(), id, "26.12.1") }()
		return over
	}
	first := give(p.now().Server.NodeID)
	<-started

	for name, click := range map[string]func(ctx context.Context) error{
		"a person is added": func(ctx context.Context) error {
			_, err := p.AddPerson(ctx, domain.PersonRequest{Name: "Reza"})
			return err
		},
		"switched off": func(ctx context.Context) error { _, err := p.TurnOn(ctx, false); return err },
		"another name": func(ctx context.Context) error { _, _, err := p.SetHost(ctx, ownName); return err },
		"removed":      func(ctx context.Context) error { _, err := p.Remove(ctx, domain.VPSClean); return err },
	} {
		ctx, cancel := context.WithTimeout(t.Context(), time.Second)
		if err := click(ctx); !errors.Is(err, domain.ErrBusy) {
			t.Errorf("%s: %v", name, err)
		}
		cancel()
	}
	// The panel's own work waits, or comes back later.
	moved := make(chan error, 1)
	go func() { moved <- w.Home.MoveTo(context.Background(), netipMust(movedTo)) }()
	router := give(routerID)
	p.updateVPS(t.Context())
	time.Sleep(20 * time.Millisecond)
	if did := w.usualWay(); did != nil {
		t.Errorf("this router didn't wait for the VPS: %q", did)
	}
	close(goOn)
	for name, over := range map[string]chan error{"the VPS": first, "this router": router, "the new address": moved} {
		if err := <-over; err != nil {
			t.Errorf("%s: %v", name, err)
		}
	}
	if len(w.sent()) != 1 || len(w.usualWay()) != 1 || p.now().Server.Home != movedTo {
		t.Errorf("sent %q, did %q, home %s", w.sent(), w.usualWay(), p.now().Server.Home)
	}
	if _, err := p.AddPerson(t.Context(), domain.PersonRequest{Name: "Reza"}); err != nil {
		t.Errorf("once more: %v", err)
	}
}

func TestXrayByHandWithoutAVPS(t *testing.T) {
	w, p := setUp(t, domain.WayPublicIP)
	k := Kept(updated{w: w}, p.Service)
	if err := errors.Join(k.UpdateXrayVersion(t.Context(), routerID, "26.12.1"), k.UpdateXrayVersion(t.Context(), 77, "26.12.1")); err != nil {
		t.Error(err)
	}
	if len(w.usualWay()) != 2 || w.did("NewerForVPS") {
		t.Errorf("did %q", w.List())
	}
}
