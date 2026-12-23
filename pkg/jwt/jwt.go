package jwt

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"sync"
	"time"

	"github.com/golang-jwt/jwt/v5"
	"github.com/google/uuid"
)

var (
	ErrInvalidToken     = errors.New("invalid token")
	ErrExpiredToken     = errors.New("token has expired")
	ErrInvalidClaims    = errors.New("invalid token claims")
	ErrTokenNotProvided = errors.New("token not provided")
	// ErrSessionEnded: the admin password changed since this login.
	ErrSessionEnded = errors.New("session ended")
)

// Claims represents the JWT claims
type Claims struct {
	UserID     uint   `json:"user_id"`
	TelegramID int64  `json:"telegram_id"`
	Username   string `json:"username"`
	IsAdmin    bool   `json:"is_admin"`
	TokenType  string `json:"token_type"` // "access" or "refresh"
	RememberMe bool   `json:"remember_me"`
	// SessionID stays the same across refreshes, so logging out ends them all.
	SessionID string `json:"sid,omitempty"`
	// PasswordMark ties the login to the admin password it was made with.
	PasswordMark string `json:"pwm,omitempty"`
	jwt.RegisteredClaims
}

// GetNotBefore ignores the start older tokens carry: a router without a clock
// battery sets its clock back, and that would log everyone out.
func (Claims) GetNotBefore() (*jwt.NumericDate, error) { return nil, nil }

// Config holds JWT configuration
type Config struct {
	SecretKey          string
	AccessTokenExpiry  time.Duration
	RefreshTokenExpiry time.Duration
	Issuer             string
	CookieDomain       string
	CookieSecure       bool // Should be true in production (HTTPS)
}

// Manager handles JWT operations
type Manager struct {
	config    Config
	blacklist *Blacklist

	passwordHash func(context.Context) (string, error)
	markMu       sync.Mutex
	mark         string
	markAt       time.Time
}

// markTTL is how long a password reset outside the panel (nasnet menu, a
// restored database) can go unnoticed; it saves a query on every request.
const markTTL = time.Second

// SetPasswordSource makes every login end when the admin password hash changes.
func (m *Manager) SetPasswordSource(fn func(context.Context) (string, error)) {
	m.passwordHash = fn
}

// PasswordChanged drops the remembered hash, so old logins end at once.
func (m *Manager) PasswordChanged() {
	m.markMu.Lock()
	defer m.markMu.Unlock()
	m.markAt = time.Time{}
}

