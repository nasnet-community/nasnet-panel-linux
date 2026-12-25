// Package http serves the VPN server on a home router.
package http

import (
	"context"
	"errors"
	"net/http"
	"strconv"
	"strings"

	"github.com/gin-gonic/gin"

	"github.com/nasnet-community/nasnet-panel-linux/internal/homevpn/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/homevpn/usecase"
	networkHttp "github.com/nasnet-community/nasnet-panel-linux/internal/network/delivery/http"
	networkDomain "github.com/nasnet-community/nasnet-panel-linux/internal/network/domain"
	setupDomain "github.com/nasnet-community/nasnet-panel-linux/internal/setup/domain"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/httputil"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/logger"
)

// Service is the VPN server. Who asked is in the context, for the audit log.
// It refuses with a *usecase.Refused, a *domain.Problem or one of domain's Err values.
type Service interface {
	View(ctx context.Context) (domain.View, error)
	Run(ctx context.Context) (domain.Run, error)
	// LeaveRun forgets a set-up that failed or waits for a login. Twice is fine.
	LeaveRun(ctx context.Context) error

	// StartCheck ends a check that still runs and takes its place.
	StartCheck(ctx context.Context, req domain.CheckRequest, from networkDomain.Caller) (domain.CheckStarted, error)
	Check(ctx context.Context) (domain.Check, error)
	StopCheck(ctx context.Context) error

	SetUp(ctx context.Context, req domain.Request) (domain.Run, error)
	// Retry with an empty login goes on with the one in memory, if any.
	Retry(ctx context.Context, user string, login domain.Login) (domain.Run, error)
	TurnOn(ctx context.Context, on bool) (domain.View, error)
	// SetHost warns about a name that leads elsewhere, and takes it all the same.
	SetHost(ctx context.Context, host string) (domain.View, []networkDomain.Verdict, error)
	SearchSites(ctx context.Context) error
	Sites(ctx context.Context) (domain.SiteSearch, error)
	SetSite(ctx context.Context, name string) (domain.View, error)
	Remove(ctx context.Context, vps domain.OnVPS) (domain.Removed, error)
	// ForgetLeft ends the notice about a VPS that was silent. Twice is fine.
	ForgetLeft(ctx context.Context) error

	AddPerson(ctx context.Context, who domain.PersonRequest) (domain.NewPerson, error)
	ChangePerson(ctx context.Context, id uint, change domain.PersonChange) (domain.Person, error)
	NewLink(ctx context.Context, id uint) (domain.Link, error)
	PersonLink(ctx context.Context, id uint) (domain.Link, error)
	TurnPerson(ctx context.Context, id uint, on bool) (domain.Person, error)
	RemovePerson(ctx context.Context, id uint) error
	First(ctx context.Context, id uint) (setupDomain.FirstPhone, error)

	SetPanelAccess(ctx context.Context, homeOnly, confirmed bool, from networkDomain.Caller) (domain.PanelAccess, error)
}

// maxBody has room for a private key.
const maxBody = 64 << 10

const (
	unreadable = "this request couldn't be read"
	broken     = "Something went wrong here. Try again."
)

type Handler struct {
	s      Service
	router bool
}

// NewHandler answers 404 to everything when this panel is no router.
func NewHandler(s Service, router bool) *Handler { return &Handler{s: s, router: router} }

// RegisterRoutes goes on the admin group.
func (h *Handler) RegisterRoutes(rg *gin.RouterGroup) {
	g := rg.Group("/home-vpn", h.prepare)
	g.GET("", h.View)
	g.DELETE("", h.Remove)
	g.DELETE("/left", h.ForgetLeft)
	g.POST("/check", h.StartCheck)
	g.GET("/check", h.Check)
	g.DELETE("/check", h.StopCheck)
	g.GET("/run", h.Run)
	g.DELETE("/run", h.LeaveRun)
	g.POST("/set-up", h.SetUp)
	g.POST("/retry", h.Retry)
	g.PUT("/on", h.TurnOn)
	g.PUT("/host", h.SetHost)
	g.POST("/sites", h.SearchSites)
	g.GET("/sites", h.Sites)
	g.PUT("/site", h.SetSite)
	g.POST("/people", h.AddPerson)
	g.GET("/people/:id/link", h.PersonLink)
	g.PUT("/people/:id", h.TurnPerson)
	g.PATCH("/people/:id", h.ChangePerson)
	g.POST("/people/:id/new-link", h.NewLink)
	g.DELETE("/people/:id", h.RemovePerson)
	g.GET("/first", h.First)

	rg.PUT("/network/panel-access", h.prepare, h.SetPanelAccess)
}

func (h *Handler) prepare(c *gin.Context) {
	if !h.router {
		httputil.Error(c, http.StatusNotFound, "router mode is not enabled")
		c.Abort()
		return
	}
	c.Header("Cache-Control", "no-store") // links are as good as a password
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, maxBody)
}

func refuse(c *gin.Context, code int, message string) { httputil.Error(c, code, message) }

