package database

import (
	"context"
	"errors"
	"fmt"

	"gorm.io/gorm"
)

// EmptyWAL writes SQLite's -wal file into the database and cuts it to nothing:
// what was erased is still in there. PostgreSQL has no such file of ours.
func EmptyWAL(ctx context.Context, db *gorm.DB) error {
	if db.Name() != "sqlite" {
		return nil
	}
	var busy, pages, done int
	if err := db.WithContext(ctx).Raw("PRAGMA wal_checkpoint(TRUNCATE)").Row().Scan(&busy, &pages, &done); err != nil {
		return fmt.Errorf("empty the -wal file: %w", err)
	}
	if busy != 0 {
		return errors.New("empty the -wal file: someone is reading the database")
	}
	return nil
}

// leftoversGone in user_version says the file has none from before secure_delete.
const leftoversGone = 1

// DropLeftovers rewrites a SQLite file once. Before secure_delete, a changed or
// deleted row stayed readable in the free space. Without secrets in the database
// it is only marked, as rewriting a big one takes a while.
func DropLeftovers(ctx context.Context, db *gorm.DB, secrets bool) error {
	if db.Name() != "sqlite" {
		return nil
	}
	db = db.WithContext(ctx)
	var done int
	if err := db.Raw("PRAGMA user_version").Row().Scan(&done); err != nil {
		return err
	}
	if done >= leftoversGone {
		return nil
	}
	if secrets {
		if err := db.Exec("VACUUM").Error; err != nil {
			return fmt.Errorf("rewrite the database: %w", err)
		}
		if err := EmptyWAL(ctx, db); err != nil {
			return err
		}
	}
	return db.Exec(fmt.Sprintf("PRAGMA user_version = %d", leftoversGone)).Error
}
