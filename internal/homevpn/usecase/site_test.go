package usecase

import (
	"errors"
	"slices"
	"testing"

	"github.com/nasnet-community/nasnet-panel-linux/internal/homevpn/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/homevpn/homevpntest"
	nodeDomain "github.com/nasnet-community/nasnet-panel-linux/internal/node/domain"
)

const otherSite = "shop.example.net"

func noSite() error { return domain.Fail(domain.CodeNoSite, nil, errors.New("no answer")) }

func (w *world) connection(t *testing.T) *nodeDomain.Inbound {
	t.Helper()
	w.mu.Lock()
	defer w.mu.Unlock()
	for _, in := range w.inbounds {
		return copyInbound(in)
	}
	t.Fatal("there is no connection")
	return nil
}

// The page asks for a site after the search found none, and then tries again.
func TestASiteForASetUpThatFoundNone(t *testing.T) {
	for _, c := range []struct {
		way   domain.Way
		typed string // in the first try
	}{{way: domain.WayPublicIP}, {way: domain.WayPublicIP, typed: "old.example.net"}, {way: domain.WayVPS}} {
		w := newWorld(t)
		p := w.boot().start()
		req := p.request(c.way)
		req.Site = c.typed
		w.fail("FindSite", noSite())
		w.fail("CheckSite", noSite())
		if _, err := p.SetUp(t.Context(), req); err != nil {
			t.Fatal(err)
		}
		if run := p.wait(); run.Phase != domain.PhaseFailed || run.Error.Code != domain.CodeNoSite {
			t.Fatalf("%s: %s %+v", c.way, run.Phase, run.Error)
		}
		if err := p.SearchSites(t.Context()); err != nil {
			t.Errorf("%s: a list to choose from: %v", c.way, err)
		}
		p.until("the search is over", func() bool { so, _ := p.Sites(t.Context()); return so.State == domain.WorkDone })
		if c.typed == "" {
			_, _ = p.SetSite(t.Context(), "bad.example.net") // eats the failure left for CheckSite
		}

		w.fail("CheckSite", noSite())
		if _, err := p.SetSite(t.Context(), otherSite); domain.ProblemOf(err).Code != domain.CodeNoSite {
			t.Errorf("%s: a site that doesn't fit: %v", c.way, err)
		}
		if p.now().Job.New.Site != nil {
			t.Errorf("%s: and yet it was taken: %+v", c.way, p.now().Job.New.Site)
		}
		v, err := p.SetSite(t.Context(), otherSite)
		if err != nil || v.State != domain.Failed {
			t.Fatalf("%s: %s %v", c.way, v.State, err)
		}
		if _, err := p.Retry(t.Context(), "", domain.Login{}); err != nil {
			t.Fatal(err)
		}
		if run := p.wait(); run.Phase != domain.PhaseDone {
			t.Fatalf("%s: %s %+v", c.way, run.Phase, run.Error)
		}
		if in := w.connection(t); in.RealitySettings.Dest != otherSite+":443" || !slices.Equal(in.RealitySettings.ServerNames, []string{otherSite}) {
			t.Errorf("%s: %+v", c.way, in.RealitySettings)
		}
		w.sound(c.way, "Sara")
	}
}

// Without our part on the VPS nobody can check a site there, so the job does.
func TestASiteBeforeTheVPSIsReady(t *testing.T) {
	w := newWorld(t)
	p := w.boot().start()
	w.fail("InstallOnVPS", domain.Fail(domain.CodeInstallFailed, nil, nil))
	if _, err := p.SetUp(t.Context(), p.overVPS()); err != nil {
		t.Fatal(err)
	}
	p.wait()
	if _, err := p.SetSite(t.Context(), otherSite); err != nil {
		t.Fatal(err)
	}
	if err := p.SearchSites(t.Context()); !errors.Is(err, domain.ErrNotSetUp) || len(w.asked) != 0 {
		t.Errorf("asked a VPS that isn't ours: %v %+v", err, w.asked)
	}
	if _, err := p.Retry(t.Context(), "", domain.Login{}); err != nil {
		t.Fatal(err)
	}
	if run := p.wait(); run.Phase != domain.PhaseDone || p.now().Server.Site.Name != otherSite {
		t.Errorf("%s %+v, site %+v", run.Phase, run.Error, p.now().Server.Site)
	}
}

