package usecase

import (
	"context"
	"time"

	"github.com/nasnet-community/nasnet-panel-linux/internal/serveroverview/domain"
)

func midnight(t time.Time) time.Time {
	y, m, d := t.Date()
	return time.Date(y, m, d, 0, 0, 0, 0, t.Location())
}

// sinceUTCDay adds up the daily rows from the UTC day the panel's day began in.
func (u *overviewUsecase) sinceUTCDay(ctx context.Context, day time.Time) (Bytes, error) {
	var b Bytes
	rows, err := u.Repo.Daily(ctx, day.UTC().Truncate(24*time.Hour))
	for _, r := range rows {
		b.Rx += r.Rx
		b.Tx += r.Tx
	}
	return b, err
}

func (u *overviewUsecase) sinceMidnight(ctx context.Context, now time.Time) (Bytes, error) {
	day := midnight(now)
	mark, err := u.Repo.Mark(ctx, day.Format(time.DateOnly))
	if err != nil {
		return Bytes{}, err
	}
	if mark == nil {
		// The first day this runs: the UTC day is the closest there is.
		return u.sinceUTCDay(ctx, now)
	}
	b, err := u.sinceUTCDay(ctx, day)
	return Bytes{Rx: max(0, b.Rx-mark.Rx), Tx: max(0, b.Tx-mark.Tx)}, err
}

// markDay notes the count at the start of a day. A panel that was off at midnight
// does it when it comes back, before anything new has come in.
func (u *overviewUsecase) markDay(ctx context.Context) error {
	now := u.Now()
	day := midnight(now)
	mark, err := u.Repo.Mark(ctx, day.Format(time.DateOnly))
	if err != nil || mark != nil {
		return err
	}
	b, err := u.sinceUTCDay(ctx, day)
	if err != nil {
		return err
	}
	return u.Repo.SaveMark(ctx, domain.DayMark{Day: day.Format(time.DateOnly), Rx: b.Rx, Tx: b.Tx},
		day.AddDate(0, 0, -7).Format(time.DateOnly))
}

func (u *overviewUsecase) StartDayMarks(ctx context.Context) {
	// Marking the very first day now would hide what came before the update.
	if ran, err := u.Repo.HasMarks(ctx); err == nil && ran {
		if err := u.markDay(ctx); err != nil {
			u.log.WithError(err).Warn("Couldn't mark the start of the day")
		}
	}
	go func() {
		for {
			next := midnight(u.Now()).AddDate(0, 0, 1)
			select {
			case <-ctx.Done():
				return
			case <-time.After(next.Sub(u.Now())):
			}
			if err := u.markDay(ctx); err != nil {
				u.log.WithError(err).Warn("Couldn't mark the start of the day")
			}
		}
	}()
}
