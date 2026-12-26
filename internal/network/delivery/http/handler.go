package http

import (
	"errors"
	"io"
	"io/fs"
	"net"
	"net/http"

	"github.com/gin-gonic/gin"
	auditDomain "github.com/nasnet-community/nasnet-panel-linux/internal/audit/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/network/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/network/usecase"
)

type Handler struct {
	uc         usecase.NetworkUsecase
	routerMode bool
	audit      auditDomain.AuditLogUsecase
}

// routerMode is captured at construction (off = 404)
func NewHandler(uc usecase.NetworkUsecase, routerMode bool) *Handler {
	return &Handler{uc: uc, routerMode: routerMode}
}

func (h *Handler) SetAuditUC(uc auditDomain.AuditLogUsecase) { h.audit = uc }

func (h *Handler) RegisterRoutes(rg *gin.RouterGroup) {
	n := rg.Group("/network")
	n.Use(h.requireRouterMode)
	{
		n.GET("/interfaces", h.ListInterfaces)
		n.PUT("/interfaces/:key", h.SetLabel)
		n.POST("/interfaces/:key/identify", h.Identify)
		n.GET("/state", h.State)
		n.GET("/groups", h.Groups)
		n.POST("/plan", h.Plan)
		n.POST("/apply", h.Apply)
		n.POST("/confirm", h.Confirm)
		n.POST("/rollback", h.Rollback)

		// The dashboard. Reads only, but for the retry.
		n.GET("/overview", h.Overview)
		n.GET("/history", h.History)
		n.GET("/events-feed", h.EventsFeed)
		n.POST("/vpn/retry", h.RetryVPN)

		n.POST("/setup/plan", h.PlanSetup)
		n.POST("/setup/apply", h.ApplySetup)
		n.GET("/setup/run", h.SetupRun)
		n.GET("/setup/current", h.CurrentSetup)
		n.POST("/setup/confirm", h.ConfirmSetup)
		n.POST("/setup/undo", h.UndoSetup)

		n.GET("/lan", h.GetLAN)
		n.PUT("/lan", h.UpdateLAN)
		n.GET("/lan/devices", h.ListDevices)
		n.PUT("/lan/devices/:mac/label", h.SetDeviceLabel)

		h.registerDNSRoutes(n)
		h.registerDomesticListRoutes(n)
		h.registerDetectRoutes(n)

		n.GET("/wifi/radios", h.ListRadios)
		n.GET("/wifi/:key/password", h.WifiPassword)
		n.PUT("/wifi/ap", h.EnableAP)
		n.DELETE("/wifi/ap", h.DisableAP)
		// Networks next to the home's own. Not under /wifi, where a card's key goes.
		n.GET("/wifi-networks", h.ListWifiNetworks)
		n.GET("/wifi-networks/clients", h.WifiClients)
		n.POST("/wifi-networks", h.AddWifiNetwork)
		n.PUT("/wifi-networks/:id", h.UpdateWifiNetwork)
		n.DELETE("/wifi-networks/:id", h.DeleteWifiNetwork)
		n.GET("/wifi-networks/:id/password", h.WifiNetworkPassword)
		n.DELETE("/wifi/:key", h.DisableWifi)
		n.POST("/wifi/scan/:key", h.ScanWifi)
		n.POST("/wifi/connect/:key", h.ConnectWifi)
		// Enable, use and disable touch packets, and so do an edit or a delete of
		// one that is on. Role changes redistribute flows, the rest is storage.
		n.GET("/vpn/profiles", h.ListVPNProfiles)
		n.POST("/vpn/profiles", h.CreateVPNProfile)
		n.PUT("/vpn/profiles/:id", h.UpdateVPNProfile)
		n.DELETE("/vpn/profiles/:id", h.DeleteVPNProfile)
		n.POST("/vpn/parse", h.ParseVPNInput)
		n.POST("/vpn/keypair", h.GenerateVPNKeypair)
		n.POST("/vpn/profiles/:id/enable", h.EnableVPNProfile)
		n.POST("/vpn/profiles/:id/use", h.UseVPNProfile)
		n.POST("/vpn/profiles/:id/disable", h.DisableVPNProfile)
		n.PATCH("/vpn/profiles/:id/role", h.SetVPNProfileRole)
		n.POST("/vpn/profiles/:id/traffic/reset", h.ResetVPNTraffic)
		n.PATCH("/vpn/profiles/:id/transport", h.SetVPNProfileTransport)
		n.PATCH("/vpn/pool/strategy", h.SetPoolStrategy)
		n.PATCH("/vpn/pool/order", h.SetPoolOrder)
		n.GET("/vpn/status", h.VPNStatus)
		// The free NasNet VPN. A claim only fetches and stores it.
		n.GET("/vpn/nasnet", h.NasNetVPN)
		n.POST("/vpn/nasnet/claim", h.ClaimNasNetVPN)
		n.DELETE("/vpn/nasnet", h.StopNasNetVPN)

		// The probe ladder. Assembly only — never dials.
		n.GET("/health", h.Health)
		n.PUT("/uplinks/:ifname/force", h.SetUplinkForce)

		// The flow page. Read-only: nothing here touches a packet.
		n.GET("/flow", h.FlowGraph)
		n.POST("/flow/trace", h.TraceFlow)
		n.GET("/flow/conns", h.FlowConns)
		n.GET("/flow/events", h.FlowEvents)

		n.GET("/port-forwards", h.ListPortForwards)
		n.POST("/port-forwards", h.CreatePortForward)
		n.PUT("/port-forwards/:id", h.UpdatePortForward)
		n.DELETE("/port-forwards/:id", h.DeletePortForward)

		// Upstream port mapping: this box as the UPnP/NAT-PMP/PCP client.
		n.GET("/portmap/status", h.PortMapStatus)
		n.POST("/portmap/probe", h.ForcePortMapProbe)
		n.GET("/portmap/rules", h.ListPortMapRules)
		n.POST("/portmap/rules", h.CreatePortMapRule)
		n.PUT("/portmap/rules/:id", h.UpdatePortMapRule)
		n.DELETE("/portmap/rules/:id", h.DeletePortMapRule)
	}
}

