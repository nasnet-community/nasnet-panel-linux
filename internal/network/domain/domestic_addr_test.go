package domain

import (
	"strings"
	"testing"
)

func TestDomesticAddr_Clean(t *testing.T) {
	for typed, want := range map[string]string{
		" 203.0.113.7 ":     "203.0.113.7",
		"203.0.113.7/32":    "203.0.113.7",
		"203.0.113.77/24":   "203.0.113.0/24",
		"198.18.0.0/15":     "198.18.0.0/15",
		"203.0.113.0/8":     "203.0.0.0/8",
		"203.0.113.0/7":     "",
		"0.0.0.0/0":         "",
		"0.0.0.0":           "",
		"10.1.2.3":          "",
		"172.16.0.0/12":     "",
		"172.0.0.0/8":       "", // holds private ones
		"192.168.1.0/24":    "",
		"100.64.0.1":        "",
		"127.0.0.1":         "",
		"169.254.1.1":       "",
		"224.0.0.1":         "",
		"255.255.255.255":   "",
		"2001:db8::1":       "",
		"::ffff:8.8.8.8/96": "",
		"example.ir":        "",
		"203.0.113.0/33":    "",
		"":                  "",
	} {
		a := DomesticAddr{Address: typed}
		err := a.Clean()
		if (err == nil) != (want != "") || err == nil && (a.Address != want || !a.Prefix().IsValid()) {
			t.Errorf("%q became %q, %v; want %q", typed, a.Address, err, want)
		}
	}
	a := DomesticAddr{Address: "203.0.113.7", Note: "  my\n bank "}
	if err := a.Clean(); err != nil || a.Note != "my bank" {
		t.Errorf("note %q, %v", a.Note, err)
	}
	if a.Note = strings.Repeat("ب", 101); a.Clean() == nil {
		t.Error("a very long note was taken")
	}
}
