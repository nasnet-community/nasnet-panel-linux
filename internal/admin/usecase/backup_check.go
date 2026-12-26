package usecase

import (
	"bufio"
	"bytes"
	"context"
	"database/sql"
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"net/url"
	"os"
	"regexp"
	"slices"
	"strings"

	"github.com/nasnet-community/nasnet-panel-linux/pkg/database"
)

// panelTables are in every backup of a panel, whatever its version.
var panelTables = []string{"settings", "users", "nodes", "subscriptions"}

var errNotOurs = errors.New("the file isn't a backup of this panel")

// CheckBackup says why a file can't be restored: wrong type, damaged, cut
// short, or not from this panel. It changes nothing.
func (s *BackupService) CheckBackup(ctx context.Context, path string) error {
	if s.NetPending != nil && s.NetPending() {
		return errors.New("a network change is waiting for confirmation; confirm or revert it first")
	}
	f, err := os.Open(path)
	if err != nil {
		return errors.New("the backup can't be read")
	}
	defer f.Close()
	if database.IsSQLite() {
		return checkSQLiteFile(ctx, f, path)
	}
	return checkDump(f)
}

func checkSQLiteFile(ctx context.Context, f *os.File, path string) error {
	head := make([]byte, 100)
	if _, err := io.ReadFull(f, head); err != nil || !bytes.HasPrefix(head, []byte("SQLite format 3\x00")) {
		return errors.New("the file isn't a SQLite database")
	}
	page := int64(binary.BigEndian.Uint16(head[16:]))
	if page == 1 {
		page = 65536
	}
	if info, err := f.Stat(); err != nil || info.Size() < page*int64(binary.BigEndian.Uint32(head[28:])) {
		return errors.New("the backup is cut short")
	}

	// immutable: checking must not write next to the backup
	db, err := sql.Open("sqlite", "file:"+(&url.URL{Path: path}).EscapedPath()+"?mode=ro&immutable=1")
	if err != nil {
		return err
	}
	defer db.Close()
	var state string
	if err := db.QueryRowContext(ctx, "PRAGMA quick_check(1)").Scan(&state); err != nil || state != "ok" {
		return errors.New("the database in the backup is damaged")
	}
	for _, table := range panelTables {
		var n int
		if err := db.QueryRowContext(ctx, "SELECT count(*) FROM sqlite_master WHERE type='table' AND name=?", table).Scan(&n); err != nil || n == 0 {
			return errNotOurs
		}
	}
	return nil
}

var (
	dumpTableRe = regexp.MustCompile(`^CREATE TABLE (?:public\.)?(\w+) \(`)
	dumpCopyRe  = regexp.MustCompile(`^COPY ` + dumpID + `(\.` + dumpID + `)?( \(` + dumpID + `(, ` + dumpID + `)*\))? FROM stdin;$`)
	dumpGuardRe = regexp.MustCompile(`^\\(un)?restrict [A-Za-z0-9]+$`)
	// roles and databases aren't the panel's to change
	dumpOddRe    = regexp.MustCompile(`(?i)^(DROP|CREATE|ALTER) (DATABASE|ROLE|USER)\b`)
	dumpDollarRe = regexp.MustCompile(`^\$([A-Za-z_\x80-\xff][A-Za-z0-9_\x80-\xff]*)?\$`)
)

const dumpID = `([A-Za-z0-9_]+|"[^"]*")`

// dumpScan reads quotes and comments like psql does, to find what gets around the one
// transaction: psql's own commands and COMMIT, wherever in a line. nasnet-tool.sh has
// the same in backup_problem.
type dumpScan struct {
	inside byte   // the quote it is in: ' " E $ or / for a comment
	tag    string // the $tag$ that ends it
	nested int
	depth  int
	open   bool // a statement has begun
}

func wordByte(c byte) bool {
	return c == '_' || c >= 0x80 || c >= '0' && c <= '9' || c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z'
}

