// Package nasnetapi reads a router's own VPN account and the list of Iranian
// addresses from api.joinnasnet.com.
package nasnetapi

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"time"
)

// Host is the one name this package talks to.
const Host = "api.joinnasnet.com"

const (
	userAgent = "nasnet-panel"
	replyWait = 15 * time.Second
	// An account is a few KB; anything this large is not one.
	maxReply   = 64 << 10
	maxMessage = 200
)

// Account is the reply of GET /v1/vpn. The L2TP login in it is left out: this
// router has no L2TP client.
type Account struct {
	Primary   string `json:"primary"`
	Fallback1 string `json:"fallback1"`
	Fallback2 string `json:"fallback2"`
	// WireGuard is one login per server, whichever form the reply had.
	WireGuard []WireGuard `json:"-"`
}

// WireGuard is the login to one server; the others don't take it. Config is a
// wg-quick file, and the only place the tunnel's address is.
type WireGuard struct {
	// Server is only set when one login came for all servers. Otherwise the
	// Endpoint in Config says whose it is.
	Server       string `json:"-"`
	Slot         string `json:"slot"`
	PrivateKey   string `json:"private_key"`
	PresharedKey string `json:"preshared_key"`
	PublicKey    string `json:"public_key"` // the servers' key, not ours
	Port         int    `json:"port"`
	MTU          int    `json:"mtu"`
	Keepalive    int    `json:"keepalive"`
	Config       string `json:"config"`
}

// Servers is the failover order, without blanks or repeats.
func (a *Account) Servers() []string {
	var out []string
	for _, s := range []string{a.Primary, a.Fallback1, a.Fallback2} {
		s = strings.ToLower(strings.TrimSpace(s))
		if s != "" && !slices.Contains(out, s) {
			out = append(out, s)
		}
	}
	return out
}

// APIError is a reply other than 200.
type APIError struct {
	Status  int
	Message string
}

func (e *APIError) Error() string {
	return fmt.Sprintf("nasnet api: status %d: %s", e.Status, e.Message)
}

var errNoID = errors.New("nasnet api: no device ID")

// Client calls the API over one transport, so the caller picks the line.
type Client struct {
	baseURL   string
	http      *http.Client
	pagePause time.Duration
}

func New(rt http.RoundTripper) *Client {
	return &Client{
		baseURL:   "https://" + Host,
		pagePause: pagePause,
		http: &http.Client{
			Transport: rt,
			Timeout:   replyWait,
			// The device ID is in the URL, so it must not follow a redirect elsewhere.
			CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
		},
	}
}

// VPN returns the account of one device.
func (c *Client) VPN(ctx context.Context, deviceID string) (*Account, error) {
	body, err := c.get(ctx, "/v1/vpn", url.Values{"device_id": {deviceID}}, deviceID, maxReply)
	if err != nil {
		return nil, err
	}
	acc, err := readAccount(body)
	if err != nil {
		// The decoder's own error can quote the reply, which holds keys.
		return nil, errors.New("nasnet api: unreadable reply")
	}
	return acc, nil
}

// get keeps the device ID, which is in the query, out of every error.
func (c *Client) get(ctx context.Context, path string, query url.Values, deviceID string, limit int64) ([]byte, error) {
	if deviceID == "" {
		return nil, errNoID
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, c.baseURL+path+"?"+query.Encode(), nil)
	if err != nil {
		return nil, errors.New("nasnet api: could not build the request")
	}
	req.Header.Set("User-Agent", userAgent)

	resp, err := c.http.Do(req)
	if err != nil {
		// url.Error prints the whole URL, and the device ID with it.
		var ue *url.Error
		if errors.As(err, &ue) {
			err = ue.Err
		}
		return nil, fmt.Errorf("nasnet api: %w", err)
	}
	defer func() { _ = resp.Body.Close() }()
	body, err := io.ReadAll(io.LimitReader(resp.Body, limit))
	if err != nil {
		return nil, fmt.Errorf("nasnet api: read the reply: %w", err)
	}
	if resp.StatusCode != http.StatusOK {
		return nil, &APIError{Status: resp.StatusCode, Message: errorMessage(resp.StatusCode, body, deviceID)}
	}
	return body, nil
}

// readAccount takes both forms of the reply: a list with a login per server,
// and the single login for all of them it was until December 2026.
func readAccount(body []byte) (*Account, error) {
	var reply struct {
		Account
		Logins json.RawMessage `json:"wireguard"`
	}
	if err := json.Unmarshal(body, &reply); err != nil {
		return nil, err
	}
	acc := &reply.Account
	if len(reply.Logins) == 0 {
		return acc, nil
	}
	var list []json.RawMessage
	if json.Unmarshal(reply.Logins, &list) == nil {
		for _, raw := range list {
			var w WireGuard
			if json.Unmarshal(raw, &w) != nil {
				w = WireGuard{Slot: w.Slot} // one broken server must not cost the others
			}
			acc.WireGuard = append(acc.WireGuard, w)
		}
		return acc, nil
	}
	var one WireGuard
	if err := json.Unmarshal(reply.Logins, &one); err != nil {
		return nil, err
	}
	for _, one.Server = range acc.Servers() {
		acc.WireGuard = append(acc.WireGuard, one)
	}
	if len(acc.WireGuard) == 0 {
		acc.WireGuard = []WireGuard{one}
	}
	return acc, nil
}

// errorMessage keeps only the API's own error field: anything else is a page
// from something in between.
func errorMessage(status int, body []byte, deviceID string) string {
	var p struct {
		Error string `json:"error"`
	}
	if json.Unmarshal(body, &p) != nil || p.Error == "" {
		return http.StatusText(status)
	}
	msg := strings.ReplaceAll(p.Error, deviceID, "(device ID)")
	if len(msg) > maxMessage {
		msg = msg[:maxMessage]
	}
	return msg
}