// read never repeats the parser's words: they can hold a piece of a login.
func read(c *gin.Context, into any) bool {
	if err := c.ShouldBindJSON(into); err != nil {
		refuse(c, http.StatusBadRequest, unreadable)
		return false
	}
	return true
}

func answer[T any](c *gin.Context, code int, v T, err error) {
	if err != nil {
		fail(c, err)
		return
	}
	httputil.JSON(c, code, v)
}

func fail(c *gin.Context, err error) {
	var refused *usecase.Refused
	var problem *domain.Problem
	switch {
	case errors.As(err, &refused):
		code := http.StatusConflict // only a yes is missing
		if networkDomain.Rejected(refused.Verdicts) {
			code = http.StatusBadRequest
		}
		c.JSON(code, gin.H{"success": false, "error": err.Error(), "verdicts": refused.Verdicts})
	case errors.As(err, &problem) && problem.Code != domain.CodeInternal:
		c.JSON(http.StatusConflict, gin.H{"success": false, "error": problem.Error(), "code": problem.Code, "params": problem.Params})
	case errors.Is(err, domain.ErrNotReady):
		refuse(c, http.StatusNotImplemented, err.Error())
	case errors.Is(err, domain.ErrNoSuchPerson):
		refuse(c, http.StatusNotFound, err.Error())
	case errors.Is(err, domain.ErrStopping):
		refuse(c, http.StatusServiceUnavailable, err.Error())
	case errors.Is(err, domain.ErrBusy), errors.Is(err, domain.ErrNetworkBusy), errors.Is(err, domain.ErrNotSetUp):
		refuse(c, http.StatusConflict, err.Error())
	default:
		logger.GetLogger().WithError(err).Error("[HomeVPN] A request failed")
		refuse(c, http.StatusInternalServerError, broken)
	}
}

// GET /home-vpn
func (h *Handler) View(c *gin.Context) {
	v, err := h.s.View(c.Request.Context())
	answer(c, http.StatusOK, v, err)
}

// GET /home-vpn/run
func (h *Handler) Run(c *gin.Context) {
	v, err := h.s.Run(c.Request.Context())
	answer(c, http.StatusOK, v, err)
}

// DELETE /home-vpn/run
func (h *Handler) LeaveRun(c *gin.Context) {
	if err := h.s.LeaveRun(c.Request.Context()); err != nil {
		fail(c, err)
		return
	}
	c.Status(http.StatusNoContent)
}

// POST /home-vpn/check
func (h *Handler) StartCheck(c *gin.Context) {
	var req domain.CheckRequest
	if !read(c, &req) {
		return
	}
	if !req.Kind.Valid() {
		refuse(c, http.StatusBadRequest, "kind is public_ip or vps")
		return
	}
	if min(req.Port, req.SSHPort) < 0 || max(req.Port, req.SSHPort) > 65535 { // 0 lets the panel choose
		refuse(c, http.StatusBadRequest, domain.SayBadPort)
		return
	}
	v, err := h.s.StartCheck(c.Request.Context(), req, networkHttp.CallerOf(c))
	answer(c, http.StatusAccepted, v, err)
}

// GET /home-vpn/check
func (h *Handler) Check(c *gin.Context) {
	v, err := h.s.Check(c.Request.Context())
	answer(c, http.StatusOK, v, err)
}

// DELETE /home-vpn/check
func (h *Handler) StopCheck(c *gin.Context) {
	answer[any](c, http.StatusOK, nil, h.s.StopCheck(c.Request.Context()))
}

// POST /home-vpn/set-up
func (h *Handler) SetUp(c *gin.Context) {
	var req domain.Request
	if !read(c, &req) {
		return
	}
	v, err := h.s.SetUp(c.Request.Context(), req)
	answer(c, http.StatusAccepted, v, err)
}

// POST /home-vpn/retry
func (h *Handler) Retry(c *gin.Context) {
	var req struct {
		Login struct {
			User string `json:"user"`
			domain.Login
		} `json:"login"`
	}
	if !read(c, &req) {
		return
	}
	v, err := h.s.Retry(c.Request.Context(), req.Login.User, req.Login.Login)
	answer(c, http.StatusAccepted, v, err)
}

// on reads {"on":…}. Leaving it out is no answer.
func on(c *gin.Context) (value, ok bool) {
	var req struct {
		On *bool `json:"on"`
	}
	if !read(c, &req) {
		return false, false
	}
	if req.On == nil {
		refuse(c, http.StatusBadRequest, "on is required")
		return false, false
	}
	return *req.On, true
}

// PUT /home-vpn/on
func (h *Handler) TurnOn(c *gin.Context) {
	if to, ok := on(c); ok {
		v, err := h.s.TurnOn(c.Request.Context(), to)
		answer(c, http.StatusOK, v, err)
	}
}

// PUT /home-vpn/host
func (h *Handler) SetHost(c *gin.Context) {
	var req struct {
		Host *string `json:"host"`
	}
	if !read(c, &req) {
		return
	}
	if req.Host == nil {
		refuse(c, http.StatusBadRequest, "host is required")
		return
	}
	v, verdicts, err := h.s.SetHost(c.Request.Context(), strings.TrimSpace(*req.Host))
	if err != nil || len(verdicts) == 0 {
		answer(c, http.StatusOK, v, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"success": true, "data": v, "verdicts": verdicts})
}

