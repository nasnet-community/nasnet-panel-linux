package linux

import (
	"slices"
	"strings"
	"testing"
)

func TestSplitter(t *testing.T) {
	var logs []string
	var events []event
	s := &splitter{onLog: func(l string) { logs = append(logs, l) }, onEvent: func(e event) { events = append(events, e) }}
	text := "plain\r\n\x1b[1;31mred\x1b[0m\n\n1%\r2%\r\n@nasnet {\"event\":\"step\",\"id\":\"a\"}\n" +
		"@nasnet {\"password\":\"hush\n" + // cut off
		"@nasnet {\"event\":\"" + strings.Repeat("x", maxLine) + "\"}\n" +
		strings.Repeat("é", maxLogLine+5) + "\nlast"
	for _, b := range []byte(text) { // the worst way to get it: byte by byte
		_, _ = s.Write([]byte{b})
	}
	s.flush()
	hidden := "(a status line that can't be read)"
	want := []string{"plain", "red", "2%", hidden, hidden, strings.Repeat("é", maxLogLine) + "…", "last"}
	if !slices.Equal(logs, want) {
		t.Errorf("logs %.200q", logs)
	}
	if len(events) != 1 || events[0].ID != "a" {
		t.Errorf("events %+v", events)
	}
}

func TestParseCheck(t *testing.T) {
	c, err := parseCheck("Welcome!\n" + checkAnswer + "\n")
	if err != nil || c.OS.ID != "ubuntu" || c.FreeMB != 12000 || c.Installed.State != "none" || len(c.Packages.Missing) != 1 {
		t.Errorf("%+v, %v", c, err)
	}
	for _, bad := range []string{"", "bash: syntax error", "{}", "{\"api\":"} {
		if _, err := parseCheck(bad); err == nil {
			t.Errorf("%q was taken for an answer", bad)
		}
	}
}

func TestScrub(t *testing.T) {
	o := Options{User: "ali", Password: "hunter22", SudoPassword: "ubuntu", KeyPassphrase: "abc"}
	if got := o.scrub("hunter22 on ubuntu, abc"); got != "*** on ubuntu, abc" {
		t.Error(got)
	}
}
