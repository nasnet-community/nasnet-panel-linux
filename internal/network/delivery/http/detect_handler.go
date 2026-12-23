package http

import (
	"errors"
	"io"
	"net/http"
	"net/netip"

	"github.com/gin-gonic/gin"
	"github.com/nasnet-community/nasnet-panel-linux/internal/network/usecase"
)

type detectRequest struct {
	Force bool `json:"force"`
}

type setupWifiScanRequest struct {
	InterfaceID uint `json:"interface_id" binding:"required"`
}

type setupWifiJoinRequest struct {
	InterfaceID uint   `json:"interface_id" binding:"required"`
	SSID        string `json:"ssid" binding:"required"`
	PSK         string `json:"psk"`
}

func (h *Handler) registerDetectRoutes(n *gin.RouterGroup) {
	n.POST("/setup/detect", h.StartDetect)
	n.GET("/setup/detect", h.DetectState)
	n.POST("/setup/wifi/scan", h.ScanSetupWifi)
	n.POST("/setup/wifi/join", h.JoinSetupWifi)
	n.DELETE("/setup/wifi/join", h.LeaveSetupWifi)
}

// browserAddr is where the request really came from. The forwarded address only
// counts when a proxy on this box passed it on.
func browserAddr(c *gin.Context) string {
	// ParseAddr keeps the %eth0 of a link-local peer; that names its port
	ip, err := netip.ParseAddr(c.RemoteIP())
	if err == nil && !ip.IsLoopback() {
		return ip.String()
	}
	return c.ClientIP()
}

func failDetect(c *gin.Context, code int, err error) {
	if errors.Is(err, usecase.ErrDetectBusy) {
		code = http.StatusConflict
	}
	fail(c, code, err)
}

func (h *Handler) StartDetect(c *gin.Context) {
	var req detectRequest
	// No body at all means the defaults
	if err := c.ShouldBindJSON(&req); err != nil && !errors.Is(err, io.EOF) {
		fail(c, http.StatusBadRequest, err)
		return
	}
	view, err := h.uc.StartDetect(c.Request.Context(), req.Force, browserAddr(c))
	if err != nil {
		failDetect(c, http.StatusInternalServerError, err)
		return
	}
	c.JSON(http.StatusAccepted, gin.H{"success": true, "data": view})
}

func (h *Handler) DetectState(c *gin.Context) {
	view, err := h.uc.DetectState(c.Request.Context(), browserAddr(c))
	if err != nil {
		fail(c, http.StatusInternalServerError, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"success": true, "data": view})
}

func (h *Handler) ScanSetupWifi(c *gin.Context) {
	var req setupWifiScanRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		fail(c, http.StatusBadRequest, err)
		return
	}
	nets, err := h.uc.ScanSetupWifi(c.Request.Context(), req.InterfaceID)
	if err != nil {
		failDetect(c, http.StatusBadRequest, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"success": true, "data": gin.H{"networks": nets}})
}

func (h *Handler) JoinSetupWifi(c *gin.Context) {
	var req setupWifiJoinRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		fail(c, http.StatusBadRequest, err)
		return
	}
	view, err := h.uc.JoinSetupWifi(c.Request.Context(), req.InterfaceID, req.SSID, req.PSK, browserAddr(c))
	if err != nil {
		failDetect(c, http.StatusBadRequest, err)
		return
	}
	c.JSON(http.StatusAccepted, gin.H{"success": true, "data": view})
}

func (h *Handler) LeaveSetupWifi(c *gin.Context) {
	if err := h.uc.LeaveSetupWifi(c.Request.Context()); err != nil {
		failDetect(c, http.StatusInternalServerError, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"success": true, "data": nil})
}