func (h *Handler) requireRouterMode(c *gin.Context) {
	if !h.routerMode {
		c.AbortWithStatusJSON(http.StatusNotFound,
			gin.H{"success": false, "error": "router mode is not enabled"})
		return
	}
	c.Next()
}

// An older router unit ran the panel unprivileged; say how to fix it.
const permissionHint = "the panel service is not allowed to change the network; run nasnet on the router to repair it"

func fail(c *gin.Context, code int, err error) {
	msg := err.Error()
	if errors.Is(err, fs.ErrPermission) {
		msg += " (" + permissionHint + ")"
	}
	c.JSON(code, gin.H{"success": false, "error": msg})
}

func (h *Handler) ListInterfaces(c *gin.Context) {
	views, err := h.uc.Enumerate(c.Request.Context())
	if err != nil {
		fail(c, http.StatusInternalServerError, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"success": true, "data": views})
}

func (h *Handler) State(c *gin.Context) {
	st, err := h.uc.State(c.Request.Context())
	if err != nil {
		fail(c, http.StatusInternalServerError, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"success": true, "data": st})
}

func (h *Handler) Groups(c *gin.Context) {
	groups, err := h.uc.Groups(c.Request.Context())
	if err != nil {
		fail(c, http.StatusInternalServerError, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"success": true, "data": groups})
}

// SetLabel edits operator text only. Roles change through plan/apply so they
// pass validation and the dead-man.
func (h *Handler) SetLabel(c *gin.Context) {
	var body struct {
		Label string `json:"label"`
	}
	if err := c.ShouldBindJSON(&body); err != nil {
		fail(c, http.StatusBadRequest, err)
		return
	}
	if err := h.uc.SetLabel(c.Request.Context(), c.Param("key"), body.Label); err != nil {
		fail(c, http.StatusBadRequest, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"success": true})
}

// Identify is a UI affordance (blink the port); stage 1 has nothing to blink.
func (h *Handler) Identify(c *gin.Context) {
	c.JSON(http.StatusNotImplemented,
		gin.H{"success": false, "error": "identify is not available in stage 1"})
}

// CallerOf reads the connection itself: a forwarded-for header can say anything.
func CallerOf(c *gin.Context) domain.Caller {
	caller := domain.Caller{Host: c.Request.Host}
	if host, _, err := net.SplitHostPort(c.Request.RemoteAddr); err == nil {
		caller.Peer = host
	}
	if a, ok := c.Request.Context().Value(http.LocalAddrContextKey).(net.Addr); ok {
		if host, _, err := net.SplitHostPort(a.String()); err == nil {
			caller.Local = host
		}
	}
	return caller
}

func (h *Handler) Plan(c *gin.Context) {
	var req domain.ChangeRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		fail(c, http.StatusBadRequest, err)
		return
	}
	req.Caller = CallerOf(c)
	view, err := h.uc.Plan(c.Request.Context(), req)
	if err != nil {
		fail(c, http.StatusInternalServerError, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"success": true, "data": view})
}

// Apply validates first and 400s with the verdicts, so the UI names the rule.
func (h *Handler) Apply(c *gin.Context) {
	var req domain.ChangeRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		fail(c, http.StatusBadRequest, err)
		return
	}
	req.Caller = CallerOf(c)

	plan, err := h.uc.Plan(c.Request.Context(), req)
	if err != nil {
		fail(c, http.StatusInternalServerError, err)
		return
	}
	if domain.Rejected(plan.Verdicts) {
		c.JSON(http.StatusBadRequest, gin.H{
			"success": false, "error": "validation failed", "verdicts": plan.Verdicts,
		})
		return
	}

	view, err := h.uc.Apply(c.Request.Context(), req)
	if err != nil {
		fail(c, http.StatusInternalServerError, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"success": true, "data": view, "verdicts": plan.Verdicts})
}

// Confirm accepts an empty body: the box may have re-addressed itself mid-apply,
// so the UI polls both addresses and can't always know the plan id.
func (h *Handler) Confirm(c *gin.Context) {
	var body struct {
		PlanID uint `json:"plan_id"`
	}
	_ = c.ShouldBindJSON(&body) // empty body is valid

	if err := h.uc.Confirm(domain.WithCaller(c.Request.Context(), CallerOf(c)), body.PlanID); err != nil {
		code := http.StatusBadRequest
		if errors.Is(err, domain.ErrStillApplying) {
			code = http.StatusConflict // ask again in a moment
		}
		fail(c, code, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"success": true})
}

func (h *Handler) Rollback(c *gin.Context) {
	var body struct {
		PlanID uint `json:"plan_id"`
	}
	if err := c.ShouldBindJSON(&body); err != nil && !errors.Is(err, io.EOF) {
		fail(c, http.StatusBadRequest, err)
		return
	}
	if err := h.uc.RollbackPlan(c.Request.Context(), body.PlanID); err != nil {
		fail(c, http.StatusBadRequest, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"success": true})
}
