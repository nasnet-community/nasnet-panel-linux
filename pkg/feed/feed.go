// Package feed is the shape of the dashboards' recent events. The words belong to
// the web side, so an event carries a key and what goes in it.
package feed

import (
	"sort"
	"strconv"
	"time"
)

type Event struct {
	At      time.Time      `json:"at"`
	Kind    string         `json:"kind"`
	TextKey string         `json:"text_key"`
	Params  map[string]any `json:"params"`
}

func New(at time.Time, kind string, params map[string]any) Event {
	if params == nil {
		params = map[string]any{}
	}
	return Event{At: at.Truncate(time.Second), Kind: kind, TextKey: "events." + kind, Params: params}
}

const (
	DefaultLimit = 20
	MaxLimit     = 100
)

// Limit reads ?limit=, falling back to the default on anything odd.
func Limit(s string) int {
	n, err := strconv.Atoi(s)
	if err != nil || n <= 0 {
		return DefaultLimit
	}
	return min(n, MaxLimit)
}

// Latest puts the lists together, newest first, and cuts the rest.
func Latest(limit int, lists ...[]Event) []Event {
	out := []Event{}
	for _, l := range lists {
		out = append(out, l...)
	}
	sort.SliceStable(out, func(i, j int) bool { return out[i].At.After(out[j].At) })
	return out[:min(len(out), limit)]
}
