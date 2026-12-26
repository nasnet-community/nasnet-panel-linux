package nasnetapi

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"
)

// listServer answers like the API, after spoil had its way with a page.
func listServer(t *testing.T, total int, spoil func(p *addressPage, page int)) (*Client, *int) {
	t.Helper()
	asked := new(int)
	return clientFor(t, func(w http.ResponseWriter, r *http.Request) {
		q := r.URL.Query()
		offset, _ := strconv.Atoi(q.Get("offset"))
		if r.URL.Path != "/v1/countries/ir/ips" || q.Get("user_id") != testID || q.Get("limit") != "1000" ||
			q.Get("format") != "json" || q.Get("source") != "bgp" || len(q) != 5 || r.Header.Get("User-Agent") != "nasnet-panel" {
			t.Errorf("request = %s, %v", strings.ReplaceAll(r.URL.String(), testID, "ID"), r.Header)
		}
		p := addressPage{Country: "IR", Source: "bgp", Total: total, Offset: offset, UpdatedAt: "2026-12-25T09:20:39Z"}
		for i := offset; i < min(offset+1000, total); i++ {
			p.Prefixes = append(p.Prefixes, fmt.Sprintf("198.18.%d.%d/32", i/256, i%256))
		}
		if spoil != nil {
			spoil(&p, *asked)
		}
		*asked++
		_ = json.NewEncoder(w).Encode(p)
	}), asked
}

func TestAddresses_ReadsEveryPage(t *testing.T) {
	for total, pages := range map[int]int{1: 1, 1000: 1, 2000: 2, 2278: 3} {
		c, asked := listServer(t, total, nil)
		got, err := c.Addresses(t.Context(), testID)
		if err != nil || len(got) != total || *asked != pages {
			t.Errorf("%d ranges: got %d in %d pages, %v", total, len(got), *asked, err)
		}
	}
}

// Whatever is missing or wrong, a part of the list is never handed on.
func TestAddresses_AllOrNothing(t *testing.T) {
	second := func(f func(p *addressPage)) func(*addressPage, int) {
		return func(p *addressPage, page int) {
			if page == 1 {
				f(p)
			}
		}
	}
	for name, spoil := range map[string]func(*addressPage, int){
		"a cut page":        second(func(p *addressPage) { p.Prefixes = p.Prefixes[:400] }),
		"an empty page":     second(func(p *addressPage) { p.Prefixes = nil }),
		"too much":          second(func(p *addressPage) { p.Prefixes = append(p.Prefixes, "192.0.2.1/32") }),
		"another page":      second(func(p *addressPage) { p.Offset = 0 }),
		"a new list":        second(func(p *addressPage) { p.UpdatedAt = "2026-12-26T09:20:39Z" }),
		"another total":     second(func(p *addressPage) { p.Total++ }),
		"another country":   func(p *addressPage, _ int) { p.Country = "NL" },
		"another source":    func(p *addressPage, _ int) { p.Source = "all" },
		"nothing":           func(p *addressPage, _ int) { p.Total, p.Prefixes = 0, nil },
		"no end":            func(p *addressPage, _ int) { p.Total = 50_001 },
		"less than nothing": func(p *addressPage, _ int) { p.Total = -1 },
		"the same page again": second(func(p *addressPage) {
			for i := range p.Prefixes {
				p.Prefixes[i] = fmt.Sprintf("198.18.%d.%d/32", i/256, i%256)
			}
		}),
	} {
		c, asked := listServer(t, 2278, spoil)
		got, err := c.Addresses(t.Context(), testID)
		if !errors.Is(err, ErrBadReply) || got != nil || *asked > 2 {
			t.Errorf("%s: %d ranges after %d pages, %v", name, len(got), *asked, err)
		}
	}
}

func TestAddresses_ErrorsNeverCarryTheDeviceID(t *testing.T) {
	gone := httptest.NewTLSServer(http.NotFoundHandler())
	dead := New(gone.Client().Transport)
	dead.baseURL, dead.pagePause = gone.URL, 0
	gone.Close()
	elsewhere := 0
	other := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { elsewhere++ }))
	defer other.Close()

	for name, c := range map[string]*Client{
		"no connection": dead,
		"a refusal": clientFor(t, func(w http.ResponseWriter, _ *http.Request) {
			w.WriteHeader(http.StatusForbidden)
			_, _ = w.Write([]byte(`{"error":"unknown router ` + testID + `"}`))
		}),
		"a page from in between": clientFor(t, func(w http.ResponseWriter, r *http.Request) {
			_, _ = w.Write([]byte("<html>" + r.URL.String()))
		}),
		"a cut answer": clientFor(t, func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Length", "5000")
			_, _ = w.Write([]byte(`{"country":"` + r.URL.String()))
		}),
		"the ID as a country": clientFor(t, func(w http.ResponseWriter, _ *http.Request) {
			_, _ = w.Write([]byte(`{"country":"` + testID + `","source":"` + testID + `","total":1}`))
		}),
		"a way elsewhere": clientFor(t, func(w http.ResponseWriter, r *http.Request) {
			http.Redirect(w, r, other.URL+"?"+r.URL.RawQuery, http.StatusFound)
		}),
	} {
		got, err := c.Addresses(t.Context(), testID)
		if err == nil || got != nil {
			t.Errorf("%s: no error", name)
			continue
		}
		if strings.Contains(err.Error(), testID) || strings.Contains(err.Error(), "aaaabbbbcccc") {
			t.Errorf("%s: the error has the ID", name)
		}
	}
	if elsewhere != 0 {
		t.Error("the ID went to another host")
	}
	if _, err := dead.Addresses(t.Context(), ""); err == nil {
		t.Error("asked without an ID")
	}
}
