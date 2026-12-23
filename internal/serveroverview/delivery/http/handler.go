package http

import (
	"net/http"

	"github.com/gin-gonic/gin"

	"github.com/nasnet-community/nasnet-panel-linux/internal/serveroverview/usecase"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/feed"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/httputil"
)

type Handler struct{ uc usecase.Usecase }

func NewHandler(uc usecase.Usecase) *Handler { return &Handler{uc: uc} }

// RegisterRoutes mounts the server's dashboard. The group must already require
// admin auth. A router's Advanced mode reads it too.
func (h *Handler) RegisterRoutes(rg *gin.RouterGroup) {
	g := rg.Group("/setup/server")
	g.GET("/overview", h.Overview)
	g.GET("/events-feed", h.EventsFeed)
}

// AfterChange goes around every admin route: who just added data to a person
// wants to see it on the dashboard now, not with its next refresh.
func (h *Handler) AfterChange(c *gin.Context) {
	c.Next()
	if c.Request.Method != http.MethodGet {
		h.uc.Changed()
	}
}

func (h *Handler) Overview(c *gin.Context) {
	v, err := h.uc.Overview(c.Request.Context())
	if err != nil {
		httputil.Error(c, http.StatusInternalServerError, err.Error())
		return
	}
	httputil.OK(c, v)
}

// EventsFeed is what happened lately, newest first. ?limit=
func (h *Handler) EventsFeed(c *gin.Context) {
	v, err := h.uc.EventsFeed(c.Request.Context(), feed.Limit(c.Query("limit")))
	if err != nil {
		httputil.Error(c, http.StatusInternalServerError, err.Error())
		return
	}
	httputil.OK(c, v)
}
