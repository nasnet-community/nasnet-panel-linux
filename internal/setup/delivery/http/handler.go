// Package http serves the panel's setup state and the VPN server setup.
package http

import (
	"errors"
	"fmt"
	"net"
	"net/http"
	"strconv"
	"time"

	"github.com/gin-gonic/gin"

	"github.com/nasnet-community/nasnet-panel-linux/internal/audit"
	networkHttp "github.com/nasnet-community/nasnet-panel-linux/internal/network/delivery/http"
	networkDomain "github.com/nasnet-community/nasnet-panel-linux/internal/network/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/setup/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/setup/usecase"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/httputil"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/logger"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/ratelimit"
)

const (
	maxConfirmBody = 4096
	// confirmFloor is how long every refused confirm takes, whatever the reason.
	confirmFloor = 300 * time.Millisecond

	confirmRefused = "This can't be confirmed any more. Open the setup page again."
	confirmEarly   = "The router is still working on it. Try again in a moment."
	readFailed     = "The setup couldn't be read. Try again."
)

type Handler struct {
	state   *usecase.StateService
	server  *usecase.ServerSetup
	address *usecase.AddressService
	confirm domain.Confirmer // nil on a VPN server
	limiter *ratelimit.LoginLimiter
	floor   time.Duration
}

func NewHandler(state *usecase.StateService, server *usecase.ServerSetup, address *usecase.AddressService, confirm domain.Confirmer) *Handler {
	return &Handler{state: state, server: server, address: address, confirm: confirm, limiter: ratelimit.NewLoginLimiter(), floor: confirmFloor}
}

// RegisterRoutes goes on the admin group.
func (h *Handler) RegisterRoutes(rg *gin.RouterGroup) {
	g := rg.Group("/setup")
	g.GET("", h.Get)
	g.PUT("/mode", h.SetMode)
	g.PUT("/wizard", h.SetWizard)

	s := g.Group("/server")
	s.GET("/address", h.Address)
	s.POST("/domain", h.Domain)
	s.POST("/plan", h.Plan)
	s.POST("/apply", h.Apply)
	s.GET("/run", h.Run)
	s.GET("/first", h.First)
	s.POST("/open-port", h.OpenPort)
	s.POST("/certificate", h.Certificate)
}

// RegisterPublicRoutes: the phone or laptop that confirms may have lost its
// login together with the panel's old address.
func (h *Handler) RegisterPublicRoutes(rg *gin.RouterGroup) {
	rg.POST("/setup/confirm", h.Confirm)
}

func actor(c *gin.Context) domain.Actor {
	a := audit.FromGinContext(c)
	return domain.Actor{Name: a.ActorName, IP: a.IPAddress, RequestID: a.RequestID}
}

// openedAt is the panel's URL as this browser sees it.
func openedAt(c *gin.Context) string {
	scheme := "http"
	if c.Request.TLS != nil || c.GetHeader("X-Forwarded-Proto") == "https" {
		scheme = "https"
	}
	return scheme + "://" + c.Request.Host
}

// GET /setup
func (h *Handler) Get(c *gin.Context) {
	v, err := h.state.View(c.Request.Context())
	h.answer(c, v, err)
}

// PUT /setup/mode
func (h *Handler) SetMode(c *gin.Context) {
	var req struct {
		Mode domain.Mode `json:"mode"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		httputil.Error(c, http.StatusBadRequest, domain.ErrBadMode.Error())
		return
	}
	v, err := h.state.SetMode(c.Request.Context(), req.Mode, actor(c))
	h.answer(c, v, err)
}

// PUT /setup/wizard
func (h *Handler) SetWizard(c *gin.Context) {
	var req struct {
		Wizard domain.WizardState `json:"wizard"`
		Step   *string            `json:"step"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		httputil.Error(c, http.StatusBadRequest, domain.ErrBadWizard.Error())
		return
	}
	v, err := h.state.SetWizard(c.Request.Context(), req.Wizard, req.Step, actor(c))
	h.answer(c, v, err)
}

