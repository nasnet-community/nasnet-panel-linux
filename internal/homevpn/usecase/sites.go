package usecase

import (
	"context"
	"strings"
	"time"

	"github.com/nasnet-community/nasnet-panel-linux/internal/homevpn/domain"
	nodeDomain "github.com/nasnet-community/nasnet-panel-linux/internal/node/domain"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/logger"
)

const searchLimit = 5 * time.Minute

// searching is the last search for sites. It ends with the panel.
type searching struct {
	now domain.SiteSearch
}

// needsSite is the server a site is for: the one there is, or the one a set-up
// that broke wanted to build.
func (v saved) needsSite() (sv server, forJob bool, err error) {
	j := v.Job
	broke := j != nil && (j.Phase == domain.PhaseFailed || j.Phase == domain.PhaseNeedsLogin)
	switch {
	case broke && (v.Server == nil || (!j.Again && j.Error.Code == domain.CodeNoSite)):
		return j.New, true, nil
	case v.Server == nil:
		return server{}, false, domain.ErrNotSetUp
	}
	return *v.Server, false, nil
}

// SearchSites looks for other sites to pick from. A second one joins the first.
func (s *Service) SearchSites(ctx context.Context) error {
	if err := s.known(ctx); err != nil {
		return err
	}
	sv, _, err := s.now().needsSite()
	if err != nil {
		return err
	}
	if sv.VPS != nil && !sv.VPS.Ready {
		return domain.ErrNotSetUp // the VPS is the one that would search
	}
	q, err := s.siteQuery(ctx, sv)
	if err != nil {
		return err
	}
	q.More = true
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.stopped {
		return domain.ErrStopping
	}
	if s.base == nil || s.job != nil || s.row.working() {
		return domain.ErrBusy
	}
	if s.sites.now.State == domain.WorkRunning {
		return nil
	}
	s.sites.now = domain.SiteSearch{State: domain.WorkRunning, Stage: domain.FoundNearby}
	ctx, cancel := context.WithTimeout(s.base, searchLimit)
	go func() {
		defer cancel()
		err := guard(func() error {
			_, err := s.p.Sites.FindSite(ctx, q, s.foundSites)
			return err
		})
		if err != nil && domain.ProblemOf(err).Code != domain.CodeNoSite {
			logger.GetLogger().WithError(err).Warn("[HomeVPN] The search for sites broke")
		}
		s.mu.Lock()
		s.sites.now.State = domain.WorkDone
		s.mu.Unlock()
	}()
	return nil
}

// foundSites takes the list as it is by now. The search knows nothing of its end.
func (s *Service) foundSites(so domain.SiteSearch) {
	s.mu.Lock()
	defer s.mu.Unlock()
	so.State = domain.WorkRunning
	s.sites.now = so
}

func (s *Service) Sites(context.Context) (domain.SiteSearch, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := s.sites.now
	if out.State == "" {
		out.State = domain.WorkIdle
	}
	out.Found = append([]domain.FoundSite{}, out.Found...)
	return out, nil
}

// SetSite pairs the connection with another site. Old codes keep working. After
// a set-up that found none, the next try takes this one.
func (s *Service) SetSite(ctx context.Context, name string) (domain.View, error) {
	name = strings.ToLower(name)
	if !domain.IsDomain(name) {
		return domain.View{}, refused(domain.LevelReject, domain.FieldSite, domain.SayNotADomain)
	}
	work, end, err := s.change(ctx)
	if err != nil {
		return domain.View{}, err
	}
	defer end()
	sv, forJob, err := s.now().needsSite()
	if err != nil {
		return domain.View{}, err
	}
	if sv.NodeID == 0 || (sv.VPS != nil && !sv.VPS.Ready) {
		// Only the VPS can check it, and that isn't ours yet. The job will.
		if err := s.saveJob(work, func(j *job) { j.Request.Site, j.New.Site = name, nil }); err != nil {
			return domain.View{}, err
		}
		return s.View(work)
	}
	q, err := s.siteQuery(work, sv)
	if err != nil {
		return domain.View{}, err
	}
	found, err := s.p.Sites.CheckSite(work, q, name)
	if err != nil {
		return domain.View{}, err
	}
	if !forJob {
		if err := s.reshape(work, sv, func(v *server) { v.Site = siteFrom(found) }); err != nil {
			return domain.View{}, err
		}
	}
	err = s.saveJob(work, func(j *job) {
		if forJob || (j.Again && j.Phase != domain.PhaseDone) {
			j.Request.Site, j.New.Site = found.Name, siteFrom(found)
		}
	})
	if err != nil {
		return domain.View{}, err
	}
	if !forJob && len(q.Keep) > 0 && !found.Keeps {
		// The new site turns the old name away, and old codes carry that.
		everybody, err := s.peopleOn(work, sv)
		if err != nil {
			return domain.View{}, err
		}
		if err := s.save(work, func(v *saved) { v.NewCodes = with(v.NewCodes, everybody...) }); err != nil {
			return domain.View{}, err
		}
	}
	s.audit(work, auditSite, map[string]any{"site": found.Name})
	return s.View(work)
}

// lookAtSite notes a site that doesn't answer any more. It asks the address the
// connection uses: the name of a neighbour can lead somewhere else.
func (s *Service) lookAtSite(ctx context.Context, sv server) {
	got, err := s.d.Nodes.CheckRealityDest(ctx, sv.NodeID, &nodeDomain.RealitySettings{Dest: sv.Site.Dest, ServerNames: []string{sv.Site.Name}})
	if err != nil || got.OK == !sv.Site.Silent {
		return // nobody looked, or nothing is new
	}
	warn(s.saveServer(ctx, func(v *server) {
		if v.Site != nil && v.Site.Name == sv.Site.Name {
			v.Site.Silent = !got.OK
		}
	}), "Can't note how the site is")
}
