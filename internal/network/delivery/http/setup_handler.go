package http

import (
	"errors"
	"net/http"

	"github.com/gin-gonic/gin"
	homevpn "github.com/nasnet-community/nasnet-panel-linux/internal/homevpn/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/network/domain"
)

func (h *Handler) setupRequest(c *gin.Context) (domain.SetupRequest, bool) {
	var req domain.SetupRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		// Not the parser's own words: they can repeat a piece of the body.
		fail(c, http.StatusBadRequest, errors.New("the setup couldn't be read"))
		return req, false
	}
	req.Caller = CallerOf(c)
	return req, true
}

// setupCode is 409 for "not now": the page asks again instead of showing an error.
func setupCode(err error) int {
	for _, busy := range []error{domain.ErrSetupRunning, domain.ErrChangeWaiting, domain.ErrNothingWaiting,
		domain.ErrKeepFromHome, homevpn.ErrBusy, homevpn.ErrNetworkBusy} {
		if errors.Is(err, busy) {
			return http.StatusConflict
		}
	}
	return http.StatusInternalServerError
}

func (h *Handler) PlanSetup(c *gin.Context) {
	req, ok := h.setupRequest(c)
	if !ok {
		return
	}
	view, err := h.uc.PlanSetup(c.Request.Context(), req)
	if err != nil {
		fail(c, http.StatusInternalServerError, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"success": true, "data": view})
}

// ApplySetup answers before the work is done: the page may lose this router on the way.
func (h *Handler) ApplySetup(c *gin.Context) {
	req, ok := h.setupRequest(c)
	if !ok {
		return
	}
	verdicts, run, err := h.uc.ApplySetup(c.Request.Context(), req)
	if err != nil {
		fail(c, setupCode(err), err)
		return
	}
	if run == nil {
		c.JSON(http.StatusBadRequest, gin.H{"success": false, "error": "validation failed", "verdicts": verdicts})
		return
	}
	c.JSON(http.StatusAccepted, gin.H{"success": true, "data": run})
}

func (h *Handler) SetupRun(c *gin.Context) {
	run, err := h.uc.SetupRun(c.Request.Context())
	if err != nil {
		fail(c, http.StatusInternalServerError, err)
		return
	}
	c.Header("Cache-Control", "no-store") // it can carry the one-time token
	c.JSON(http.StatusOK, gin.H{"success": true, "data": run})
}

func (h *Handler) CurrentSetup(c *gin.Context) {
	req, err := h.uc.CurrentSetup(c.Request.Context())
	if err != nil {
		fail(c, http.StatusInternalServerError, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"success": true, "data": req})
}

func (h *Handler) ConfirmSetup(c *gin.Context) {
	var body struct {
		PlanID uint `json:"plan_id"`
	}
	_ = c.ShouldBindJSON(&body) // empty body is valid
	if err := h.uc.ConfirmSetup(domain.WithCaller(c.Request.Context(), CallerOf(c)), body.PlanID); err != nil {
		fail(c, setupCode(err), err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"success": true})
}

func (h *Handler) UndoSetup(c *gin.Context) {
	run, err := h.uc.UndoSetup(c.Request.Context())
	if err != nil {
		fail(c, setupCode(err), err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"success": true, "data": run})
}
