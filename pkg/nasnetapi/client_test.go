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
	c.baseURL = ts.URL
	return c
}

func TestVPN_ReadsTheAccount(t *testing.T) {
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
	if acc.WireGuard == nil || acc.WireGuard.Port != 51820 || acc.WireGuard.MTU != 1380 {
		t.Errorf("wireguard = %+v", acc.WireGuard)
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
