package http

import (
	"encoding/json"
	"errors"
	"net/http"
	"strconv"

	"github.com/gin-gonic/gin"
	"github.com/nasnet-community/nasnet-panel-linux/internal/audit"
	auditDomain "github.com/nasnet-community/nasnet-panel-linux/internal/audit/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/network/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/network/usecase"
)

// wifiAPRequest is the enable-AP body. The PSK binds here and only here: the
// model's json:"-" keeps it out of responses, which also stops it binding in.
// An empty PSK on an edit keeps the stored one.
type wifiAPRequest struct {
	InterfaceID uint   `json:"interface_id" binding:"required"`
	SSID        string `json:"ssid" binding:"required"`
	PSK         string `json:"psk"`
	// An empty band keeps the one the card has.
	Band      string `json:"band"`
	Hidden    bool   `json:"hidden"`
	BothBands bool   `json:"both_bands"`
	// SSID5G gives 5 GHz a name of its own.
	SSID5G string `json:"ssid_5g"`
}

// wifiNetworkRequest is an added network. Its password binds only here, like above.
type wifiNetworkRequest struct {
	SSID    string `json:"ssid" binding:"required"`
	PSK     string `json:"psk"`
	Band    string `json:"band" binding:"required"`
	Route   string `json:"route" binding:"required"`
	Hidden  bool   `json:"hidden"`
	Guest   bool   `json:"guest"`
	Enabled bool   `json:"enabled"`
}

type wifiConnectRequest struct {
	SSID string `json:"ssid" binding:"required"`
	PSK  string `json:"psk"`
}

func (h *Handler) ListRadios(c *gin.Context) {
	radios, err := h.uc.Radios(c.Request.Context())
	if err != nil {
		fail(c, http.StatusInternalServerError, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"success": true, "data": radios})
}

func (h *Handler) EnableAP(c *gin.Context) {
	var req wifiAPRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		fail(c, http.StatusBadRequest, err)
		return
	}
	verdicts, view, err := h.uc.EnableAP(c.Request.Context(), domain.WifiConfig{
		InterfaceID: req.InterfaceID, SSID: req.SSID, PSK: req.PSK,
		Band: req.Band, Hidden: req.Hidden, BothBands: req.BothBands, SSID5G: req.SSID5G,
	})
	answerWifi(c, verdicts, view, err)
}

func answerWifi(c *gin.Context, verdicts []domain.Verdict, view *usecase.ApplyView, err error) {
	if err != nil {
		fail(c, http.StatusBadRequest, err)
		return
	}
	if view == nil {
		c.JSON(http.StatusBadRequest, gin.H{"success": false,
			"error": "validation failed", "verdicts": verdicts})
		return
	}
	// Warnings ride the happy path, same as every other apply
	c.JSON(http.StatusOK, gin.H{"success": true, "data": view, "verdicts": verdicts})
}

// WifiPassword gives the password out for the join code, and writes down who
// asked. Without the log there is no answer.
func (h *Handler) WifiPassword(c *gin.Context) {
	if h.audit == nil {
		fail(c, http.StatusServiceUnavailable, errors.New("the activity log is not available"))
		return
	}
	view, err := h.uc.WifiPassword(c.Request.Context(), c.Param("key"))
	h.givePassword(c, gin.H{"interface": c.Param("key")}, view, err)
}

func (h *Handler) givePassword(c *gin.Context, of gin.H, view *usecase.WifiPasswordView, err error) {
	if err != nil {
		fail(c, http.StatusNotFound, err)
		return
	}
	of["ssid"] = view.SSID
	asked, _ := json.Marshal(of)
	ac := audit.FromGinContext(c)
	h.audit.Log(c.Request.Context(), &auditDomain.AuditLog{
		Action: string(auditDomain.AuditNetworkViewWifiPassword), ActorID: ac.ActorID, ActorName: ac.ActorName,
		EntityType: "wifi", NewValues: string(asked),
		IPAddress: ac.IPAddress, RequestID: ac.RequestID, Source: "http",
	})
	c.Header("Cache-Control", "no-store")
	c.JSON(http.StatusOK, gin.H{"success": true, "data": view})
}