func TestChangeTheSite(t *testing.T) {
	for _, way := range bothWays {
		w, p := setUp(t, way)
		w.fail("CheckSite", noSite())
		if _, err := p.SetSite(t.Context(), otherSite); domain.ProblemOf(err).Code != domain.CodeNoSite {
			t.Errorf("%s: a site that doesn't fit: %v", way, err)
		}
		var no *Refused
		if _, err := p.SetSite(t.Context(), "192.0.2.80"); !errors.As(err, &no) || no.Verdicts[0].Message != domain.SayNotADomain {
			t.Errorf("%s: an address: %v", way, err)
		}
		if in := w.connection(t); in.RealitySettings.ServerNames[0] != homevpntest.SiteName {
			t.Errorf("%s: changed all the same: %+v", way, in.RealitySettings)
		}
		v, err := p.SetSite(t.Context(), "Shop.Example.net")
		if err != nil || v.Site == nil || v.Site.Name != otherSite || v.Site.FoundIn != domain.FoundByHand || !v.Site.OK || v.People[0].NeedsNewCode {
			t.Fatalf("%s: %+v %v", way, v, err)
		}
		if in := w.connection(t); in.RealitySettings.Dest != otherSite+":443" || !slices.Equal(in.RealitySettings.ServerNames, []string{otherSite, homevpntest.SiteName}) {
			t.Errorf("%s: old codes stop working: %+v", way, in.RealitySettings)
		}
		if q := w.asked[len(w.asked)-1]; !slices.Equal(q.Keep, []string{homevpntest.SiteName}) || q.More || q.NodeID != p.now().Server.NodeID {
			t.Errorf("%s: asked for %+v", way, q)
		}

		w.newCodes = true
		if v, err = p.SetSite(t.Context(), "news.example.com"); err != nil || !v.People[0].NeedsNewCode {
			t.Errorf("%s: nobody hears that the old codes are over: %+v %v", way, v.People, err)
		}
		if _, err := p.PersonLink(t.Context(), v.People[0].SubscriptionID); err != nil || len(p.now().NewCodes) != 0 {
			t.Errorf("%s: the new code was shown: %v %v", way, p.now().NewCodes, err)
		}

		w.fail("UpdateInbound", errors.New("xray says no"))
		if _, err := p.SetSite(t.Context(), "www.example.net"); err == nil || p.now().Server.Site.Name != "news.example.com" {
			t.Errorf("%s: the row says %+v: %v", way, p.now().Server.Site, err)
		}
	}
	p := newWorld(t).boot().start()
	if _, err := p.SetSite(t.Context(), otherSite); !errors.Is(err, domain.ErrNotSetUp) {
		t.Errorf("nothing is set up: %v", err)
	}
	if err := p.SearchSites(t.Context()); !errors.Is(err, domain.ErrNotSetUp) {
		t.Errorf("nothing to search for: %v", err)
	}
}

// Codes carry old names for years, but the list has an end.
func TestOldSitesHaveALimit(t *testing.T) {
	in := &nodeDomain.Inbound{RealitySettings: &nodeDomain.RealitySettings{}}
	for _, name := range []string{"a", "b", "c", "d", "e", "f", "g", "h", "i", "a", "i"} {
		fit(in, server{Port: 443, Site: &site{Name: name, Dest: name + ":443"}})
	}
	if got := in.RealitySettings.ServerNames; !slices.Equal(got, []string{"i", "a", "h", "g", "f", "e", "d", "c"}) {
		t.Errorf("%v", got)
	}
}

// A failed change of what is there leaves the server alone, and the page can
// still pick a site for the next try.
func TestASiteForAChangeThatFoundNone(t *testing.T) {
	w, p := setUp(t, domain.WayPublicIP)
	req := publicIP()
	req.Site, req.Port = "bad.example.net", 8443
	w.fail("CheckSite", noSite())
	if _, err := p.SetUp(t.Context(), req); err != nil {
		t.Fatal(err)
	}
	if run := p.wait(); run.Phase != domain.PhaseFailed || run.Error.Code != domain.CodeNoSite {
		t.Fatalf("%s %+v", run.Phase, run.Error)
	}
	if v, err := p.View(t.Context()); err != nil || v.State != domain.On || v.Port != 443 || v.Site.Name != homevpntest.SiteName {
		t.Errorf("%+v %v", v, err)
	}
	if v, err := p.SetSite(t.Context(), otherSite); err != nil || v.Site.Name != otherSite {
		t.Errorf("%+v %v", v.Site, err)
	}
	if _, err := p.Retry(t.Context(), "", domain.Login{}); err != nil {
		t.Fatal(err)
	}
	run := p.wait()
	if sv := p.now().Server; run.Phase != domain.PhaseDone || sv.Port != 8443 || sv.Site.Name != otherSite {
		t.Errorf("%s %+v: %+v", run.Phase, run.Error, sv)
	}
	w.sound(domain.WayPublicIP, "Sara")
	if len(p.now().NewCodes) != 1 {
		t.Error("the port in the old codes is gone")
	}
}

