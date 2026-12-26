package nasnetapi

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
)

const testID = "6e6e7001-7631-6d6b-abcd-aaaabbbbcccc"

func clientFor(t *testing.T, h http.HandlerFunc) *Client {
	t.Helper()
	ts := httptest.NewTLSServer(h)
	t.Cleanup(ts.Close)
	c := New(ts.Client().Transport)
	c.baseURL, c.pagePause = ts.URL, 0
	return c
}

// The reply until December 2026: one login, good on every server.
func TestVPN_ReadsOneLoginForAllServers(t *testing.T) {
	c := clientFor(t, func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet || r.URL.Path != "/v1/vpn" || r.URL.Query().Get("device_id") != testID {
			t.Errorf("request = %s %s", r.Method, r.URL)
		}
		_, _ = w.Write([]byte(`{"username":"u","password":"p","primary":"A.example.com","fallback1":" b.example.com ",
			"fallback2":"a.example.com","wireguard":{"private_key":"k","port":51820,"mtu":1380,"config":"[Interface]"}}`))
	})
	acc, err := c.VPN(context.Background(), testID)
	if err != nil {
		t.Fatal(err)
	}
	if got := acc.Servers(); !slices.Equal(got, []string{"a.example.com", "b.example.com"}) {
		t.Errorf("servers = %v", got)
	}
	if len(acc.WireGuard) != 2 {
		t.Fatalf("%d logins, want one per server", len(acc.WireGuard))
	}
	for i, want := range acc.Servers() {
		if w := acc.WireGuard[i]; w.Server != want || w.PrivateKey != "k" || w.Port != 51820 || w.MTU != 1380 || w.Config == "" {
			t.Errorf("login %d = %+v, want the shared one for %s", i, w, want)
		}
	}
}

func TestVPN_ReadsALoginPerServer(t *testing.T) {
	c := clientFor(t, func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write([]byte(`{"username":"u","password":"p","primary":"a.example.com","fallback1":"b.example.com",
			"fallback2":"c.example.com","wireguard":[
			{"slot":"primary","private_key":"k1","preshared_key":"","public_key":"p1","port":51820,"mtu":1380,"keepalive":25,"config":"[Interface] 1"},
			{"slot":"backup1","private_key":"k2","port":"broken","config":"[Interface] 2"},
			null,
			{"slot":"backup2","private_key":"k3","preshared_key":"s3","public_key":"p3","port":51821,"mtu":1400,"keepalive":20,"config":"[Interface] 3"}]}`))
	})
	acc, err := c.VPN(context.Background(), testID)
	if err != nil {
		t.Fatal(err)
	}
	want := []WireGuard{
		{Slot: "primary", PrivateKey: "k1", PublicKey: "p1", Port: 51820, MTU: 1380, Keepalive: 25, Config: "[Interface] 1"},
		{Slot: "backup1"}, // broken, so nothing of it is used
		{},
		{Slot: "backup2", PrivateKey: "k3", PresharedKey: "s3", PublicKey: "p3", Port: 51821, MTU: 1400, Keepalive: 20, Config: "[Interface] 3"},
	}
	if !slices.Equal(acc.WireGuard, want) {
		t.Errorf("logins = %+v\nwant %+v", acc.WireGuard, want)
	}
}

func TestVPN_AnAccountWithoutWireGuardIsNoError(t *testing.T) {
	for _, body := range []string{`{"primary":"a.example.com"}`, `{"primary":"a.example.com","wireguard":null}`, `{"primary":"a.example.com","wireguard":[]}`} {
		c := clientFor(t, func(w http.ResponseWriter, _ *http.Request) { _, _ = w.Write([]byte(body)) })
		acc, err := c.VPN(context.Background(), testID)
		if err != nil || len(acc.WireGuard) != 0 || acc.Primary == "" {
			t.Errorf("%s: %+v, %v", body, acc, err)
		}
	}
}

func TestVPN_KeepsTheAPIsOwnMessage(t *testing.T) {
	c := clientFor(t, func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusForbidden)
		_, _ = w.Write([]byte(`{"error":"bad device ` + testID + `"}`))
	})
	_, err := c.VPN(context.Background(), testID)
	var api *APIError
	if !errors.As(err, &api) || api.Status != http.StatusForbidden {
		t.Fatalf("err = %v, want an APIError", err)
	}
	if api.Message != "bad device (device ID)" {
		t.Errorf("message = %q", api.Message)
	}
}

// The ID is the account's only credential, and errors end up in logs.
func TestVPN_ErrorsNeverCarryTheDeviceIDOrTheReply(t *testing.T) {
	gone := httptest.NewTLSServer(http.NotFoundHandler())
	dead := New(gone.Client().Transport)
	dead.baseURL = gone.URL
	gone.Close()

	for name, c := range map[string]*Client{
		"no connection": dead,
		"a block page": clientFor(t, func(w http.ResponseWriter, r *http.Request) {
			w.WriteHeader(http.StatusBadGateway)
			_, _ = w.Write([]byte("<html>" + r.URL.String()))
		}),
		"a broken reply": clientFor(t, func(w http.ResponseWriter, _ *http.Request) {
			_, _ = w.Write([]byte(`{"wireguard":{"port":"secretkey"}}`))
		}),
		"another broken reply": clientFor(t, func(w http.ResponseWriter, _ *http.Request) {
			_, _ = w.Write([]byte(`{"wireguard":"secretkey"}`))
		}),
	} {
		_, err := c.VPN(context.Background(), testID)
		if err == nil {
			t.Errorf("%s: no error", name)
			continue
		}
		for _, leak := range []string{testID, "device_id", "secretkey", "<html>"} {
			if strings.Contains(err.Error(), leak) {
				t.Errorf("%s: %q leaks %q", name, err, leak)
			}
		}
	}
}

func TestVPN_DoesNotFollowARedirect(t *testing.T) {
	c := clientFor(t, func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/vpn" {
			t.Errorf("followed the redirect to %s", r.URL)
		}
		http.Redirect(w, r, "/elsewhere?"+r.URL.RawQuery, http.StatusFound)
	})
	var api *APIError
	if _, err := c.VPN(context.Background(), testID); !errors.As(err, &api) || api.Status != http.StatusFound {
		t.Errorf("err = %v, want the redirect itself", err)
	}
}
