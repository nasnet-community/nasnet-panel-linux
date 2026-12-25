package middleware

import (
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/gin-gonic/gin"
)

func TestSameSite(t *testing.T) {
	gin.SetMode(gin.TestMode)
	router := gin.New()
	api := router.Group("", SameSite([]string{"http://localhost:5173/", ""}, func(*gin.Context) []string {
		return []string{"https://panel.example:12345", "https://sub.example"}
	}))
	ok := func(c *gin.Context) { c.Status(http.StatusOK) }
	api.POST("/admin/backups/restore", ok)
	api.PUT("/settings", ok)
	api.GET("/ws", ok)

	type headers map[string]string
	ws := headers{"Connection": "Upgrade", "Upgrade": "websocket"}
	cases := []struct {
		name string
		h    headers
		want int
	}{
		{"own page", headers{"Origin": "http://192.0.2.1:9761", "Sec-Fetch-Site": "same-origin"}, 200},
		{"own page, older browser", headers{"Origin": "http://192.0.2.1:9761"}, 200},
		{"behind a proxy that changes Host", headers{"Origin": "https://panel.example:12345"}, 200},
		{"API client", headers{}, 200},
		{"dev server in CORS_ORIGINS", headers{"Origin": "http://localhost:5173", "Sec-Fetch-Site": "cross-site"}, 200},
		{"another website", headers{"Origin": "https://evil.example", "Sec-Fetch-Site": "cross-site"}, 403},
		{"another website, older browser", headers{"Origin": "https://evil.example"}, 403},
		{"another port of this host", headers{"Origin": "http://192.0.2.1:8080", "Sec-Fetch-Site": "same-site"}, 403},
		{"a sandboxed page", headers{"Origin": "null"}, 403},
	}
	for _, tc := range cases {
		for _, target := range []struct {
			method, path string
			extra        headers
		}{{"POST", "/admin/backups/restore", nil}, {"PUT", "/settings", nil}, {"GET", "/ws", ws}} {
			for _, login := range []string{"access_token=x", "__Secure-access_token=x", "refresh_token=x"} {
				req := httptest.NewRequest(target.method, "http://192.0.2.1:9761"+target.path, nil)
				req.Header.Set("Cookie", login)
				for _, h := range []headers{tc.h, target.extra} {
					for k, v := range h {
						req.Header.Set(k, v)
					}
				}
				w := httptest.NewRecorder()
				router.ServeHTTP(w, req)
				if w.Code != tc.want {
					t.Errorf("%s, %s %s with %s: %d, want %d", tc.name, target.method, target.path, login, w.Code, tc.want)
				}
			}
		}
	}

	// no login, nothing to protect
	req := httptest.NewRequest("POST", "http://192.0.2.1:9761/admin/backups/restore", nil)
	req.Header.Set("Origin", "https://evil.example")
	w := httptest.NewRecorder()
	router.ServeHTTP(w, req)
	if w.Code != 200 {
		t.Errorf("without a login: %d", w.Code)
	}
}
