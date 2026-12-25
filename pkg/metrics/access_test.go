package metrics

import (
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
)

func TestEndpoint(t *testing.T) {
	gin.SetMode(gin.TestMode)
	Init()
	Enabled.Store(true)
	defer Enabled.Store(false)

	open := Access{}
	withPassword := Access{Username: "me", Password: "secret"}
	docker := Access{ScrapePassword: "shared"}
	cases := []struct {
		name         string
		access       Access
		remote, host string
		user, pass   string
		header       string
		want         int
	}{
		{"this machine", open, "127.0.0.1:5000", "127.0.0.1:9761", "", "", "", 200},
		{"this machine, IPv6", open, "[::1]:5000", "localhost:9761", "", "", "", 200},
		{"another machine", open, "192.0.2.9:5000", "192.0.2.1:9761", "", "", "", 403},
		{"another machine that says it's this one", open, "192.0.2.9:5000", "127.0.0.1:9761", "", "", "X-Forwarded-For", 403},
		{"through a proxy here", open, "127.0.0.1:5000", "127.0.0.1:9761", "", "", "X-Forwarded-For", 403},
		{"through a proxy here that keeps Host", open, "127.0.0.1:5000", "panel.example", "", "", "", 403},
		{"another machine, right password", withPassword, "192.0.2.9:5000", "192.0.2.1", "me", "secret", "", 200},
		{"another machine, wrong password", withPassword, "192.0.2.9:5000", "192.0.2.1", "me", "no", "", 401},
		{"another machine, no password", withPassword, "192.0.2.9:5000", "192.0.2.1", "", "", "", 401},
		{"Docker's Prometheus", docker, "172.18.0.4:5000", "app:9761", ScrapeUser, "shared", "", 200},
		{"another container", docker, "172.18.0.5:5000", "app:9761", "", "", "", 401},
	}
	for _, tc := range cases {
		router := gin.New()
		router.GET("/metrics", Endpoint(tc.access))
		req := httptest.NewRequest("GET", "http://"+tc.host+"/metrics", nil)
		req.RemoteAddr = tc.remote
		if tc.user != "" {
			req.SetBasicAuth(tc.user, tc.pass)
		}
		if tc.header != "" {
			req.Header.Set(tc.header, "127.0.0.1")
		}
		w := httptest.NewRecorder()
		router.ServeHTTP(w, req)
		if w.Code != tc.want {
			t.Errorf("%s: %d, want %d", tc.name, w.Code, tc.want)
		}
		if got := strings.Contains(w.Body.String(), "go_goroutines"); got != (tc.want == 200) {
			t.Errorf("%s: metrics in the answer: %v", tc.name, got)
		}
	}

	Enabled.Store(false)
	router := gin.New()
	router.GET("/metrics", Endpoint(open))
	req := httptest.NewRequest("GET", "http://127.0.0.1/metrics", nil)
	req.RemoteAddr = "127.0.0.1:1"
	w := httptest.NewRecorder()
	router.ServeHTTP(w, req)
	if w.Code != 404 {
		t.Errorf("switched off: %d", w.Code)
	}
}

func TestLabelsHideTheSecretPath(t *testing.T) {
	gin.SetMode(gin.TestMode)
	Init()
	Enabled.Store(true)
	defer Enabled.Store(false)
	router := gin.New()
	router.Use(GinMiddleware("/s3cret"))
	router.GET("/s3cret/api/v1/users/:id", func(*gin.Context) {})
	for _, r := range [][2]string{{"GET", "/s3cret/api/v1/users/5"}, {"GET", "/s3cret/nope"}, {"GET", "/s3cre"}, {"GET", "/a"}, {"GET", "/b"}, {"HACK", "/b"}} {
		router.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest(r[0], r[1], nil))
	}
	router.GET("/metrics", Endpoint(Access{}))
	req := httptest.NewRequest("GET", "http://127.0.0.1/metrics", nil)
	req.RemoteAddr = "127.0.0.1:1"
	w := httptest.NewRecorder()
	router.ServeHTTP(w, req)
	out := w.Body.String()
	if strings.Contains(out, "s3cre") {
		t.Error("the secret path is in the metrics")
	}
	if !strings.Contains(out, `path="/api/v1/users/:id"`) {
		t.Error("the route is missing")
	}
	if n := strings.Count(out, "nasnet_http_requests_total{"); n != 3 {
		t.Errorf("%d request series, want the route, the unknown path and the made-up method", n)
	}
}

func TestSharedPassword(t *testing.T) {
	path := filepath.Join(t.TempDir(), "metrics", "password")
	first, err := SharedPassword(path)
	if err != nil || len(first) < 32 {
		t.Fatal(first, err)
	}
	again, err := SharedPassword(path)
	if err != nil || again != first {
		t.Fatal("a restart changed the password")
	}
	if err := os.WriteFile(path, nil, 0o644); err != nil {
		t.Fatal(err)
	}
	if again, err = SharedPassword(path); err != nil || again == "" {
		t.Fatal("an empty file gave no password", err)
	}
}
