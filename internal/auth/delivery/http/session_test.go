package http

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/glebarez/sqlite"
	"github.com/nasnet-community/nasnet-panel-linux/config"
	authMiddleware "github.com/nasnet-community/nasnet-panel-linux/internal/auth/middleware"
	settingDomain "github.com/nasnet-community/nasnet-panel-linux/internal/setting/domain"
	settingRepo "github.com/nasnet-community/nasnet-panel-linux/internal/setting/repository"
	settingUsecase "github.com/nasnet-community/nasnet-panel-linux/internal/setting/usecase"
	userDomain "github.com/nasnet-community/nasnet-panel-linux/internal/user/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/user/usecase"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/jwt"
	"golang.org/x/crypto/bcrypt"
	"gorm.io/gorm"
)

// admins knows one admin that is a database user; "admin" is built in.
type admins struct{ usecase.UserUsecase }

func (admins) GetByUsername(_ context.Context, name string) (*userDomain.User, error) {
	if name == "dbadmin" {
		return &userDomain.User{ID: 7, Username: name, IsAdmin: true}, nil
	}
	return nil, errors.New("not found")
}
func (a admins) GetByID(ctx context.Context, _ uint) (*userDomain.User, error) {
	return a.GetByUsername(ctx, "dbadmin")
}

type panel struct {
	t        *testing.T
	router   *gin.Engine
	settings settingDomain.SettingUsecase
	repo     settingDomain.SettingRepository
}

// browser is a cookie jar.
type browser map[string]string

func (p *panel) do(b browser, method, path, body string) int {
	p.t.Helper()
	req := httptest.NewRequest(method, path, strings.NewReader(body))
	for name, value := range b {
		req.AddCookie(&http.Cookie{Name: name, Value: value})
	}
	w := httptest.NewRecorder()
	p.router.ServeHTTP(w, req)
	for _, c := range w.Result().Cookies() {
		if c.MaxAge < 0 || c.Value == "" {
			delete(b, c.Name)
		} else {
			if c.SameSite != http.SameSiteLaxMode {
				p.t.Errorf("cookie %s has SameSite %v", c.Name, c.SameSite)
			}
			b[c.Name] = c.Value
		}
	}
	return w.Code
}

func (b browser) copy() browser {
	out := browser{}
	for k, v := range b {
		out[k] = v
	}
	return out
}

func newPanel(t *testing.T, secure bool, username string) *panel {
	t.Helper()
	gin.SetMode(gin.TestMode)
	db, err := gorm.Open(sqlite.Open("file:"+strings.ReplaceAll(t.Name(), "/", "_")+"?mode=memory&cache=shared"), &gorm.Config{})
	if err != nil {
		t.Fatal(err)
	}
	if err := db.AutoMigrate(&settingDomain.Setting{}, &jwt.RevokedToken{}); err != nil {
		t.Fatal(err)
	}
	hash, _ := bcrypt.GenerateFromPassword([]byte("old-password"), bcrypt.MinCost)
	repo := settingRepo.NewSettingRepository(db)
	settings := settingUsecase.NewSettingUsecase(repo, &settingUsecase.InitialConfig{})
	m := jwt.NewManager(jwt.Config{SecretKey: "0123456789abcdef0123456789abcdef", CookieSecure: secure})
	m.SetBlacklist(jwt.NewBlacklist(db))
	m.SetPasswordSource(func(ctx context.Context) (string, error) {
		s, err := repo.GetByKey(ctx, settingDomain.AdminPasswordHashKey)
		if err != nil {
			return string(hash), nil
		}
		return s.Value, nil
	})
	h := NewAuthHandler(admins{}, m, settings, nil, "", config.AdminConfig{Username: username, PasswordHash: string(hash)})
	router := gin.New()
	h.RegisterRoutes(router.Group(""))
	protected := router.Group("", authMiddleware.NewJWTMiddleware(m).RequireAuth())
	h.RegisterAdminRoutes(protected)
	protected.GET("/ping", func(c *gin.Context) { c.Status(http.StatusOK) })
	protected.GET("/stream", func(c *gin.Context) { <-c.Request.Context().Done() })
	return &panel{t: t, router: router, settings: settings, repo: repo}
}

