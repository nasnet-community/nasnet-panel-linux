// SPDX-License-Identifier: AGPL-3.0-or-later

// Package panel tells NASNET Panel what needs the owner's attention, through its
// plugin API. The panel passes its address and a token to the containers of plugins
// that may send notifications; without both, nothing is sent.
package panel

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/url"
	"os"
	"slices"
	"strings"
	"sync"
	"time"
)

const (
	EnvURL   = "NASNET_PANEL_URL"
	EnvToken = "NASNET_PANEL_TOKEN"
)

// The severities the panel knows.
const (
	Info     = "info"
	Warning  = "warning"
	Critical = "critical"
)

const (
	requestLimit = 10 * time.Second
	firstRetry   = 30 * time.Second
	lastRetry    = 5 * time.Minute
	keepNews     = 20 // news waiting for a panel that doesn't answer; the oldest go first
)

// Notice is one notification. Code names its text, which the panel has in every language.
// Key names a problem, so the panel holds one per problem until it is cleared; news has none.
type Notice struct {
	Key      string `json:"key,omitempty"`
	Severity string `json:"severity"`
	Code     string `json:"code"`
	Params   Params `json:"params,omitzero"`
}

// Params are the values the text needs.
type Params struct {
	Name string `json:"name,omitempty"` // the node's
}

// problem is what the panel should hold for a key: the notice, or nil once it is over.
type problem struct {
	notice *Notice
	sent   bool
}

// Client keeps the panel in step with what it is told. Raise, Clear and Tell never wait
// for the panel: Run sends, and tries again while the panel doesn't answer. A nil Client
// drops everything.
type Client struct {
	endpoint string
	token    string
	http     *http.Client
	log      *slog.Logger
	first    time.Duration // the wait before the first retry

	mu       sync.Mutex
	problems map[string]problem
	news     []*Notice
	wake     chan struct{}
	said     string // the last failure logged, so a panel that stays away is said once
}

// FromEnv is the client the container's environment describes, or nil. It takes the
// token out of the environment, which the programs this one starts would inherit.
func FromEnv(log *slog.Logger) *Client {
	c := New(os.Getenv(EnvURL), os.Getenv(EnvToken), log)
	_ = os.Unsetenv(EnvToken)
	return c
}

// New is nil when the address or the token is missing.
func New(address, token string, log *slog.Logger) *Client {
	address, token = strings.TrimRight(strings.TrimSpace(address), "/"), strings.TrimSpace(token)
	if address == "" || token == "" {
		return nil
	}
	return &Client{
		endpoint: address + "/api/plugin-api/notifications", token: token, log: log, first: firstRetry,
		// the panel is on the router: never through a proxy
		http:     &http.Client{Timeout: requestLimit, Transport: &http.Transport{Proxy: nil, IdleConnTimeout: time.Minute}},
		problems: map[string]problem{}, wake: make(chan struct{}, 1),
	}
}

// Raise reports a problem. Reporting the same one again does nothing.
func (c *Client) Raise(n Notice) {
	if c == nil {
		return
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if p, ok := c.problems[n.Key]; ok && p.notice != nil && *p.notice == n {
		return
	}
	c.problems[n.Key] = problem{notice: &n}
	c.nudge()
}

// Clear reports that a problem is over. The first Clear of a key is sent even if this run
// never raised it: an earlier run may have.
func (c *Client) Clear(key string) {
	if c == nil {
		return
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if p, ok := c.problems[key]; ok && p.notice == nil {
		return
	}
	c.problems[key] = problem{}
	c.nudge()
}

// Tell sends news, which is never over.
func (c *Client) Tell(n Notice) {
	if c == nil {
		return
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	n.Key = ""
	c.news = append(c.news, &n)
	if over := len(c.news) - keepNews; over > 0 {
		c.news = slices.Delete(c.news, 0, over)
	}
	c.nudge()
}

func (c *Client) nudge() {
	select {
	case c.wake <- struct{}{}:
	default:
	}
}

// Run sends until ctx ends.
func (c *Client) Run(ctx context.Context) {
	if c == nil {
		return
	}
	wait := c.first
	for {
		var retry <-chan time.Time
		if err := c.flush(ctx); err != nil {
			c.failed(err)
			retry = time.After(wait)
			wait = min(2*wait, max(lastRetry, c.first))
		} else {
			wait, c.said = c.first, ""
		}
		select {
		case <-ctx.Done():
			return
		case <-c.wake:
		case <-retry:
		}
	}
}

func (c *Client) failed(err error) {
	if err.Error() != c.said {
		c.said = err.Error()
		c.log.Warn("the panel did not take a notification; it is tried again", "err", err)
	}
}

// flush sends what the panel doesn't have yet, problems before the ones that are over, and
// stops at the first failure.
func (c *Client) flush(ctx context.Context) error {
	c.mu.Lock()
	var raised, over []string
	for key, p := range c.problems {
		switch {
		case p.sent:
		case p.notice != nil:
			raised = append(raised, key)
		default:
			over = append(over, key)
		}
	}
	news := slices.Clone(c.news)
	c.mu.Unlock()

	for _, key := range append(raised, over...) {
		// it may have changed while the others were sent
		c.mu.Lock()
		p := c.problems[key]
		c.mu.Unlock()
		if p.sent {
			continue
		}
		if err := c.sendProblem(ctx, key, p); err != nil {
			return err
		}
		c.mu.Lock()
		// or while it was sent
		if now := c.problems[key]; now == p {
			now.sent = true
			c.problems[key] = now
		}
		c.mu.Unlock()
	}
	for _, n := range news {
		if err := c.post(ctx, *n); err != nil {
			return err
		}
		c.mu.Lock()
		c.news = slices.DeleteFunc(c.news, func(other *Notice) bool { return other == n })
		c.mu.Unlock()
	}
	return nil
}

func (c *Client) sendProblem(ctx context.Context, key string, p problem) error {
	if p.notice == nil {
		return c.do(ctx, http.MethodDelete, c.endpoint+"/"+url.PathEscape(key), nil)
	}
	return c.post(ctx, *p.notice)
}

func (c *Client) post(ctx context.Context, n Notice) error {
	body, err := json.Marshal(n)
	if err != nil {
		return err
	}
	return c.do(ctx, http.MethodPost, c.endpoint, body)
}

func (c *Client) do(ctx context.Context, method, target string, body []byte) error {
	req, err := http.NewRequestWithContext(ctx, method, target, bytes.NewReader(body))
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", "Bearer "+c.token)
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	resp, err := c.http.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 64<<10))
	switch {
	case resp.StatusCode < 300:
		return nil
	case resp.StatusCode == http.StatusBadRequest || resp.StatusCode == http.StatusRequestEntityTooLarge:
		// it would be refused again, and hold up the others
		c.log.Error("the panel refused a notification; it is dropped", "status", resp.StatusCode)
		return nil
	}
	return fmt.Errorf("the panel answered %d", resp.StatusCode)
}
