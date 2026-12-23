package feed

import (
	"testing"
	"time"
)

func TestLimit(t *testing.T) {
	for in, want := range map[string]int{"": 20, "x": 20, "-3": 20, "0": 20, "5": 5, "5000": 100} {
		if got := Limit(in); got != want {
			t.Errorf("Limit(%q) = %d, want %d", in, got, want)
		}
	}
}

func TestLatest(t *testing.T) {
	at := func(s int64) time.Time { return time.Unix(s, 0) }
	got := Latest(3, []Event{New(at(10), "a", nil), New(at(40), "b", nil)}, nil, []Event{New(at(30), "c", nil), New(at(20), "d", nil)})
	if len(got) != 3 || got[0].Kind != "b" || got[1].Kind != "c" || got[2].Kind != "d" {
		t.Errorf("latest = %+v", got)
	}
	if got[0].TextKey != "events.b" || got[0].Params == nil {
		t.Errorf("event = %+v", got[0])
	}
	if Latest(5) == nil {
		t.Error("nothing yet came back as null")
	}
}
