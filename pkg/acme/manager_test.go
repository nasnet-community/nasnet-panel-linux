package acme

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
)

// Let's Encrypt refuses "mailto:" with nothing after it, but not a missing contact.
func TestAccountWithoutEmail(t *testing.T) {
	for email, want := range map[string]int{"": 0, "admin@example.com": 1} {
		var contacts []string
		mux := http.NewServeMux()
		srv := httptest.NewServer(mux)
		defer srv.Close()
		mux.HandleFunc("/dir", func(w http.ResponseWriter, _ *http.Request) {
			json.NewEncoder(w).Encode(map[string]string{"newNonce": srv.URL + "/nonce", "newAccount": srv.URL + "/account", "newOrder": srv.URL + "/order"})
		})
		mux.HandleFunc("/nonce", func(w http.ResponseWriter, _ *http.Request) { w.Header().Set("Replay-Nonce", "bm9uY2U") })
		mux.HandleFunc("/account", func(w http.ResponseWriter, r *http.Request) {
			var jws struct{ Payload string }
			json.NewDecoder(r.Body).Decode(&jws)
			raw, _ := base64.RawURLEncoding.DecodeString(jws.Payload)
			var body struct{ Contact []string }
			json.Unmarshal(raw, &body)
			contacts = body.Contact
			w.Header().Set("Location", srv.URL+"/account/1")
			w.WriteHeader(http.StatusCreated)
			w.Write([]byte(`{"status":"valid"}`))
		})
		m, err := NewCertManager(email, t.TempDir(), false, nil)
		if err != nil {
			t.Fatal(err)
		}
		m.client.DirectoryURL = srv.URL + "/dir"
		if err := m.ensureAccount(context.Background()); err != nil {
			t.Fatal(err)
		}
		if len(contacts) != want {
			t.Errorf("email %q: contacts %v", email, contacts)
		}
	}
}
