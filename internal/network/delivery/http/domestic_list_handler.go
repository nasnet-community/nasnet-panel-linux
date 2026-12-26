package http

import (
	"errors"
	"net/http"
	"strconv"

	"github.com/gin-gonic/gin"
	"github.com/nasnet-community/nasnet-panel-linux/internal/network/domain"
	"gorm.io/gorm"
)

func (h *Handler) registerDomesticListRoutes(n *gin.RouterGroup) {
	n.GET("/domestic-list", h.DomesticList)
	n.POST("/domestic-list/update", h.UpdateDomesticList)
	n.POST("/domestic-list/own", h.CreateDomesticAddr)
	n.PUT("/domestic-list/own/:id", h.UpdateDomesticAddr)
	n.DELETE("/domestic-list/own/:id", h.DeleteDomesticAddr)
}

func domesticListDone(c *gin.Context, err error) {
	if errors.Is(err, gorm.ErrRecordNotFound) {
		fail(c, http.StatusNotFound, errors.New("This address isn't in the list any more."))
		return
	}
	dnsDone(c, nil, err)
}

func (h *Handler) DomesticList(c *gin.Context) {
	v, err := h.uc.DomesticList(c.Request.Context())
	dnsDone(c, v, err)
}

func (h *Handler) UpdateDomesticList(c *gin.Context) {
	domesticListDone(c, h.uc.UpdateDomesticList(c.Request.Context()))
}

func (h *Handler) CreateDomesticAddr(c *gin.Context) { h.saveDomesticAddr(c, 0) }

func (h *Handler) UpdateDomesticAddr(c *gin.Context) {
	if id, ok := domesticAddrID(c); ok {
		h.saveDomesticAddr(c, id)
	}
}

func (h *Handler) saveDomesticAddr(c *gin.Context, id uint) {
	var a domain.DomesticAddr
	if err := c.ShouldBindJSON(&a); err != nil {
		fail(c, http.StatusBadRequest, err)
		return
	}
	a.ID = id
	domesticListDone(c, h.uc.SaveDomesticAddr(c.Request.Context(), a))
}

func (h *Handler) DeleteDomesticAddr(c *gin.Context) {
	if id, ok := domesticAddrID(c); ok {
		domesticListDone(c, h.uc.DeleteDomesticAddr(c.Request.Context(), id))
	}
}

func domesticAddrID(c *gin.Context) (uint, bool) {
	id, err := strconv.ParseUint(c.Param("id"), 10, 32)
	if err != nil || id == 0 {
		fail(c, http.StatusBadRequest, errors.New("bad id"))
		return 0, false
	}
	return uint(id), true
}