// odd takes the next line and says whether it has such a command.
func (d *dumpScan) odd(line string) bool {
	word := ""
	for i := 0; i < len(line); i++ {
		c, n := line[i], byte(0)
		if i+1 < len(line) {
			n = line[i+1]
		}
		switch d.inside {
		case '/':
			if c == '*' && n == '/' {
				i++
				if d.nested--; d.nested == 0 {
					d.inside = 0
				}
			} else if c == '/' && n == '*' {
				i++
				d.nested++
			}
			continue
		case '$':
			if strings.HasPrefix(line[i:], d.tag) {
				i += len(d.tag) - 1
				d.inside = 0
			}
			continue
		case 'E':
			if c == '\\' {
				i++
			} else if c == '\'' {
				d.inside = 0
			}
			continue
		case '\'', '"':
			// with the old way of quoting, a backslash keeps the string open
			if d.inside == '\'' && c == '\\' && n == '\'' {
				return true
			}
			if c == d.inside {
				d.inside = 0
			}
			continue
		}
		switch {
		case c == '-' && n == '-':
			return false
		case c == '/' && n == '*':
			i++
			d.inside, d.nested = '/', 1
		case c == '\\':
			return true
		case c == ' ' || c == '\t' || c == '\r':
			word = ""
		case wordByte(c):
			word += string(c)
			if n == '$' || wordByte(n) {
				continue
			}
			w := strings.ToUpper(word)
			if !d.open && slices.Contains([]string{"BEGIN", "START", "COMMIT", "END", "ROLLBACK", "ABORT", "PREPARE"}, w) || w == "ATOMIC" {
				return true
			}
			if w == "E" && n == '\'' {
				i++
				d.inside = 'E'
			}
			word, d.open = "", true
		case c == '$':
			if tag := dumpDollarRe.FindString(line[i:]); word == "" && tag != "" {
				d.inside, d.tag = '$', tag
				i += len(tag) - 1
			} else {
				word += "$"
			}
			d.open = true
		default:
			word = ""
			switch c {
			case '\'', '"':
				d.inside = c
			case '(':
				d.depth++
			case ')':
				d.depth--
			}
			d.open = c != ';' || d.depth > 0
			if !d.open {
				d.depth = 0
			}
		}
	}
	return false
}

func checkDump(f io.Reader) error {
	r := bufio.NewReaderSize(f, 1<<20)
	tables := map[string]bool{}
	var started, whole, copying, tail bool
	var scan dumpScan
	for {
		line, more, err := r.ReadLine()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			return errors.New("the backup can't be read")
		}
		rest := tail
		tail = more
		if rest && copying {
			continue
		}
		if !copying && (rest || more) {
			// Only data has lines this long, and half a line can't be judged
			return errors.New("the file has a line no panel backup has")
		}
		switch {
		case copying:
			copying = string(line) != `\.`
		case bytes.HasPrefix(line, []byte("PGDMP")) && !started:
			return errors.New("this is pg_dump's binary format; the panel restores plain SQL dumps")
		case scan.inside == 0 && !scan.open && dumpCopyRe.Match(line):
			copying = true
		case scan.inside == 0 && !scan.open && dumpGuardRe.Match(line):
		case string(line) == "-- PostgreSQL database dump":
			started = true
		case string(line) == "-- PostgreSQL database dump complete":
			whole = true
		case scan.odd(string(line)), dumpOddRe.Match(line):
			return fmt.Errorf("the file has a command no panel backup has: %.40s", line)
		default:
			if m := dumpTableRe.FindSubmatch(line); m != nil {
				tables[string(m[1])] = true
			}
		}
	}
	if !started {
		return errors.New("the file isn't a PostgreSQL dump")
	}
	if !whole {
		return errors.New("the backup is cut short")
	}
	for _, table := range panelTables {
		if !tables[table] {
			return errNotOurs
		}
	}
	return nil
}