// What was changed by hand since is not put back by an old try.
func TestTryAgainKeepsWhatWasChangedSince(t *testing.T) {
	w, p := setUp(t, domain.WayPublicIP)
	req := publicIP()
	req.Port, req.Host = 8443, "old.example.org"
	w.fail("TryLink", errors.New("turned away"))
	if _, err := p.SetUp(t.Context(), req); err != nil {
		t.Fatal(err)
	}
	if run := p.wait(); run.Phase != domain.PhaseFailed {
		t.Fatalf("%s", run.Phase)
	}
	w.resolved["vpn.example.org"] = homevpntest.OutsideAddr.String()
	if _, _, err := p.SetHost(t.Context(), "vpn.example.org"); err != nil {
		t.Fatal(err)
	}
	if _, err := p.SetSite(t.Context(), otherSite); err != nil {
		t.Fatal(err)
	}
	if _, err := p.Retry(t.Context(), "", domain.Login{}); err != nil {
		t.Fatal(err)
	}
	run := p.wait()
	if sv := p.now().Server; run.Phase != domain.PhaseDone || sv.Domain != "vpn.example.org" || sv.Site.Name != otherSite || sv.Port != 8443 {
		t.Errorf("%s %+v: %+v", run.Phase, run.Error, sv)
	}
}

func TestSearchSites(t *testing.T) {
	w, p := setUp(t, domain.WayPublicIP)
	if so, err := p.Sites(t.Context()); err != nil || so.State != domain.WorkIdle || so.Found == nil {
		t.Errorf("%+v %v", so, err)
	}
	asked := p.hang()
	for range 2 { // the second one joins the first
		if err := p.SearchSites(t.Context()); err != nil {
			t.Fatal(err)
		}
	}
	<-asked
	if so, _ := p.Sites(t.Context()); so.State != domain.WorkRunning || so.Stage != domain.FoundNearby || len(so.Found) != 1 {
		t.Errorf("%+v", so)
	}
	p.stop()
	p.until("the search ends with the panel", func() bool { so, _ := p.Sites(t.Context()); return so.State == domain.WorkDone })

	p = w.boot().start()
	if err := p.SearchSites(t.Context()); err != nil {
		t.Fatal(err)
	}
	p.until("it is done", func() bool { so, _ := p.Sites(t.Context()); return so.State == domain.WorkDone })
	so, _ := p.Sites(t.Context())
	q := w.asked[len(w.asked)-1]
	if len(so.Found) != 1 || !q.More || !slices.Equal(q.Keep, []string{homevpntest.SiteName}) || q.Public != homevpntest.OutsideAddr {
		t.Errorf("found %+v, asked for %+v", so, q)
	}
	for _, own := range q.Skip {
		if own == homevpntest.LineAddr {
			return
		}
	}
	t.Errorf("may find this home itself: %v", q.Skip)
}

func TestASiteThatFallsSilent(t *testing.T) {
	w, p := setUp(t, domain.WayPublicIP)
	look := func(gone bool) *domain.SiteInUse {
		w.mu.Lock()
		w.siteGone = gone
		w.mu.Unlock()
		p.lookAtSite(t.Context(), *p.now().Server)
		v, err := p.View(t.Context())
		if err != nil {
			t.Fatal(err)
		}
		return v.Site
	}
	if look(false); !look(false).OK || look(true).OK || !look(false).OK {
		t.Error("the page doesn't follow the site")
	}
	w.siteGone = true
	w.fail("CheckRealityDest", errors.New("the node is away"))
	if p.lookAtSite(t.Context(), *p.now().Server); p.now().Server.Site.Silent {
		t.Error("nobody looked, so nobody knows")
	}
}
