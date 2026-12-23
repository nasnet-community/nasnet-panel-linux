package http

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"

	"github.com/nasnet-community/nasnet-panel-linux/internal/serveroverview/usecase"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/feed"
)

type stub struct {
	usecase.Usecase
	limit   int
	changed int
	err     error
}

func (s *stub) Changed() { s.changed++ }

func (s *stub) Overview(context.Context) (*usecase.Overview, error) {
	return &usecase.Overview{}, s.err
}

func (s *stub) EventsFeed(_ context.Context, limit int) ([]feed.Event, error) {
	s.limit = limit
	return []feed.Event{}, s.err
}

func TestRoutes(t *testing.T) {
	gin.SetMode(gin.TestMode)
	uc, r := &stub{}, gin.New()
	NewHandler(uc).RegisterRoutes(r.Group("/api/v1"))
	get := func(path string) *httptest.ResponseRecorder {
		w := httptest.NewRecorder()
		r.ServeHTTP(w, httptest.NewRequest("GET", "/api/v1/setup/server/"+path, nil))
		return w
	}
	if w := get("overview"); w.Code != http.StatusOK || !strings.Contains(w.Body.String(), `"success":true,"data":{"people"`) {
		t.Errorf("overview: %d %s", w.Code, w.Body)
	}
	if w := get("events-feed?limit=7"); w.Code != http.StatusOK || w.Body.String() != `{"success":true,"data":[]}` || uc.limit != 7 {
		t.Errorf("events: %d %s, limit %d", w.Code, w.Body, uc.limit)
	}
	uc.err = errors.New("no database")
	if w := get("overview"); w.Code != http.StatusInternalServerError || !strings.Contains(w.Body.String(), `"success":false`) {
		t.Errorf("a fault: %d %s", w.Code, w.Body)
	}
}

func TestAChangeIsOnTheDashboardAtOnce(t *testing.T) {
	gin.SetMode(gin.TestMode)
	uc, r := &stub{}, gin.New()
	r.Use(NewHandler(uc).AfterChange)
	r.Any("/people", func(c *gin.Context) {
		if uc.changed > 0 {
			t.Error("told before the change was made")
		}
	})
	for _, c := range []struct {
		method string
		want   int
	}{{"GET", 0}, {"PUT", 1}} {
		if r.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest(c.method, "/people", nil)); uc.changed != c.want {
			t.Errorf("%s: told %d times, want %d", c.method, uc.changed, c.want)
		}
	}
}