func (h *Handler) answer(c *gin.Context, v domain.View, err error) {
	switch {
	case err == nil:
		httputil.OK(c, v)
	case errors.Is(err, domain.ErrOnlyByDone):
		httputil.Error(c, http.StatusConflict, err.Error())
	case errors.Is(err, domain.ErrBadMode), errors.Is(err, domain.ErrBadWizard), errors.Is(err, domain.ErrBadStep):
		httputil.Error(c, http.StatusBadRequest, err.Error())
	default:
		logger.GetLogger().WithError(err).Error("[Setup] The setup state failed")
		httputil.Error(c, http.StatusInternalServerError, readFailed)
	}
}

// caller is who the attempts are counted for. A client can write anything in
// X-Forwarded-For, so it counts only when a proxy on this machine sent it.
func caller(c *gin.Context) string {
	ip := c.RemoteIP()
	if parsed := net.ParseIP(ip); parsed != nil && parsed.IsLoopback() {
		return c.ClientIP()
	}
	return ip
}

// POST /setup/confirm, without a login. It answers yes or no and nothing else.
func (h *Handler) Confirm(c *gin.Context) {
	start, who := time.Now(), caller(c)
	c.Header("Cache-Control", "no-store")
	// There is no user name here, and an empty one would be shared by everybody:
	// a stranger's guesses would lock the owner out.
	if ok, wait := h.limiter.Check(who, who); !ok {
		httputil.Error(c, http.StatusTooManyRequests, fmt.Sprintf("too many attempts, try again in %d seconds", int(wait.Seconds())))
		return
	}
	var req struct {
		Token string `json:"token"`
	}
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, maxConfirmBody)
	bad := c.ShouldBindJSON(&req) != nil || req.Token == ""

	err := networkDomain.ErrNothingWaiting
	if h.confirm != nil {
		// A bad body asks with an empty token, so it takes the same road.
		if bad {
			req.Token = ""
		}
		err = h.confirm.ConfirmByToken(networkDomain.WithCaller(c.Request.Context(), networkHttp.CallerOf(c)), req.Token)
		if err == nil && bad {
			err = networkDomain.ErrWrongToken
		}
	}
	if err == nil {
		h.limiter.Reset(who, who)
		httputil.OK(c, gin.H{"kept": true})
		return
	}

	status, message := http.StatusForbidden, confirmRefused
	switch {
	case errors.Is(err, networkDomain.ErrStillApplying): // first, it is an ErrNothingWaiting too
		status, message = http.StatusConflict, confirmEarly
	case errors.Is(err, networkDomain.ErrKeepFromHome): // the token is right, so this is no guess
		status, message = http.StatusConflict, err.Error()
	case errors.Is(err, networkDomain.ErrNothingWaiting):
		status = http.StatusGone
	case !errors.Is(err, networkDomain.ErrWrongToken):
		logger.GetLogger().WithError(err).Error("[Setup] Confirming the setup failed")
		status = http.StatusInternalServerError
	}
	if status != http.StatusConflict {
		h.limiter.RecordFailure(who, who)
	}
	select {
	case <-time.After(h.floor - time.Since(start)):
	case <-c.Request.Context().Done():
	}
	httputil.Error(c, status, message)
}

// GET /setup/server/address
func (h *Handler) Address(c *gin.Context) {
	httputil.OK(c, h.address.Address(c.Request.Context()))
}

