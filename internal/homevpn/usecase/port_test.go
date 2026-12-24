package usecase

import (
	"context"
	"errors"
	"net/netip"
	"slices"
	"testing"
	"time"

	"github.com/nasnet-community/nasnet-panel-linux/internal/homevpn/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/homevpn/homevpntest"
)

func netipMust(text string) netip.Addr { return netip.MustParseAddr(text) }

// fussy is a modem that gave some ports away already.
type fussy struct {
	*homevpntest.Home
	taken  []int
	refuse bool
	busy   int
}

func (f *fussy) OpenModemPort(ctx context.Context, port int) (domain.OnModem, error) {
	on, err := f.Home.OpenModemPort(ctx, port)
	switch {
	case f.busy > 0:
		f.busy--
		return domain.OnModem{}, domain.ErrNetworkBusy
	case f.refuse:
		return on, domain.Fail(domain.CodeModemRefused, nil, errors.New("no UPnP"))
	case slices.Contains(f.taken, port):
		on.OpenedBy, on.Reason = domain.OpenedByHand, domain.ForwardPortTaken
	}
	return on, err
}

func TestThePort(t *testing.T) {
	for _, c := range []struct {
		name  string
		held  map[int]string // on this router
		modem fussy
		ask   int
		port  int
		by    domain.OpenedBy
		code  domain.Code
		who   string
	}{
		{name: "the usual one", port: 443, by: domain.OpenedByPanel},
		{name: "held here", held: map[int]string{443: "nginx", 8443: "x-ui"}, port: 2053, by: domain.OpenedByPanel},
		{name: "the modem gave it away", modem: fussy{taken: []int{443}}, port: 8443, by: domain.OpenedByPanel},
		{name: "both", held: map[int]string{8443: "x-ui"}, modem: fussy{taken: []int{443, 2053}}, port: 2083, by: domain.OpenedByPanel},
		{name: "asked for", ask: 9443, port: 9443, by: domain.OpenedByPanel},
		{name: "asked for, held here", ask: 443, held: map[int]string{443: "nginx"}, code: domain.CodePortTaken, who: "nginx"},
		{name: "asked for, gone on the modem", ask: 443, modem: fussy{taken: []int{443}}, code: domain.CodePortTaken, who: "Example modem"},
		{name: "none left", held: map[int]string{443: "nginx", 8443: "a", 2053: "b", 2083: "c", 2087: "d", 2096: "e"}, code: domain.CodePortTaken, who: "nginx"},
		{name: "a modem that says no", modem: fussy{refuse: true}, port: 443, by: domain.OpenedByHand},
		{name: "a network that is busy", modem: fussy{busy: 3}, port: 443, by: domain.OpenedByPanel},
	} {
		w := newWorld(t)
		p := w.boot().start()
		if c.held != nil {
			w.holders = c.held
		}
		modem := c.modem
		modem.Home = w.Home
		p.p.Modem = &modem
		req := publicIP()
		req.Port = c.ask
		if _, err := p.SetUp(t.Context(), req); err != nil {
			t.Fatal(err)
		}
		run := p.wait()
		if c.code != "" {
			if run.Error == nil || run.Error.Code != c.code || run.Error.Params["holder"] != c.who || run.Error.Params["free"] == c.ask {
				t.Errorf("%s: %s %+v", c.name, run.Phase, run.Error)
			}
			continue
		}
		v, err := p.View(t.Context())
		if err != nil || run.Phase != domain.PhaseDone || v.Port != c.port || v.Modem == nil || v.Modem.OpenedBy != c.by {
			t.Errorf("%s: %s %+v, port %d, modem %+v", c.name, run.Phase, run.Error, v.Port, v.Modem)
		}
		if by := run.Steps[0]; (by.State == domain.StepWarn) != (c.by == domain.OpenedByHand) {
			t.Errorf("%s: step %+v", c.name, by)
		}
		w.sound(domain.WayPublicIP, "Sara")
	}
}

