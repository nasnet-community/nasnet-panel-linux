package domain

import (
	"encoding/json"
	"os"
	"strings"
	"testing"
)

func TestWifiNameVerdicts_SaysWhichWordAndWhy(t *testing.T) {
	vs := WifiNameVerdicts("ali-Starlink")
	if len(vs) != 1 || vs[0].Rule != "WIFI_name" || vs[0].Level != LevelReject {
		t.Fatalf("verdicts = %+v", vs)
	}
	// The longest word, spelled the way it was typed
	if !strings.Contains(vs[0].Message, "“Starlink”") {
		t.Errorf("message = %q", vs[0].Message)
	}
	if !strings.Contains(vs[0].Message, "which line this home uses") {
		t.Errorf("no reason in %q", vs[0].Message)
	}
}

// Inside another word they say nothing about the lines. The wizard's own hint is
// tested with the same list, in web-panel/src/pages/setup/router/__tests__/rules.test.ts.
func TestWifiNameVerdicts_OnlyRealWords(t *testing.T) {
	data, err := os.ReadFile("testdata/wifi_names.json")
	if err != nil {
		t.Fatal(err)
	}
	var names struct {
		Refused map[string]string `json:"refused"`
		Fine    []string          `json:"fine"`
	}
	if err := json.Unmarshal(data, &names); err != nil {
		t.Fatal(err)
	}
	if len(names.Refused) == 0 || len(names.Fine) == 0 {
		t.Fatal("the list of names is empty")
	}
	for name, word := range names.Refused {
		if vs := WifiNameVerdicts(name); len(vs) != 1 || !strings.Contains(vs[0].Message, "“"+word+"”") {
			t.Errorf("%q: %+v, want a refusal of %q", name, vs, word)
		}
	}
	for _, name := range names.Fine {
		if vs := WifiNameVerdicts(name); len(vs) != 0 {
			t.Errorf("%q: %+v", name, vs)
		}
	}
}

func TestWifiNameVerdicts_TheNameYouHaveIsFine(t *testing.T) {
	if vs := WifiNameVerdicts("Starlink Home", "Den", "Starlink Home"); len(vs) != 0 {
		t.Errorf("%+v", vs)
	}
	if vs := WifiNameVerdicts("Starlink Den", "Starlink Home"); len(vs) == 0 {
		t.Error("a new name with the word passed")
	}
	if vs := WifiNameVerdicts("a\nssid=b", "a\nssid=b"); len(vs) == 0 {
		t.Error("a line break passed because it was there before")
	}
}