// POST /setup/server/domain
func (h *Handler) Domain(c *gin.Context) {
	var req struct {
		Domain string `json:"domain"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		httputil.Error(c, http.StatusBadRequest, "domain is required")
		return
	}
	httputil.OK(c, h.address.CheckDomain(c.Request.Context(), req.Domain))
}

// POST /setup/server/plan
func (h *Handler) Plan(c *gin.Context) {
	var req domain.ServerSetupRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		httputil.Error(c, http.StatusBadRequest, "invalid request")
		return
	}
	plan, err := h.server.Plan(c.Request.Context(), req)
	if err != nil {
		logger.GetLogger().WithError(err).Error("[Setup] Planning the VPN server setup failed")
		httputil.Error(c, http.StatusInternalServerError, "The plan couldn't be made. Try again.")
		return
	}
	httputil.OK(c, plan)
}

// POST /setup/server/apply
func (h *Handler) Apply(c *gin.Context) {
	var req domain.ServerSetupRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		httputil.Error(c, http.StatusBadRequest, "invalid request")
		return
	}
	run, plan, err := h.server.Apply(c.Request.Context(), req, actor(c), openedAt(c))
	switch {
	case err == nil:
		httputil.JSON(c, http.StatusAccepted, run)
	case errors.Is(err, domain.ErrRunning), errors.Is(err, domain.ErrCertificate):
		httputil.Error(c, http.StatusConflict, err.Error())
	case errors.Is(err, domain.ErrRejected):
		c.JSON(http.StatusBadRequest, gin.H{"success": false, "error": err.Error(), "verdicts": plan.Verdicts})
	default:
		logger.GetLogger().WithError(err).Error("[Setup] Starting the VPN server setup failed")
		httputil.Error(c, http.StatusInternalServerError, "The setup couldn't start. Try again.")
	}
}

// GET /setup/server/run
func (h *Handler) Run(c *gin.Context) { httputil.OK(c, h.server.Run()) }

// GET /setup/server/first?subscription_id=
func (h *Handler) First(c *gin.Context) {
	id, err := strconv.ParseUint(c.Query("subscription_id"), 10, 32)
	if err != nil || id == 0 {
		httputil.Error(c, http.StatusBadRequest, "subscription_id is required")
		return
	}
	out, err := h.server.First(c.Request.Context(), uint(id))
	switch {
	case err == nil:
		httputil.OK(c, out)
	case errors.Is(err, domain.ErrNoSuchPerson):
		httputil.Error(c, http.StatusNotFound, err.Error())
	default:
		logger.GetLogger().WithError(err).Error("[Setup] Looking for the first phone failed")
		httputil.Error(c, http.StatusInternalServerError, readFailed)
	}
}

// POST /setup/server/open-port
func (h *Handler) OpenPort(c *gin.Context) {
	var req domain.OpenPortRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		httputil.Error(c, http.StatusBadRequest, "invalid request")
		return
	}
	if (req.InboundID == 0) == (req.TunnelID == 0) {
		httputil.Error(c, http.StatusBadRequest, "one of inbound_id and tunnel_id is required")
		return
	}
	out, err := h.server.OpenPort(c.Request.Context(), req, actor(c))
	switch {
	case err == nil:
		httputil.OK(c, out)
	case errors.Is(err, domain.ErrNoSuchPort):
		httputil.Error(c, http.StatusNotFound, err.Error())
	case errors.Is(err, domain.ErrOtherServer), errors.Is(err, domain.ErrRunning):
		httputil.Error(c, http.StatusConflict, err.Error())
	default:
		logger.GetLogger().WithError(err).Error("[Setup] Opening a port failed")
		httputil.Error(c, http.StatusInternalServerError, "The port couldn't be opened. Try again.")
	}
}

// POST /setup/server/certificate
func (h *Handler) Certificate(c *gin.Context) {
	refuse := func(r domain.RunError) {
		if r.Params == nil {
			r.Params = map[string]any{}
		}
		c.JSON(http.StatusBadRequest, gin.H{"success": false, "error": r.Message, "key": r.Key, "params": r.Params})
	}
	var req struct {
		Domain string `json:"domain"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		refuse(domain.RunError{Message: "invalid request"})
		return
	}
	out, refused, err := h.server.Certificate(req.Domain)
	switch {
	case refused != nil:
		refuse(*refused)
	case err == nil:
		httputil.OK(c, out)
	case errors.Is(err, domain.ErrRunning), errors.Is(err, domain.ErrCertificate):
		httputil.Error(c, http.StatusConflict, err.Error())
	default:
		logger.GetLogger().WithError(err).Error("[Setup] Making the certificate failed")
		httputil.Error(c, http.StatusInternalServerError, "The certificate couldn't be made. Try again.")
	}
}
