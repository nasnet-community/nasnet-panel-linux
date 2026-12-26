package nasnetapi

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"slices"
	"testing"
	"testing/synctest"
	"time"
)

type roundTrip func(*http.Request) (*http.Response, error)

func (f roundTrip) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func TestAddresses_AsksAPageAgain(t *testing.T) {
	reply := func(status int, body string) roundTrip {
		return func(*http.Request) (*http.Response, error) {
			w := httptest.NewRecorder()
			w.WriteHeader(status)
			_, _ = w.WriteString(body)
			return w.Result(), nil
		}
	}
	const list = `{"country":"IR","source":"bgp","total":1,"prefixes":["198.18.0.0/24"]}`
	down := roundTrip(func(*http.Request) (*http.Response, error) { return nil, io.ErrUnexpectedEOF })
	silent := roundTrip(func(r *http.Request) (*http.Response, error) {
		<-r.Context().Done()
		return nil, r.Context().Err()
	})
	for name, c := range map[string]struct {
		bad   roundTrip
		times int // it is bad, and then good
		at    []int
		ok    bool
	}{
		"good":                 {nil, 0, []int{0}, true},
		"once no connection":   {down, 1, []int{0, 5}, true},
		"good the fourth time": {down, 3, []int{0, 5, 15, 30}, true},
		"no connection":        {down, 9, []int{0, 5, 15, 30}, false},
		"no answer":            {silent, 9, []int{0, 20, 45, 75}, false},
		"broken for a moment":  {reply(http.StatusBadGateway, ""), 2, []int{0, 5, 15}, true},
		"a refusal":            {reply(http.StatusForbidden, ""), 9, []int{0}, false},
		"too often":            {reply(http.StatusTooManyRequests, ""), 9, []int{0}, false},
		"not the list":         {reply(http.StatusOK, "<html>"), 9, []int{0}, false},
	} {
		synctest.Test(t, func(t *testing.T) {
			start := time.Now()
			var at []int
			got, err := New(roundTrip(func(r *http.Request) (*http.Response, error) {
				at = append(at, int(time.Since(start).Seconds()))
				if len(at) <= c.times {
					return c.bad(r)
				}
				return reply(http.StatusOK, list)(r)
			})).Addresses(t.Context(), testID)
			if !slices.Equal(at, c.at) || (err == nil) != c.ok || (len(got) == 1) != c.ok {
				t.Errorf("%s: asked after %v seconds, got %v, %v", name, at, got, err)
			}
		})
	}
}

func TestAddresses_StopsWaitingWhenToldTo(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		ctx, cancel := context.WithTimeout(t.Context(), 7*time.Second)
		defer cancel()
		start := time.Now()
		_, err := New(roundTrip(func(*http.Request) (*http.Response, error) { return nil, errors.New("down") })).Addresses(ctx, testID)
		if err == nil || time.Since(start) != 7*time.Second {
			t.Errorf("%v after %s", err, time.Since(start))
		}
	})
}