func (h *Handler) ListWifiNetworks(c *gin.Context) {
	nets, err := h.uc.ListWifiNetworks(c.Request.Context())
	if err != nil {
		fail(c, http.StatusInternalServerError, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"success": true, "data": nets})
}

func (h *Handler) WifiClients(c *gin.Context) {
	on, err := h.uc.WifiClients(c.Request.Context())
	if err != nil {
		fail(c, http.StatusInternalServerError, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"success": true, "data": on})
}

func (h *Handler) AddWifiNetwork(c *gin.Context) { h.saveWifiNetwork(c, 0) }

func (h *Handler) UpdateWifiNetwork(c *gin.Context) {
	if id, ok := wifiNetworkID(c); ok {
		h.saveWifiNetwork(c, id)
	}
}

func (h *Handler) saveWifiNetwork(c *gin.Context, id uint) {
	var req wifiNetworkRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		fail(c, http.StatusBadRequest, err)
		return
	}
	verdicts, view, err := h.uc.SaveWifiNetwork(c.Request.Context(), domain.WifiNetwork{ID: id,
		SSID: req.SSID, PSK: req.PSK, Band: req.Band, Route: req.Route, Hidden: req.Hidden, Guest: req.Guest, Enabled: req.Enabled})
	answerWifi(c, verdicts, view, err)
}

func (h *Handler) DeleteWifiNetwork(c *gin.Context) {
	id, ok := wifiNetworkID(c)
	if !ok {
		return
	}
	view, err := h.uc.DeleteWifiNetwork(c.Request.Context(), id)
	if err != nil {
		fail(c, http.StatusBadRequest, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"success": true, "data": view})
}

func (h *Handler) WifiNetworkPassword(c *gin.Context) {
	if h.audit == nil {
		fail(c, http.StatusServiceUnavailable, errors.New("the activity log is not available"))
		return
	}
	id, ok := wifiNetworkID(c)
	if !ok {
		return
	}
	view, err := h.uc.WifiNetworkPassword(c.Request.Context(), id)
	h.givePassword(c, gin.H{"network": id}, view, err)
}

func wifiNetworkID(c *gin.Context) (uint, bool) {
	id, err := strconv.ParseUint(c.Param("id"), 10, 32)
	if err != nil || id == 0 {
		fail(c, http.StatusBadRequest, errors.New("no such Wi-Fi network"))
		return 0, false
	}
	return uint(id), true
}

// DisableAP turns the home Wi-Fi off, whichever cards make it.
func (h *Handler) DisableAP(c *gin.Context) {
	view, err := h.uc.DisableHomeWifi(c.Request.Context())
	if err != nil {
		fail(c, http.StatusBadRequest, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"success": true, "data": view})
}

func (h *Handler) DisableWifi(c *gin.Context) {
	view, err := h.uc.DisableWifi(c.Request.Context(), c.Param("key"))
	if err != nil {
		fail(c, http.StatusBadRequest, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"success": true, "data": view})
}

func (h *Handler) ScanWifi(c *gin.Context) {
	nets, err := h.uc.ScanWifi(c.Request.Context(), c.Param("key"))
	if err != nil {
		fail(c, http.StatusBadRequest, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"success": true, "data": nets})
}

func (h *Handler) ConnectWifi(c *gin.Context) {
	var req wifiConnectRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		fail(c, http.StatusBadRequest, err)
		return
	}
	view, err := h.uc.ConnectWifi(c.Request.Context(), c.Param("key"), req.SSID, req.PSK)
	if err != nil {
		fail(c, http.StatusBadRequest, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"success": true, "data": view})
}
