package middleware

import (
	"net/http"
	"strings"

	"github.com/gin-gonic/gin"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/samesite"
)

// SameSite refuses requests that carry a login but were sent by another
// website's page. allowed are origins the owner trusts (CORS_ORIGINS and the
// like); own returns the panel's addresses, asked only when nothing else fits.
// GET is covered too: a few streams start work, and WebSockets begin as a GET.
func SameSite(allowed []string, own func(*gin.Context) []string) gin.HandlerFunc {
	trusted := make(map[string]bool, len(allowed))
	for _, o := range allowed {
		trusted[strings.ToLower(strings.TrimRight(strings.TrimSpace(o), "/"))] = true
	}
	return func(c *gin.Context) {
		if !hasLogin(c) || samesite.FromHere(c.Request) {
			c.Next()
			return
		}
		if origin := strings.ToLower(c.GetHeader("Origin")); origin != "" && trusted[origin] {
			c.Next()
			return
		}
		if own != nil && samesite.FromHere(c.Request, own(c)...) {
			c.Next()
			return
		}
		c.AbortWithStatusJSON(http.StatusForbidden, jsonResponse{Error: "requests from other websites are refused"})
	}
}

func hasLogin(c *gin.Context) bool {
	if c.GetHeader("Authorization") != "" {
		return true
	}
	for _, name := range []string{"access_token", "refresh_token"} {
		if v, err := AuthCookie(c, name); err == nil && v != "" {
			return true
		}
	}
	return false
}