// POST /home-vpn/sites
func (h *Handler) SearchSites(c *gin.Context) {
	answer[any](c, http.StatusAccepted, nil, h.s.SearchSites(c.Request.Context()))
}

// GET /home-vpn/sites
func (h *Handler) Sites(c *gin.Context) {
	v, err := h.s.Sites(c.Request.Context())
	answer(c, http.StatusOK, v, err)
}

// name reads {"name":…}.
func name(c *gin.Context) (string, bool) {
	var req struct {
		Name string `json:"name"`
	}
	if !read(c, &req) {
		return "", false
	}
	req.Name = strings.TrimSpace(req.Name)
	if req.Name == "" {
		refuse(c, http.StatusBadRequest, "name is required")
	}
	return req.Name, req.Name != ""
}

// PUT /home-vpn/site
func (h *Handler) SetSite(c *gin.Context) {
	if site, ok := name(c); ok {
		v, err := h.s.SetSite(c.Request.Context(), site)
		answer(c, http.StatusOK, v, err)
	}
}

// DELETE /home-vpn
func (h *Handler) Remove(c *gin.Context) {
	var req domain.RemoveRequest
	if c.Request.ContentLength != 0 && !read(c, &req) {
		return
	}
	switch req.VPS {
	case "", domain.VPSClean, domain.VPSKeep:
	default:
		refuse(c, http.StatusBadRequest, "vps is clean or keep")
		return
	}
	v, err := h.s.Remove(c.Request.Context(), req.VPS)
	answer(c, http.StatusOK, v, err)
}

// DELETE /home-vpn/left
func (h *Handler) ForgetLeft(c *gin.Context) {
	if err := h.s.ForgetLeft(c.Request.Context()); err != nil {
		fail(c, err)
		return
	}
	c.Status(http.StatusNoContent)
}

// POST /home-vpn/people
func (h *Handler) AddPerson(c *gin.Context) {
	var who domain.PersonRequest
	if !read(c, &who) {
		return
	}
	if who.Name = strings.TrimSpace(who.Name); who.Name == "" {
		refuse(c, http.StatusBadRequest, "name is required")
		return
	}
	v, err := h.s.AddPerson(c.Request.Context(), who)
	answer(c, http.StatusCreated, v, err)
}

// PATCH /home-vpn/people/:id
func (h *Handler) ChangePerson(c *gin.Context) {
	id, ok := httputil.ParamUint(c, "id")
	if !ok {
		return
	}
	var change domain.PersonChange
	if read(c, &change) {
		v, err := h.s.ChangePerson(c.Request.Context(), id, change)
		answer(c, http.StatusOK, v, err)
	}
}

// POST /home-vpn/people/:id/new-link
func (h *Handler) NewLink(c *gin.Context) {
	if id, ok := httputil.ParamUint(c, "id"); ok {
		v, err := h.s.NewLink(c.Request.Context(), id)
		answer(c, http.StatusOK, v, err)
	}
}

// GET /home-vpn/people/:id/link
func (h *Handler) PersonLink(c *gin.Context) {
	if id, ok := httputil.ParamUint(c, "id"); ok {
		v, err := h.s.PersonLink(c.Request.Context(), id)
		answer(c, http.StatusOK, v, err)
	}
}

// PUT /home-vpn/people/:id
func (h *Handler) TurnPerson(c *gin.Context) {
	id, ok := httputil.ParamUint(c, "id")
	if !ok {
		return
	}
	if to, ok := on(c); ok {
		v, err := h.s.TurnPerson(c.Request.Context(), id, to)
		answer(c, http.StatusOK, v, err)
	}
}

// DELETE /home-vpn/people/:id
func (h *Handler) RemovePerson(c *gin.Context) {
	id, ok := httputil.ParamUint(c, "id")
	if !ok {
		return
	}
	if err := h.s.RemovePerson(c.Request.Context(), id); err != nil {
		fail(c, err)
		return
	}
	c.Status(http.StatusNoContent)
}

// GET /home-vpn/first?subscription_id=
func (h *Handler) First(c *gin.Context) {
	id, err := strconv.ParseUint(c.Query("subscription_id"), 10, 32)
	if err != nil || id == 0 {
		refuse(c, http.StatusBadRequest, "subscription_id is required")
		return
	}
	v, err := h.s.First(c.Request.Context(), uint(id))
	answer(c, http.StatusOK, v, err)
}

// PUT /network/panel-access
func (h *Handler) SetPanelAccess(c *gin.Context) {
	var req struct {
		HomeOnly  *bool `json:"home_only"`
		Confirmed bool  `json:"confirmed"`
	}
	if !read(c, &req) {
		return
	}
	if req.HomeOnly == nil {
		refuse(c, http.StatusBadRequest, "home_only is required")
		return
	}
	v, err := h.s.SetPanelAccess(c.Request.Context(), *req.HomeOnly, req.Confirmed, networkHttp.CallerOf(c))
	answer(c, http.StatusOK, v, err)
}
