package http

import (
	"errors"
	"net/http"
	"strconv"

	"github.com/gin-gonic/gin"

	"github.com/nasnet-community/nasnet-panel-linux/internal/network/usecase"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/feed"
)

// Overview is the router's dashboard.
func (h *Handler) Overview(c *gin.Context) {
	v, err := h.uc.Overview(c.Request.Context())
	if err != nil {
		fail(c, http.StatusInternalServerError, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"success": true, "data": v})
}

// History is traffic by the hour. ?hours= goes up to 35 days.
func (h *Handler) History(c *gin.Context) {
	hours, _ := strconv.Atoi(c.Query("hours"))
	v, err := h.uc.History(c.Request.Context(), hours)
	if err != nil {
		fail(c, http.StatusInternalServerError, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"success": true, "data": v})
}

// EventsFeed is what happened lately, newest first.
func (h *Handler) EventsFeed(c *gin.Context) {
	v, err := h.uc.EventsFeed(c.Request.Context(), feed.Limit(c.Query("limit")))
	if err != nil {
		fail(c, http.StatusInternalServerError, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"success": true, "data": v})
}

// RetryVPN tries a VPN that is down again now. The answer comes before the VPN's.
func (h *Handler) RetryVPN(c *gin.Context) {
	v, err := h.uc.RetryVPN(c.Request.Context())
	if err != nil {
		code := http.StatusInternalServerError
		if errors.Is(err, usecase.ErrNoVPNOn) {
			code = http.StatusConflict
		}
		fail(c, code, err)
		return
	}
	c.JSON(http.StatusAccepted, gin.H{"success": true, "data": v})
}