func (p *panel) login(user, password string) browser {
	p.t.Helper()
	b := browser{}
	if code := p.do(b, http.MethodPost, "/auth/admin-login", `{"username":"`+user+`","password":"`+password+`"}`); code != http.StatusOK {
		p.t.Fatalf("login: %d", code)
	}
	return b
}

func (p *panel) alive(b browser) (access, refresh bool) {
	b = b.copy()
	access = p.do(b, http.MethodGet, "/ping", "") == http.StatusOK
	refresh = p.do(b, http.MethodPost, "/auth/refresh", "") == http.StatusOK
	return
}

func (p *panel) want(name string, b browser, want bool) {
	p.t.Helper()
	if access, refresh := p.alive(b); access != want || refresh != want {
		p.t.Errorf("%s: access works %v, refresh works %v, want %v", name, access, refresh, want)
	}
}

func TestPasswordChangeEndsOtherSessions(t *testing.T) {
	for _, user := range []string{"admin", "dbadmin"} {
		t.Run(user, func(t *testing.T) {
			p := newPanel(t, true, user)
			mine, other := p.login(user, "old-password"), p.login(user, "old-password")
			before := mine.copy()
			p.want("before", other, true)

			stream := make(chan struct{})
			go func() { p.do(other.copy(), http.MethodGet, "/stream", ""); close(stream) }()
			time.Sleep(50 * time.Millisecond)

			body := `{"current_password":"old-password","new_password":"new-password","confirm_password":"new-password"}`
			if code := p.do(mine, http.MethodPost, "/auth/change-password", body); code != http.StatusOK {
				t.Fatalf("change: %d", code)
			}
			p.want("the browser it was changed in", mine, true)
			p.want("its old tokens", before, false)
			p.want("another browser", other, false)
			select {
			case <-stream:
			case <-time.After(5 * time.Second):
				t.Error("an open stream of the other browser is still open")
			}
		})
	}
}

func TestPasswordResetOutsideEndsAllSessions(t *testing.T) {
	p := newPanel(t, false, "admin")
	b := p.login("admin", "old-password")
	hash, _ := bcrypt.GenerateFromPassword([]byte("reset"), bcrypt.MinCost)
	// what the nasnet menu, the CLI and a restored database amount to
	if err := p.repo.Update(context.Background(), settingDomain.AdminPasswordHashSetting(string(hash))); err != nil {
		t.Fatal(err)
	}
	time.Sleep(1100 * time.Millisecond)
	p.want("after a reset", b, false)
	p.want("a new login", p.login("admin", "reset"), true)
}

func TestLogoutEndsTheSession(t *testing.T) {
	p := newPanel(t, false, "admin")
	b, other := p.login("admin", "old-password"), p.login("admin", "old-password")
	first := b.copy()
	if code := p.do(b, http.MethodPost, "/auth/refresh", ""); code != http.StatusOK {
		t.Fatal(code)
	}
	stolen := b.copy()
	delete(b, AccessTokenCookie) // run out
	if code := p.do(b, http.MethodPost, "/auth/logout", ""); code != http.StatusOK {
		t.Fatal(code)
	}
	p.want("the tokens it had", stolen, false)
	p.want("the tokens from before a refresh", first, false)
	p.want("another browser", other, true)
}

func TestSettingsCannotSetThePassword(t *testing.T) {
	p := newPanel(t, false, "admin")
	b := p.login("admin", "old-password")
	hash, _ := bcrypt.GenerateFromPassword([]byte("sneaky"), bcrypt.MinCost)
	_ = p.settings.UpdateMany(context.Background(), []*settingDomain.Setting{{Key: settingDomain.AdminPasswordHashKey, Value: string(hash)}})
	if v, _ := p.settings.GetByKey(context.Background(), settingDomain.AdminPasswordHashKey); v == string(hash) {
		t.Fatal("PUT /settings changed the admin password")
	}
	p.want("the session", b, true)
}
