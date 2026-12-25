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

	"github.com/nasnet-community/nasnet-panel-linux/pkg/database"
)

// panelTables are in every backup of a panel, whatever its version.
var panelTables = []string{"settings", "users", "nodes", "subscriptions"}

var errNotOurs = errors.New("the file isn't a backup of this panel")

// CheckBackup says why a file can't be restored: wrong type, damaged, cut
// short, or not from this panel. It changes nothing.
func (s *BackupService) CheckBackup(ctx context.Context, path string) error {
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
	// psql commands and COMMIT get around the one transaction; roles and
	// databases aren't the panel's to change
	dumpOddRe = regexp.MustCompile(`(?i)^((COMMIT|ROLLBACK|END);|(DROP|CREATE|ALTER) (DATABASE|ROLE|USER)\b)`)
)

func checkDump(f io.Reader) error {
	r := bufio.NewReaderSize(f, 1<<20)
	tables := map[string]bool{}
	var started, whole, copying, tail bool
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
		if rest {
			continue
		}
		switch {
		case copying:
			copying = string(line) != `\.`
		case bytes.HasPrefix(line, []byte("PGDMP")) && !started:
			return errors.New("this is pg_dump's binary format; the panel restores plain SQL dumps")
		case bytes.HasPrefix(line, []byte("COPY ")) && bytes.HasSuffix(line, []byte(" FROM stdin;")):
			copying = true
		case string(line) == "-- PostgreSQL database dump":
			started = true
		case string(line) == "-- PostgreSQL database dump complete":
			whole = true
		case bytes.HasPrefix(line, []byte(`\`)) && !bytes.HasPrefix(line, []byte(`\restrict `)) && !bytes.HasPrefix(line, []byte(`\unrestrict `)),
			dumpOddRe.Match(line):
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
