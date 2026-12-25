package linux

import (
	"bytes"
	"encoding/json"
	"errors"
	"regexp"
	"strings"
	"unicode"
)

const (
	eventPrefix = "@nasnet "
	maxLogLine  = 2000
	maxLine     = 1 << 20 // an event carries more than a log line may
)

// event is one "@nasnet {...}" line of nasnet-tool.sh --progress.
type event struct {
	Event string `json:"event"`

	ID      string `json:"id"`
	Status  string `json:"status"`
	Detail  string `json:"detail"`
	Message string `json:"message"`
	Step    string `json:"step"`

	Action          string `json:"action"`
	URL             string `json:"url"`
	Username        string `json:"username"`
	Password        string `json:"password"`
	CredentialsFile string `json:"credentials_file"`
	Fingerprint     string `json:"fingerprint"`
	Version         string `json:"version"`
	From            string `json:"from"`
	Path            string `json:"path"`
	Size            int64  `json:"size"`
	SHA256          string `json:"sha256"`
}

// splitter takes the script's output and parts it into events and log lines.
type splitter struct {
	onLog   func(string)
	onEvent func(event)

	line []byte
	over bool // the line is past maxLine; what follows is dropped
}

func (s *splitter) Write(p []byte) (int, error) {
	n := len(p)
	for len(p) > 0 {
		part, rest, ended := bytes.Cut(p, []byte{'\n'})
		if room := maxLine - len(s.line); len(part) > room {
			part, s.over = part[:room], true
		}
		s.line = append(s.line, part...)
		if ended {
			s.flush()
		}
		p = rest
	}
	return n, nil
}

// flush handles the line so far; call it once more at the end of the output.
func (s *splitter) flush() {
	line, over := string(s.line), s.over
	s.line, s.over = s.line[:0], false
	line = cleanLine(line)
	if at := strings.Index(line, eventPrefix); at >= 0 {
		if at > 0 {
			s.onLog(strings.TrimRight(line[:min(at, maxLogLine)], " "))
		}
		var e event
		if over || json.Unmarshal([]byte(line[at+len(eventPrefix):]), &e) != nil {
			s.onLog("(a status line that can't be read)") // it may hold the password, so not shown
			return
		}
		s.onEvent(e)
		return
	}
	if line == "" {
		return
	}
	if runes := []rune(line); len(runes) > maxLogLine {
		line = string(runes[:maxLogLine]) + "…"
	}
	s.onLog(line)
}

var ansiRe = regexp.MustCompile(`\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)?|[()][0-9A-Za-z]|[0-9=>A-Za-z])`)

// cleanLine drops colours and control characters, and of a line that was
// redrawn in place keeps the last version.
func cleanLine(line string) string {
	line = ansiRe.ReplaceAllString(strings.ToValidUTF8(line, "?"), "")
	last := ""
	for _, part := range strings.Split(line, "\r") {
		if strings.TrimSpace(part) != "" {
			last = part
		}
	}
	last = strings.Map(func(r rune) rune {
		if r == '\t' {
			return ' '
		}
		if unicode.IsControl(r) {
			return -1
		}
		return r
	}, last)
	return strings.TrimRight(last, " ")
}

func parseCheck(out string) (Check, error) {
	var c Check
	for _, line := range strings.Split(out, "\n") {
		// a login script may print something of its own first
		if line = strings.TrimSpace(line); strings.HasPrefix(line, "{") && json.Unmarshal([]byte(line), &c) == nil && c.API > 0 {
			if c.Packages.Missing == nil {
				c.Packages.Missing = []string{}
			}
			if c.Problems == nil {
				c.Problems = []Problem{}
			}
			return c, nil
		}
	}
	return Check{}, errors.New("the check on the machine gave no answer")
}