func TestThePublicAddress(t *testing.T) {
	private := netipMust("100.64.3.9")
	for _, c := range []struct {
		name  string
		set   func(*homevpntest.Home)
		own   string
		host  string
		fails bool
	}{
		{name: "the line knows it", set: func(*homevpntest.Home) {}, host: "203.0.113.57"},
		{name: "the modem knows it", set: func(h *homevpntest.Home) { h.Line.Outside = private; h.Modem.Outside = netipMust("203.0.113.8") }, host: "203.0.113.8"},
		{name: "it is on the line itself", set: func(h *homevpntest.Home) {
			h.Line.Outside, h.Modem.Outside, h.Line.Address = netip.Addr{}, netip.Addr{}, netipMust("203.0.113.9")
		}, host: "203.0.113.9"},
		{name: "the check finds it", set: func(h *homevpntest.Home) {
			h.Line.Outside, h.Modem.Outside = netip.Addr{}, netip.Addr{}
			h.PublicIP.OutsideAddress = "203.0.113.10"
		}, host: "203.0.113.10"},
		{name: "nobody knows it", set: func(h *homevpntest.Home) {
			h.Line.Outside, h.Modem.Outside, h.PublicIP.OutsideAddress = netip.Addr{}, private, private.String()
		}, fails: true},
		{name: "nobody knows it, but there is a name", set: func(h *homevpntest.Home) {
			h.Line.Outside, h.Modem.Outside, h.PublicIP.OutsideAddress = netip.Addr{}, netip.Addr{}, ""
		}, own: ownName, host: ownName},
	} {
		w := newWorld(t)
		c.set(w.Home)
		p := w.boot().start()
		req := publicIP()
		req.Host = c.own
		if _, err := p.SetUp(t.Context(), req); err != nil {
			t.Fatal(err)
		}
		run := p.wait()
		if (run.Phase == domain.PhaseFailed) != c.fails || (!c.fails && (run.Result == nil || run.Result.Host != c.host)) {
			t.Errorf("%s: %s %+v, %+v", c.name, run.Phase, run.Error, run.Result)
		}
	}
}

// What the test says when it can't be sure is a warning, not a failure.
func TestTheTestOfTheLink(t *testing.T) {
	for _, c := range []struct {
		name  string
		set   func(*world)
		state domain.StepState
		site  string
	}{
		{"all is well", func(*world) {}, domain.StepOK, "192.0.2.80:443"},
		{"the site is silent", func(w *world) { w.untested = true }, domain.StepWarn, "192.0.2.80:443"},
		{"nobody reaches it from outside", func(w *world) { w.Home.Outside = domain.OutsideNotReached }, domain.StepWarn, "192.0.2.80:443"},
		{"nobody can call from outside", func(w *world) { w.Home.Outside = domain.OutsideUnknown }, domain.StepWarn, "192.0.2.80:443"},
		{"the site by number", func(w *world) { w.Sites.Site.Dest = "192.0.2.90:443" }, domain.StepOK, "192.0.2.90:443"},
		{"a name nobody can look up", func(w *world) { w.resolved = nil; w.fail("TryLink", errors.New("turned away")) }, domain.StepWarn, homevpntest.SiteName + ":443"},
	} {
		w := newWorld(t)
		c.set(w)
		p := w.boot().start()
		if _, err := p.SetUp(t.Context(), publicIP()); err != nil {
			t.Fatal(err)
		}
		run := p.wait()
		if run.Phase != domain.PhaseDone || run.Steps[len(run.Steps)-1].State != c.state {
			t.Errorf("%s: %s %s", c.name, run.Phase, states(run))
		}
		if !w.did("TryLink 127.0.0.1:443 " + c.site) {
			t.Errorf("%s: asked something else: %q", c.name, w.history())
		}
	}
}

// busyLine is a network that changes, and waits for somebody to say yes.
type busyLine struct {
	HomeLines
	times int
}

func (b *busyLine) OverHomeLine(ctx context.Context, line domain.LinePick, do func(context.Context, domain.DialFunc) error) error {
	if b.times--; b.times >= 0 {
		return domain.ErrNetworkBusy
	}
	return b.HomeLines.OverHomeLine(ctx, line, do)
}

// A network change can wait three minutes for its yes, and a step waits as long.
func TestTheNetworkChangesForLong(t *testing.T) {
	w := newWorld(t)
	p := w.boot().start()
	for _, id := range []domain.StepID{domain.StepModem, domain.StepSignIn} {
		if limit := p.stage(id).limit; limit <= New(t.Context(), p.d).waits.busy {
			t.Errorf("%s ends after %s, before the network does", id, limit)
		}
	}
	for _, way := range bothWays {
		w := newWorld(t)
		p := w.boot()
		p.waits.busy = time.Minute
		p.start()
		p.p.Modem, p.p.Lines = &fussy{Home: w.Home, busy: 40}, &busyLine{HomeLines: w.Home, times: 40}
		if _, err := p.SetUp(t.Context(), p.request(way)); err != nil {
			t.Fatal(err)
		}
		if run := p.wait(); run.Phase != domain.PhaseDone {
			t.Errorf("%s: %s %+v", way, run.Phase, run.Error)
		}
	}
	// It says what it waited for, not that the VPS is silent.
	busy := func() error { return domain.ErrNetworkBusy }
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Millisecond)
	defer cancel()
	p.waits.busy = time.Minute
	if err := p.patiently(ctx, busy); !errors.Is(err, domain.ErrNetworkBusy) {
		t.Errorf("out of time: %v", err)
	}
	p.waits.busy = 5 * time.Millisecond
	if err := p.patiently(t.Context(), busy); !errors.Is(err, domain.ErrNetworkBusy) {
		t.Errorf("out of patience: %v", err)
	}
}
