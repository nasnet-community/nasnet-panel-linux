package domain

import (
	"fmt"
	"slices"
	"strings"
	"unicode"
)

// Longest first, so the message names the word people see.
var refusedWifiWords = []struct {
	word, why string
	// where says how it has to stand: inside other words it means nothing.
	where wordPlace
}{
	{"starlink", "see which line this home uses", anywhere},
	{"star", "see which line this home uses", wholeWord},
	{"nasnet", "guess what this home uses", anywhere},
	{"nas", "guess what this home uses", wholeWord},
	{"vpn", "guess what this home uses", anywhere},
	{"iran", "guess what this home uses", wordStart},
}

type wordPlace int

const (
	anywhere wordPlace = iota
	wordStart
	wholeWord
)

// WifiNameVerdicts refuses names that tell the street what's behind them. A name
// this router already has is fine: refusing it would only block the password.
func WifiNameVerdicts(ssid string, have ...string) []Verdict {
	reject := func(msg string) []Verdict {
		return []Verdict{{Rule: "WIFI_name", Level: LevelReject, Message: msg}}
	}
	// hostapd reads its file line by line, so a line break would add settings.
	if strings.ContainsFunc(ssid, unicode.IsControl) {
		return reject("This name has a character in it that can’t be used, like a line break.")
	}
	if name := strings.TrimSpace(ssid); slices.ContainsFunc(have, func(h string) bool { return strings.TrimSpace(h) == name }) {
		return nil
	}
	for _, w := range refusedWifiWords {
		if typed := findWord(ssid, w.word, w.where); typed != "" {
			return reject(fmt.Sprintf(
				"This name can’t contain “%s”. Everyone nearby can read it and %s.", typed, w.why))
		}
	}
	return nil
}

// findWord returns the word as it was typed.
func findWord(name, word string, where wordPlace) string {
	letters := []rune(name)
	n := len([]rune(word))
	for i := 0; i+n <= len(letters); i++ {
		typed := string(letters[i : i+n])
		if !strings.EqualFold(typed, word) {
			continue
		}
		starts := i == 0 || !unicode.IsLetter(letters[i-1])
		ends := i+n == len(letters) || !unicode.IsLetter(letters[i+n])
		if where == anywhere || (starts && (ends || where == wordStart)) {
			return typed
		}
	}
	return ""
}
