package database

import (
	"bytes"
	"context"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/glebarez/sqlite"
	"github.com/nasnet-community/nasnet-panel-linux/config"
	"gorm.io/gorm"
)

type note struct {
	ID   uint
	Body string
}

func openFile(t *testing.T, path string) *gorm.DB {
	t.Helper()
	was, name := DB, DriverName
	db, err := Connect(&config.DatabaseConfig{Driver: "sqlite", Path: path})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		DB, DriverName = was, name
		closeDB(t, db)
	})
	return db
}

func closeDB(t *testing.T, db *gorm.DB) {
	t.Helper()
	raw, err := db.DB()
	if err != nil {
		t.Fatal(err)
	}
	_ = raw.Close()
}

// holds says which of the database's files have the text.
func holds(t *testing.T, path, text string) (out []string) {
	t.Helper()
	for _, end := range []string{"", "-wal", "-shm"} {
		b, err := os.ReadFile(path + end)
		if err != nil && !os.IsNotExist(err) {
			t.Fatal(err)
		}
		if bytes.Contains(b, []byte(text)) {
			out = append(out, "db"+end)
		}
	}
	return out
}

func long(name string, i int) string {
	return strings.Repeat(fmt.Sprintf("%s-%04d ", name, i), 40+i%9*60)
}

// An older panel's file: what was changed and deleted is still in it.
func TestDropLeftovers(t *testing.T) {
	path := filepath.Join(t.TempDir(), "old.db")
	old, err := gorm.Open(sqlite.Open(path+"?_pragma=journal_mode(WAL)&_pragma=secure_delete(0)"), &gorm.Config{})
	if err != nil {
		t.Fatal(err)
	}
	if err := old.AutoMigrate(&note{}); err != nil {
		t.Fatal(err)
	}
	for i := range 60 {
		old.Create(&note{Body: long("SECRET", i)})
	}
	old.Where("id > 10").Delete(&note{})
	old.Model(&note{}).Where("1 = 1").Update("body", "kept")
	closeDB(t, old)
	if len(holds(t, path, "SECRET")) == 0 {
		t.Fatal("nothing was left over, so this proves nothing")
	}

	ctx := context.Background()
	db := openFile(t, path)
	if err := DropLeftovers(ctx, db, true); err != nil {
		t.Fatal(err)
	}
	if got := holds(t, path, "SECRET"); got != nil {
		t.Errorf("still in %v", got)
	}
	var n int64
	if db.Model(&note{}).Where("body = ?", "kept").Count(&n); n != 10 {
		t.Errorf("%d rows left, want 10", n)
	}
	var mark int
	if db.Raw("PRAGMA user_version").Scan(&mark); mark != leftoversGone {
		t.Errorf("mark = %d", mark)
	}
}

func TestDropLeftovers_WithoutSecretsOnlyMarks(t *testing.T) {
	db := openFile(t, filepath.Join(t.TempDir(), "p.db"))
	if err := DropLeftovers(context.Background(), db, false); err != nil {
		t.Fatal(err)
	}
	var mark int
	if db.Raw("PRAGMA user_version").Scan(&mark); mark != leftoversGone {
		t.Errorf("mark = %d", mark)
	}
}

// Changed, moved between pages and emptied among other rows, it must be nowhere.
func TestConnect_ErasedMeansGone(t *testing.T) {
	path := filepath.Join(t.TempDir(), "p.db")
	db := openFile(t, path)
	if err := db.AutoMigrate(&note{}); err != nil {
		t.Fatal(err)
	}
	for i := range 200 {
		body := long("other", i)
		if i%7 == 0 {
			body = long("SECRET", i)
		}
		if err := db.Create(&note{Body: body}).Error; err != nil {
			t.Fatal(err)
		}
	}
	for i := range 200 {
		if i%7 == 0 {
			db.Model(&note{}).Where("id = ?", i+1).Update("body", long("SECRET", i+3))
		} else if i%3 == 0 {
			db.Delete(&note{}, i+1)
		}
	}
	if len(holds(t, path, "SECRET")) == 0 {
		t.Fatal("it never was in the file")
	}
	if err := db.Model(&note{}).Where("body LIKE ?", "SECRET%").Update("body", "").Error; err != nil {
		t.Fatal(err)
	}
	if err := EmptyWAL(context.Background(), db); err != nil {
		t.Fatal(err)
	}
	if got := holds(t, path, "SECRET"); got != nil {
		t.Errorf("still in %v", got)
	}
}
