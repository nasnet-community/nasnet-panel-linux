package http

import (
	"net/http/httptest"
	"strings"
	"testing"
	"testing/fstest"

	"github.com/gin-gonic/gin"
)

func TestServeIndexWithConfig_NoBasePath(t *testing.T) {
	testFS := fstest.MapFS{
		"index.html": &fstest.MapFile{
			Data: []byte(`<html><head><link href="./assets/style.css"></head><body><script src="./assets/app.js"></script>"__RUNTIME_CONFIG_PLACEHOLDER__"</body></html>`),
		},
	}
	w := httptest.NewRecorder()
	ServeIndexWithConfig(w, testFS, "", `{"basePath":"","appName":"Test"}`)

	body := w.Body.String()
	if strings.Contains(body, "__RUNTIME_CONFIG_PLACEHOLDER__") {
		t.Error("placeholder was not replaced")
	}
	if !strings.Contains(body, `{"basePath":"","appName":"Test"}`) {
		t.Error("runtime config not injected")
	}
	if !strings.Contains(body, `src="/assets/app.js"`) {
		t.Errorf("asset path should be rewritten to absolute root, got: %s", body)
	}
}

func TestServeIndexWithConfig_WithBasePath(t *testing.T) {
	testFS := fstest.MapFS{
		"index.html": &fstest.MapFile{
			Data: []byte(`<html><head><link rel="icon" href="./assets/logo.png"><link href="./assets/style.css"></head><body><script src="./assets/app.js"></script>"__RUNTIME_CONFIG_PLACEHOLDER__"</body></html>`),
		},
	}
	w := httptest.NewRecorder()
	ServeIndexWithConfig(w, testFS, "/panel", `{"basePath":"/panel","appName":"Test"}`)

	body := w.Body.String()
	if !strings.Contains(body, `rel="icon" href="/panel/assets/logo.png"`) {
		t.Errorf("the tab icon should be under basePath, got: %s", body)
	}
	if !strings.Contains(body, `src="/panel/assets/app.js"`) {
		t.Errorf("asset src should be rewritten to basePath-absolute, got: %s", body)
	}
	if !strings.Contains(body, `href="/panel/assets/style.css"`) {
		t.Errorf("asset href should be rewritten to basePath-absolute, got: %s", body)
	}
	if !strings.Contains(body, `{"basePath":"/panel","appName":"Test"}`) {
		t.Error("runtime config not injected")
	}
}

// After an update an open page asks for files the new build no longer has. An
// HTML page or a kept 404 in their place breaks the panel until the cache is emptied.
func TestServeSPA_MissingFilesAndCaching(t *testing.T) {
	gin.SetMode(gin.TestMode)
	const forever, never = "public, max-age=31536000, immutable", "no-store"
	files := fstest.MapFS{
		"web-panel/dist/index.html":           {Data: []byte(`<html><script src="./assets/index-new.js"></script></html>`)},
		"web-panel/dist/assets/index-new.js":  {Data: []byte("export {}")},
		"web-panel/dist/assets/index-new.css": {Data: []byte("a{}")},
	}
	for _, base := range []string{"", "/secret"} {
		engine := gin.New()
		ServeSPA(engine.Group(base), engine, files, base, "{}")
		for _, tc := range []struct {
			path, contentType, cache string
			status                   int
		}{
			{"/assets/index-new.js", "application/javascript", forever, 200},
			{"/assets/index-new.css", "text/css", forever, 200},
			{"/assets/nodes-old.js", "", never, 404},
			{"/assets/nodes-old.css", "", never, 404},
			{"/assets/", "", never, 404},
			{"/nothing.js", "", never, 404},
			{"/nodes", "text/html; charset=utf-8", never, 200},
			{"/nodes/7", "text/html; charset=utf-8", never, 200},
			{"/index.html", "text/html; charset=utf-8", never, 200},
		} {
			w := httptest.NewRecorder()
			engine.ServeHTTP(w, httptest.NewRequest("GET", base+tc.path, nil))
			h := w.Header()
			if w.Code != tc.status || h.Get("Cache-Control") != tc.cache {
				t.Errorf("%s%s = %d with Cache-Control %q, want %d with %q", base, tc.path, w.Code, h.Get("Cache-Control"), tc.status, tc.cache)
			}
			if tc.contentType != "" && h.Get("Content-Type") != tc.contentType {
				t.Errorf("%s%s is %q, want %q", base, tc.path, h.Get("Content-Type"), tc.contentType)
			}
			if tc.status == 404 && strings.Contains(w.Body.String(), "<html") {
				t.Errorf("%s%s answers with the page", base, tc.path)
			}
		}
	}
}
