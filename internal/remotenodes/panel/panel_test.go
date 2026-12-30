// SPDX-License-Identifier: AGPL-3.0-or-later

package panel

import (
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync"
	"testing"
	"time"
)

type call struct {
	method, path, auth string
	notice             Notice
}

// fakePanel records what it is sent and answers with status.
type fakePanel struct {
	mu     sync.Mutex
	calls  []call
	status int
}

func (f *fakePanel) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	c := call{method: r.Method, path: r.URL.Path, auth: r.Header.Get("Authorization")}
	if r.Method == http.MethodPost {
		_ = json.NewDecoder(r.Body).Decode(&c.notice)
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	f.calls = append(f.calls, c)
	w.WriteHeader(f.status)
}

func (f *fakePanel) answer(status int) { f.mu.Lock(); f.status = status; f.mu.Unlock() }
func (f *fakePanel) seen() []call {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]call(nil), f.calls...)
}

func newClient(t *testing.T, status int) (*Client, *fakePanel) {
	t.Helper()
	f := &fakePanel{status: status}
	srv := httptest.NewServer(f)
	t.Cleanup(srv.Close)
	return New(srv.URL+"/", "secret", slog.New(slog.NewTextHandler(io.Discard, nil))), f
}

var crash = Notice{Key: "crash", Severity: Warning, Code: "crash"}

func TestItIsOffWithoutTheAddressOrTheToken(t *testing.T) {
	for _, tc := range [][2]string{{"", "secret"}, {"http://192.168.50.2", " "}, {"", ""}} {
		c := New(tc[0], tc[1], slog.Default())
		if c != nil {
			t.Fatalf("%q: a client", tc)
		}
		// all of it is safe to call
		c.Raise(crash)
		c.Clear(crash.Key)
		c.Tell(crash)
		c.Run(context.Background())
	}
}

func TestTheTokenLeavesTheEnvironment(t *testing.T) {
	t.Setenv(EnvURL, "http://192.168.50.2")
	t.Setenv(EnvToken, "secret")
	if FromEnv(slog.Default()) == nil {
		t.Fatal("no client")
	}
	if v, ok := os.LookupEnv(EnvToken); ok {
		t.Fatalf("the token is still there: %q", v)
	}
}

func TestAProblemIsSentOnceAndThenCleared(t *testing.T) {
	c, f := newClient(t, http.StatusOK)
	ctx := context.Background()
	flush := func() {
		t.Helper()
		if err := c.flush(ctx); err != nil {
			t.Fatal(err)
		}
	}
	c.Raise(crash)
	flush()
	c.Raise(crash)
	flush()
	c.Clear(crash.Key)
	flush()
	c.Clear(crash.Key)
	flush()
	calls := f.seen()
	if len(calls) != 2 {
		t.Fatalf("calls = %+v", calls)
	}
	if got := calls[0]; got.method != "POST" || got.path != "/api/plugin-api/notifications" || got.auth != "Bearer secret" || got.notice != crash {
		t.Fatalf("raised with %+v", got)
	}
	if got := calls[1]; got.method != "DELETE" || got.path != "/api/plugin-api/notifications/crash" || got.auth != "Bearer secret" {
		t.Fatalf("cleared with %+v", got)
	}
}

func TestWhatAnEarlierRunLeftIsCleared(t *testing.T) {
	c, f := newClient(t, http.StatusOK)
	c.Clear("crash")
	if err := c.flush(context.Background()); err != nil {
		t.Fatal(err)
	}
	if calls := f.seen(); len(calls) != 1 || calls[0].method != "DELETE" {
		t.Fatalf("calls = %+v", calls)
	}
}

func TestOnlyTheLatestStateIsSentAfterAnOutage(t *testing.T) {
	c, f := newClient(t, http.StatusBadGateway)
	ctx := context.Background()
	c.Raise(crash)
	if c.flush(ctx) == nil {
		t.Fatal("a panel that is down took it")
	}
	c.Clear(crash.Key)
	c.Raise(crash)
	c.Clear(crash.Key)
	f.answer(http.StatusOK)
	if err := c.flush(ctx); err != nil {
		t.Fatal(err)
	}
	if calls := f.seen(); len(calls) != 2 || calls[1].method != "DELETE" {
		t.Fatalf("calls = %+v", calls)
	}
}

