package http

import (
	"errors"
	"net/http"
	"strconv"
	"strings"

	"github.com/gin-gonic/gin"
	homevpn "github.com/nasnet-community/nasnet-panel-linux/internal/homevpn/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/network/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/network/usecase"
	"gorm.io/gorm"
)

// Who is asked rides the confirm; everything else here applies at once.
func (h *Handler) registerDNSRoutes(n *gin.RouterGroup) {
	n.GET("/dns", h.DNS)
	n.GET("/dns/status", h.DNSStatus)
	n.PUT("/dns/servers", h.SetDNSServers)
	n.POST("/dns/servers/try", h.TryDNSServer)
	n.POST("/dns/test", h.TestDNS)
	n.DELETE("/dns/cache", h.ClearDNSCache)
	n.PUT("/dns/ad-block", h.SetAdBlock)
	n.POST("/dns/ad-block/refresh", h.RefreshAdList)
	n.POST("/dns/records", h.CreateDNSRecord)
	n.PUT("/dns/records/:id", h.UpdateDNSRecord)
	n.DELETE("/dns/records/:id", h.DeleteDNSRecord)
}

// sentence is what the reader needs of a refusal, without the error's own prefix.
func sentence(err error) error {
	return errors.New(strings.TrimPrefix(err.Error(), usecase.ErrValidationFailed.Error()+": "))
}

func dnsFail(c *gin.Context, err error) {
	switch {
	case errors.Is(err, usecase.ErrValidationFailed):
		fail(c, http.StatusBadRequest, sentence(err))
	case errors.Is(err, usecase.ErrNoHomeNetwork):
		fail(c, http.StatusBadRequest, err)
	case errors.Is(err, homevpn.ErrNetworkBusy):
		fail(c, http.StatusConflict, err)
	case errors.Is(err, gorm.ErrRecordNotFound):
		fail(c, http.StatusNotFound, errors.New("This name isn't in the list any more."))
	default:
		fail(c, http.StatusInternalServerError, err)
	}
}

func dnsDone(c *gin.Context, data any, err error) {
	if err != nil {
		dnsFail(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"success": true, "data": data})
}

func (h *Handler) DNS(c *gin.Context) {
	v, err := h.uc.DNS(c.Request.Context())
	dnsDone(c, v, err)
}

func (h *Handler) DNSStatus(c *gin.Context) {
	v, err := h.uc.DNSStatus(c.Request.Context())
	dnsDone(c, v, err)
}

func (h *Handler) SetDNSServers(c *gin.Context) {
	var req usecase.DNSChange
	if err := c.ShouldBindJSON(&req); err != nil {
		fail(c, http.StatusBadRequest, err)
		return
	}
	verdicts, view, err := h.uc.SetDNSServers(c.Request.Context(), req)
	switch {
	case errors.Is(err, usecase.ErrValidationFailed):
		c.JSON(http.StatusBadRequest, gin.H{"success": false, "error": "validation failed", "verdicts": verdicts})
	case errors.Is(err, usecase.ErrConfirmRequired):
		c.JSON(http.StatusConflict, gin.H{"success": false, "error": "confirmation required", "verdicts": verdicts})
	case err != nil:
		dnsFail(c, err)
	default:
		c.JSON(http.StatusOK, gin.H{"success": true, "data": view, "verdicts": verdicts})
	}
}

func (h *Handler) TryDNSServer(c *gin.Context) {
	var req struct {
		Group  domain.DNSGroup `json:"group"`
		Server string          `json:"server"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		fail(c, http.StatusBadRequest, err)
		return
	}
	v, err := h.uc.TryDNSServer(c.Request.Context(), req.Group, req.Server)
	dnsDone(c, v, err)
}

func (h *Handler) TestDNS(c *gin.Context) {
	var req struct {
		Name string `json:"name"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		fail(c, http.StatusBadRequest, err)
		return
	}
	v, err := h.uc.TestDNS(c.Request.Context(), req.Name)
	dnsDone(c, v, err)
}

func (h *Handler) ClearDNSCache(c *gin.Context) {
	dnsDone(c, nil, h.uc.ClearDNSCache(c.Request.Context()))
}

func (h *Handler) SetAdBlock(c *gin.Context) {
	var req struct {
		Enabled *bool `json:"enabled" binding:"required"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		fail(c, http.StatusBadRequest, err)
		return
	}
	dnsDone(c, nil, h.uc.SetAdBlock(c.Request.Context(), *req.Enabled))
}

func (h *Handler) RefreshAdList(c *gin.Context) {
	dnsDone(c, nil, h.uc.RefreshAdList(c.Request.Context()))
}

func (h *Handler) CreateDNSRecord(c *gin.Context) { h.saveDNSRecord(c, 0) }

func (h *Handler) UpdateDNSRecord(c *gin.Context) {
	id, err := strconv.ParseUint(c.Param("id"), 10, 32)
	if err != nil || id == 0 {
		fail(c, http.StatusBadRequest, errors.New("bad id"))
		return
	}
	h.saveDNSRecord(c, uint(id))
}

func (h *Handler) saveDNSRecord(c *gin.Context, id uint) {
	var rec domain.DNSRecord
	if err := c.ShouldBindJSON(&rec); err != nil {
		fail(c, http.StatusBadRequest, err)
		return
	}
	rec.ID = id
	dnsDone(c, nil, h.uc.SaveDNSRecord(c.Request.Context(), rec))
}

func (h *Handler) DeleteDNSRecord(c *gin.Context) {
	id, err := strconv.ParseUint(c.Param("id"), 10, 32)
	if err != nil || id == 0 {
		fail(c, http.StatusBadRequest, errors.New("bad id"))
		return
	}
	dnsDone(c, nil, h.uc.DeleteDNSRecord(c.Request.Context(), uint(id)))
}
