package http

import (
	"context"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"

	"github.com/nasnet-community/nasnet-panel-linux/internal/node/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/node/usecase"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/xray/realitydest"
)

type siteChecks struct {
	usecase.NodeUsecase
	ctx context.Context
}

func (s *siteChecks) CheckRealityDest(ctx context.Context, _ uint, _ *domain.RealitySettings) (*realitydest.Report, error) {
	s.ctx = ctx
	return &realitydest.Report{}, nil
}

// Who asks here makes a connection by hand, and the home internet line may be down.
func TestCheckRealityDest_MayTakeAnyLine(t *testing.T) {
	gin.SetMode(gin.TestMode)
	uc := &siteChecks{}
	router := gin.New()
	router.POST("/nodes/:id/reality-dest/check", (&Handler{nodeUsecase: uc}).CheckRealityDest)
	req := httptest.NewRequest(http.MethodPost, "/nodes/1/reality-dest/check", strings.NewReader(`{"dest":"www.example.org:443"}`))
	res := httptest.NewRecorder()
	router.ServeHTTP(res, req)
	if res.Code != http.StatusOK || !reflect.DeepEqual(uc.ctx, usecase.AnyLine(req.Context())) {
		t.Errorf("%d, checked with %v", res.Code, uc.ctx)
	}
}
