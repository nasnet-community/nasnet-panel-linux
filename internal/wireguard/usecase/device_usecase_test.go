package usecase

import "testing"

func TestEndpoint(t *testing.T) {
	for addr, want := range map[string]string{
		"203.0.113.24":    "203.0.113.24:51820",
		"vpn.example.com": "vpn.example.com:51820",
		"2001:db8::1":     "[2001:db8::1]:51820",
		"[2001:db8::1]":   "[2001:db8::1]:51820",
	} {
		if got := endpoint(addr, 51820); got != want {
			t.Errorf("%s: %s, want %s", addr, got, want)
		}
	}
}