func (m *Manager) passwordMark() (string, error) {
	if m.passwordHash == nil {
		return "", nil
	}
	m.markMu.Lock()
	defer m.markMu.Unlock()
	if !m.markAt.IsZero() && time.Since(m.markAt) < markTTL {
		return m.mark, nil
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	hash, err := m.passwordHash(ctx)
	if err != nil {
		// a database that is briefly away must not log everyone out
		if m.mark != "" {
			return m.mark, nil
		}
		return "", err
	}
	mac := hmac.New(sha256.New, []byte(m.config.SecretKey))
	mac.Write([]byte("admin-password:" + hash))
	m.mark, m.markAt = hex.EncodeToString(mac.Sum(nil)[:16]), time.Now()
	return m.mark, nil
}

// SessionAlive is ValidateToken without the expiry, for connections that stay
// open longer than an access token lives.
func (m *Manager) SessionAlive(c *Claims) bool {
	mark, err := m.passwordMark()
	return err == nil && c.PasswordMark == mark && !m.revoked(c)
}

func (m *Manager) revoked(c *Claims) bool {
	return m.blacklist != nil && m.blacklist.IsRevoked(context.Background(), c.ID, c.SessionID)
}

// SetBlacklist attaches a token blacklist to the manager.
func (m *Manager) SetBlacklist(bl *Blacklist) {
	m.blacklist = bl
}

// NewManager creates a new JWT manager
func NewManager(config Config) *Manager {
	if config.AccessTokenExpiry == 0 {
		config.AccessTokenExpiry = 15 * time.Minute
	}
	if config.RefreshTokenExpiry == 0 {
		config.RefreshTokenExpiry = 7 * 24 * time.Hour // 7 days
	}
	if config.Issuer == "" {
		config.Issuer = "nasnet-panel"
	}
	return &Manager{config: config}
}

// GetSecretKey returns the raw signing secret for use by other subsystems (e.g. HMAC tokens).
func (m *Manager) GetSecretKey() string {
	return m.config.SecretKey
}

// TokenPair represents access and refresh tokens
type TokenPair struct {
	AccessToken  string    `json:"access_token"`
	RefreshToken string    `json:"refresh_token"`
	ExpiresAt    time.Time `json:"expires_at"`
}

// GenerateTokenPair creates both access and refresh tokens using the manager's configured expiry.
func (m *Manager) GenerateTokenPair(userID uint, telegramID int64, username string, isAdmin bool, rememberMe bool) (*TokenPair, error) {
	return m.GenerateTokenPairWithExpiry(userID, telegramID, username, isAdmin, rememberMe, m.config.AccessTokenExpiry, m.config.RefreshTokenExpiry)
}

// GenerateTokenPairWithExpiry creates both access and refresh tokens with explicit expiry durations.
// This allows callers to pass dynamic values (e.g. from DB settings) so that the JWT claim
// expiration matches the cookie MaxAge exactly.
func (m *Manager) GenerateTokenPairWithExpiry(userID uint, telegramID int64, username string, isAdmin bool, rememberMe bool, accessDuration, refreshDuration time.Duration) (*TokenPair, error) {
	return m.generatePair(uuid.New().String(), userID, telegramID, username, isAdmin, rememberMe, accessDuration, refreshDuration)
}

// RenewTokenPair is GenerateTokenPairWithExpiry within the session old belongs to.
func (m *Manager) RenewTokenPair(old *Claims, userID uint, telegramID int64, username string, isAdmin bool, accessDuration, refreshDuration time.Duration) (*TokenPair, error) {
	return m.generatePair(old.SessionID, userID, telegramID, username, isAdmin, old.RememberMe, accessDuration, refreshDuration)
}

func (m *Manager) generatePair(sessionID string, userID uint, telegramID int64, username string, isAdmin bool, rememberMe bool, accessDuration, refreshDuration time.Duration) (*TokenPair, error) {
	now := time.Now()
	if sessionID == "" {
		sessionID = uuid.New().String()
	}
	mark, err := m.passwordMark()
	if err != nil {
		return nil, err
	}

	// Generate access token
	accessExpiry := now.Add(accessDuration)
	accessClaims := Claims{
		UserID:     userID,
		TelegramID: telegramID,
		Username:   username,
		IsAdmin:    isAdmin,
		TokenType:  "access",
		RememberMe: rememberMe,

		SessionID:    sessionID,
		PasswordMark: mark,
		RegisteredClaims: jwt.RegisteredClaims{
			ID:        uuid.New().String(),
			ExpiresAt: jwt.NewNumericDate(accessExpiry),
			IssuedAt:  jwt.NewNumericDate(now),
			Issuer:    m.config.Issuer,
			Subject:   username,
		},
	}

	accessToken := jwt.NewWithClaims(jwt.SigningMethodHS256, accessClaims)
	accessTokenString, err := accessToken.SignedString([]byte(m.config.SecretKey))
	if err != nil {
		return nil, err
	}

	// Generate refresh token
	refreshExpiry := now.Add(refreshDuration)
	refreshClaims := Claims{
		UserID:     userID,
		TelegramID: telegramID,
		Username:   username,
		IsAdmin:    isAdmin,
		TokenType:  "refresh",
		RememberMe: rememberMe,

		SessionID:    sessionID,
		PasswordMark: mark,
		RegisteredClaims: jwt.RegisteredClaims{
			ID:        uuid.New().String(),
			ExpiresAt: jwt.NewNumericDate(refreshExpiry),
			IssuedAt:  jwt.NewNumericDate(now),
			Issuer:    m.config.Issuer,
			Subject:   username,
		},
	}

	refreshToken := jwt.NewWithClaims(jwt.SigningMethodHS256, refreshClaims)
	refreshTokenString, err := refreshToken.SignedString([]byte(m.config.SecretKey))
	if err != nil {
		return nil, err
	}

	return &TokenPair{
		AccessToken:  accessTokenString,
		RefreshToken: refreshTokenString,
		ExpiresAt:    accessExpiry,
	}, nil
}

// ValidateToken validates a JWT token and returns the claims
func (m *Manager) ValidateToken(tokenString string) (*Claims, error) {
	token, err := jwt.ParseWithClaims(tokenString, &Claims{}, func(token *jwt.Token) (interface{}, error) {
		if _, ok := token.Method.(*jwt.SigningMethodHMAC); !ok {
			return nil, ErrInvalidToken
		}
		return []byte(m.config.SecretKey), nil
	})

	if err != nil {
		if errors.Is(err, jwt.ErrTokenExpired) {
			return nil, ErrExpiredToken
		}
		return nil, ErrInvalidToken
	}

	claims, ok := token.Claims.(*Claims)
	if !ok || !token.Valid {
		return nil, ErrInvalidClaims
	}

	mark, err := m.passwordMark()
	if err != nil {
		return nil, ErrInvalidToken
	}
	if claims.PasswordMark != mark {
		return nil, ErrSessionEnded
	}

	// Check token revocation
	if m.revoked(claims) {
		return nil, ErrInvalidToken
	}

	return claims, nil
}

// EndSession revokes every token of the session c belongs to.
func (m *Manager) EndSession(ctx context.Context, c *Claims, refreshExpiry time.Duration) error {
	until := time.Now().Add(refreshExpiry)
	if c.ExpiresAt != nil && c.ExpiresAt.After(until) {
		until = c.ExpiresAt.Time
	}
	return m.RevokeToken(ctx, c.SessionID, until)
}

// RevokeToken adds a token or session to the blacklist by its ID.
func (m *Manager) RevokeToken(ctx context.Context, tokenID string, expiresAt time.Time) error {
	if m.blacklist == nil {
		return nil
	}
	return m.blacklist.Revoke(ctx, tokenID, expiresAt)
}

// ValidateAccessToken validates an access token specifically
func (m *Manager) ValidateAccessToken(tokenString string) (*Claims, error) {
	claims, err := m.ValidateToken(tokenString)
	if err != nil {
		return nil, err
	}

	if claims.TokenType != "access" {
		return nil, ErrInvalidToken
	}

	return claims, nil
}

// ValidateRefreshToken validates a refresh token specifically
func (m *Manager) ValidateRefreshToken(tokenString string) (*Claims, error) {
	claims, err := m.ValidateToken(tokenString)
	if err != nil {
		return nil, err
	}

	if claims.TokenType != "refresh" {
		return nil, ErrInvalidToken
	}

	return claims, nil
}

// GetConfig returns the JWT configuration
func (m *Manager) GetConfig() Config {
	return m.config
}
