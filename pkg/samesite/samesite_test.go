package samesite

import (
	"net/http/httptest"
	"testing"
)

func TestFromHere(t *testing.T) {
	const domain = "https://panel.example:9761"
	for name, c := range map[string]struct {
		host    string
		headers map[string]string
		want    bool
	}{
		"api client":                    {"panel.example:9761", nil, true},
		"own page":                      {"panel.example:9761", map[string]string{"Sec-Fetch-Site": "same-origin", "Origin": domain}, true},
		"typed address":                 {"panel.example:9761", map[string]string{"Sec-Fetch-Site": "none"}, true},
		"other site":                    {"panel.example:9761", map[string]string{"Sec-Fetch-Site": "cross-site", "Origin": "https://evil.example"}, false},
		"other subdomain or port":       {"panel.example:9761", map[string]string{"Sec-Fetch-Site": "same-site", "Origin": "https://www.panel.example"}, false},
		"old browser, own page":         {"192.168.99.1:9761", map[string]string{"Origin": "http://192.168.99.1:9761"}, true},
		"old browser, other site":       {"192.168.99.1:9761", map[string]string{"Origin": "http://evil.example"}, false},
		"old browser, other port":       {"192.168.99.1:9761", map[string]string{"Origin": "http://192.168.99.1:8080"}, false},
		"ipv6":                          {"[fd00::1]:9761", map[string]string{"Origin": "http://[fd00::1]:9761"}, true},
		"default port":                  {"panel.example:443", map[string]string{"Origin": "https://panel.example"}, true},
		"null origin":                   {"panel.example:9761", map[string]string{"Origin": "null"}, false},
		"proxy, host rewritten, https":  {"127.0.0.1:9761", map[string]string{"Sec-Fetch-Site": "same-origin", "Origin": "https://panel.example"}, true},
		"proxy, forwarded host":         {"127.0.0.1:9761", map[string]string{"Origin": "http://home.lan", "X-Forwarded-Host": "home.lan", "X-Forwarded-For": "10.0.0.2"}, true},
		"proxy, port dropped":           {"home.lan", map[string]string{"Origin": "http://home.lan:8080", "X-Forwarded-For": "10.0.0.2"}, true},
		"proxy, only the panel's URL":   {"127.0.0.1:9761", map[string]string{"Origin": domain, "X-Forwarded-For": "10.0.0.2"}, true},
		"proxy, other site":             {"127.0.0.1:9761", map[string]string{"Origin": "http://evil.example", "X-Forwarded-For": "10.0.0.2"}, false},
		"proxy, other site, own domain": {"home.lan", map[string]string{"Origin": "http://evil.example", "X-Forwarded-For": "10.0.0.2"}, false},
	} {
		r := httptest.NewRequest("POST", "/", nil)
		r.Host = c.host
		for k, v := range c.headers {
			r.Header.Set(k, v)
		}
		if got := FromHere(r, "", domain); got != c.want {
			t.Errorf("%s: got %v", name, got)
		}
	}
}
