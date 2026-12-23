package audit

import (
	"net/http/httptest"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/nasnet-community/nasnet-panel-linux/internal/audit/domain"
)

func TestKeepActor(t *testing.T) {
	gin.SetMode(gin.TestMode)
	r := gin.New()
	r.Use(func(c *gin.Context) { c.Set("user_id", uint(3)); c.Set("username", "admin") }, KeepActor)
	var got domain.Actor
	r.PUT("/settings", func(c *gin.Context) { got = domain.ActorFrom(c.Request.Context()) })
	req := httptest.NewRequest("PUT", "/settings", nil)
	req.RemoteAddr = "192.0.2.7:4000"
	r.ServeHTTP(httptest.NewRecorder(), req)
	if want := (domain.Actor{ID: 3, Name: "admin", IP: "192.0.2.7"}); got != want {
		t.Errorf("%+v, want %+v", got, want)
	}
}
