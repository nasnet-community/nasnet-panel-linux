package usecase

import (
	"context"
	"os"
	"time"

	"github.com/nasnet-community/nasnet-panel-linux/pkg/geoip"
)

// The MikroTik panel's rhythm: two minutes after the first start, then every
// seven days at noon.
const (
	listFirstTry = 2 * time.Minute
	listDays     = 7
	listHour     = 12
	// listLook is how often the clock is read again, and how soon a failed
	// download is tried again. A clock can jump, so no wait is longer.
	listLook = time.Hour
	// listAhead is how long a list may be from the future: a small board without
	// a battery clock starts in the past, and is right once it has asked the time.
	listAhead = 24 * time.Hour
)

// StartRangesRefreshLoop keeps the domestic list current.
func (u *networkUsecase) StartRangesRefreshLoop(ctx context.Context) {
	go func() {
		wait, ahead := listFirstTry, time.Duration(0)
		for {
			select {
			case <-ctx.Done():
				return
			case <-time.After(wait):
			}
			wait, ahead = u.weeklyList(ctx, ahead+wait)
		}
	}()
}

// weeklyList downloads the list if it is time to, and says when to look again.
// ahead is how long the list in use has been from the future.
func (u *networkUsecase) weeklyList(ctx context.Context, ahead time.Duration) (time.Duration, time.Duration) {
	now := u.domesticList.clock()
	c, _ := geoip.LoadCachedRanges(u.rangesCachePath()) // unreadable is none
	if c == nil || !c.FetchedAt.After(now) {
		ahead = 0
	}
	if listDue(c, now) || ahead >= listAhead {
		err := u.RefreshDomesticRanges(ctx)
		u.domesticList.weekly(err)
		if err != nil {
			u.emitRangesWarning(err)
		}
		now = u.domesticList.clock()
		c, _ = geoip.LoadCachedRanges(u.rangesCachePath())
	}
	if c == nil {
		return listLook, ahead
	}
	_, next := listTimes(c.First(), now)
	return min(listLook, max(next.Sub(now), time.Second)), ahead
}

// listDue also makes up for a time the router was off, or the download failed.
func listDue(c *geoip.CachedRanges, now time.Time) bool {
	if c == nil {
		return true
	}
	last, _ := listTimes(c.First(), now)
	return c.FetchedAt.Before(last)
}

// listTimes is the last weekly time up to now, zero before there was one, and
// the next, in the zone of now. They count from the day of the first download.
func listTimes(first, now time.Time) (last, next time.Time) {
	first = first.In(now.Location())
	at := func(week int) time.Time {
		return time.Date(first.Year(), first.Month(), first.Day()+week*listDays, listHour, 0, 0, 0, now.Location())
	}
	week := max(1, int(now.Sub(at(0)).Hours()/(24*listDays)))
	for !at(week).After(now) {
		week++
	}
	if week > 1 {
		last = at(week - 1)
	}
	return last, at(week)
}

// firstListAt is the day the weeks count from. One from the future is from a
// wrong clock.
func (u *networkUsecase) firstListAt(now time.Time) time.Time {
	if c, err := geoip.LoadCachedRanges(u.rangesCachePath()); err == nil && c != nil && !c.First().After(now) {
		return c.First()
	}
	return now
}

// routerZone is read each time: Go keeps the zone the panel was started in.
func routerZone() *time.Location {
	if _, set := os.LookupEnv("TZ"); !set {
		if b, err := os.ReadFile("/etc/localtime"); err == nil {
			if l, err := time.LoadLocationFromTZData("Local", b); err == nil {
				return l
			}
		}
	}
	return time.Local
}