func TestAProblemThatEndsWhileAnotherIsSentIsNotRaised(t *testing.T) {
	var c *Client
	var mu sync.Mutex
	posts := 0
	srv := httptest.NewServer(http.HandlerFunc(func(_ http.ResponseWriter, r *http.Request) {
		mu.Lock()
		defer mu.Unlock()
		if r.Method == http.MethodPost {
			posts++
			c.Clear("a")
			c.Clear("b")
		}
	}))
	defer srv.Close()
	c = New(srv.URL, "secret", slog.Default())
	c.Raise(Notice{Key: "a", Severity: Warning, Code: "a"})
	c.Raise(Notice{Key: "b", Severity: Warning, Code: "b"})
	if err := c.flush(context.Background()); err != nil {
		t.Fatal(err)
	}
	if posts != 1 {
		t.Fatalf("%d problems raised, want only the first", posts)
	}
}

func TestProblemsAreSentBeforeTheOnesThatAreOver(t *testing.T) {
	c, f := newClient(t, http.StatusOK)
	for _, key := range []string{"a", "b", "c", "d", "e"} {
		c.Clear(key)
	}
	c.Raise(crash)
	if err := c.flush(context.Background()); err != nil {
		t.Fatal(err)
	}
	if calls := f.seen(); len(calls) != 6 || calls[0].method != "POST" {
		t.Fatalf("calls = %+v", calls)
	}
}

func TestNewsWaitsForThePanelAndHasNoKey(t *testing.T) {
	c, f := newClient(t, http.StatusServiceUnavailable)
	ctx := context.Background()
	c.Tell(Notice{Key: "ignored", Severity: Info, Code: "first"})
	c.Tell(Notice{Severity: Info, Code: "second"})
	if c.flush(ctx) == nil {
		t.Fatal("a panel that is down took it")
	}
	f.answer(http.StatusOK)
	for range 2 {
		if err := c.flush(ctx); err != nil {
			t.Fatal(err)
		}
	}
	calls := f.seen()
	if len(calls) != 3 || calls[1].notice.Code != "first" || calls[1].notice.Key != "" || calls[2].notice.Code != "second" {
		t.Fatalf("calls = %+v", calls)
	}
}

func TestARefusedNoticeDoesNotHoldUpTheOthers(t *testing.T) {
	c, f := newClient(t, http.StatusBadRequest)
	ctx := context.Background()
	c.Raise(crash)
	for range 2 {
		if err := c.flush(ctx); err != nil {
			t.Fatal(err)
		}
	}
	if calls := f.seen(); len(calls) != 1 {
		t.Fatalf("calls = %+v", calls)
	}
}

func TestRunTriesAgainAndNeverLogsTheToken(t *testing.T) {
	c, f := newClient(t, http.StatusUnauthorized)
	var mu sync.Mutex
	var out strings.Builder
	c.log = slog.New(slog.NewTextHandler(writer(func(b []byte) { mu.Lock(); out.Write(b); mu.Unlock() }), nil))
	c.first = 5 * time.Millisecond
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { c.Run(ctx); close(done) }()
	c.Raise(crash)
	wait := func(what string, ok func() bool) {
		t.Helper()
		for end := time.Now().Add(5 * time.Second); !ok(); time.Sleep(time.Millisecond) {
			if time.Now().After(end) {
				t.Fatal(what)
			}
		}
	}
	wait("it was not tried again", func() bool { return len(f.seen()) >= 3 })
	f.answer(http.StatusOK)
	wait("it was never sent", func() bool { c.mu.Lock(); defer c.mu.Unlock(); return c.problems[crash.Key].sent })
	cancel()
	<-done
	mu.Lock()
	defer mu.Unlock()
	if s := out.String(); strings.Contains(s, "secret") || strings.Count(s, "\n") != 1 {
		t.Fatalf("log = %s", s)
	}
}

type writer func([]byte)

func (w writer) Write(b []byte) (int, error) { w(b); return len(b), nil }
