package middleware

import (
	"context"
	"net/http"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/jwt"
)

// JWTMiddleware handles JWT authentication
type JWTMiddleware struct {
	jwtManager *jwt.Manager
}

// NewJWTMiddleware creates a new JWT middleware
func NewJWTMiddleware(jwtManager *jwt.Manager) *JWTMiddleware {
	return &JWTMiddleware{jwtManager: jwtManager}
}

// jsonResponse for error responses
type jsonResponse struct {
	Success bool   `json:"success"`
	Error   string `json:"error,omitempty"`
}

// RequireAuth middleware ensures a valid JWT token is present
// It checks both cookies and Authorization header
func (m *JWTMiddleware) RequireAuth() gin.HandlerFunc {
	return func(c *gin.Context) {
		token := m.extractToken(c)
		if token == "" {
			c.AbortWithStatusJSON(http.StatusUnauthorized, jsonResponse{
				Success: false,
				Error:   "authentication required",
			})
			return
		}

		claims, err := m.jwtManager.ValidateAccessToken(token)
		if err != nil {
			statusCode := http.StatusUnauthorized
			message := "invalid token"

			if err == jwt.ErrExpiredToken {
				message = "token expired"
			}
			if err == jwt.ErrSessionEnded {
				message = "session ended"
			}

			c.AbortWithStatusJSON(statusCode, jsonResponse{
				Success: false,
				Error:   message,
			})
			return
		}

		// Set user info in context for handlers to use
		c.Set("user", claims)
		c.Set("user_id", claims.UserID)
		c.Set("telegram_id", claims.TelegramID)
		c.Set("username", claims.Username)
		c.Set("is_admin", claims.IsAdmin)

		if c.Request.Method == http.MethodGet {
			stop := m.endWithSession(c, claims)
			defer stop()
		}
		c.Next()
	}
}

// sessionCheckEvery is how soon an open terminal, chat or event stream ends
// after its login did.
const sessionCheckEvery = 2 * time.Second

// endWithSession cancels the request once its session is over. Only streams
// and sockets, all of them GETs, live long enough to be asked; a write such as
// a restore must run to its end even if it changes the password.
func (m *JWTMiddleware) endWithSession(c *gin.Context, claims *jwt.Claims) (stop func()) {
	ctx, cancel := context.WithCancel(c.Request.Context())
	c.Request = c.Request.WithContext(ctx)
	var check func()
	check = func() {
		if ctx.Err() != nil {
			return
		}
		if !m.jwtManager.SessionAlive(claims) {
			cancel()
			return
		}
		time.AfterFunc(sessionCheckEvery, check)
	}
	time.AfterFunc(sessionCheckEvery, check)
	return cancel
}

// RequireAdmin middleware ensures the user is an admin
// Must be used after RequireAuth
func (m *JWTMiddleware) RequireAdmin() gin.HandlerFunc {
	return func(c *gin.Context) {
		isAdmin, exists := c.Get("is_admin")
		if !exists {
			c.AbortWithStatusJSON(http.StatusUnauthorized, jsonResponse{
				Success: false,
				Error:   "authentication required",
			})
			return
		}

		if admin, ok := isAdmin.(bool); !ok || !admin {
			c.AbortWithStatusJSON(http.StatusForbidden, jsonResponse{
				Success: false,
				Error:   "admin access required",
			})
			return
		}

		c.Next()
	}
}

// OptionalAuth middleware extracts user info if a token is present, but doesn't require it
func (m *JWTMiddleware) OptionalAuth() gin.HandlerFunc {
	return func(c *gin.Context) {
		token := m.extractToken(c)
		if token == "" {
			c.Next()
			return
		}

		claims, err := m.jwtManager.ValidateAccessToken(token)
		if err != nil {
			// Token is invalid, but we don't block the request
			c.Next()
			return
		}

		// Set user info in context
		c.Set("user", claims)
		c.Set("user_id", claims.UserID)
		c.Set("telegram_id", claims.TelegramID)
		c.Set("username", claims.Username)
		c.Set("is_admin", claims.IsAdmin)

		c.Next()
	}
}

// SecureCookiePrefix names the auth cookies set over HTTPS. A browser won't
// let plain HTTP replace a Secure cookie of the same name, so a panel switched
// from HTTPS back to plain HTTP could never log anyone in again.
const SecureCookiePrefix = "__Secure-"

// AuthCookie returns the named auth cookie, preferring the copy set over
// HTTPS; plain HTTP never receives that one.
func AuthCookie(c *gin.Context, name string) (string, error) {
	if v, err := c.Cookie(SecureCookiePrefix + name); err == nil && v != "" {
		return v, nil
	}
	return c.Cookie(name)
}

// extractToken attempts to extract the JWT token from the request
// Priority: 1. Cookie, 2. Authorization header
func (m *JWTMiddleware) extractToken(c *gin.Context) string {
	// Try cookie first (preferred for browser-based apps)
	if token, err := AuthCookie(c, "access_token"); err == nil && token != "" {
		return token
	}

	// Try Authorization header (for API clients)
	authHeader := c.GetHeader("Authorization")
	if authHeader == "" {
		return ""
	}

	// Support "Bearer <token>" format
	parts := strings.SplitN(authHeader, " ", 2)
	if len(parts) == 2 && strings.ToLower(parts[0]) == "bearer" {
		return parts[1]
	}

	// Also support raw token in Authorization header
	return authHeader
}

// GetUserID extracts the user ID from the context
func GetUserID(c *gin.Context) (uint, bool) {
	userID, exists := c.Get("user_id")
	if !exists {
		return 0, false
	}
	id, ok := userID.(uint)
	return id, ok
}

// GetUserClaims extracts the full claims from the context
func GetUserClaims(c *gin.Context) (*jwt.Claims, bool) {
	user, exists := c.Get("user")
	if !exists {
		return nil, false
	}
	claims, ok := user.(*jwt.Claims)
	return claims, ok
}

// IsAdmin checks if the current user is an admin
func IsAdmin(c *gin.Context) bool {
	isAdmin, exists := c.Get("is_admin")
	if !exists {
		return false
	}
	admin, ok := isAdmin.(bool)
	return ok && admin
}
