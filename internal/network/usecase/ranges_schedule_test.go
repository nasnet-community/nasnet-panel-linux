package usecase

import (
	"context"
	"net/http"
	"slices"
	"sync/atomic"
	"testing"
	"testing/synctest"
	"time"
)

func TestListTimes(t *testing.T) {
	berlin, err := time.LoadLocation("Europe/Berlin")
	if err != nil {
		t.Skip(err)
	}
	const form = "2006-01-02 15:04"
	for _, c := range []struct {
		first, now, last, next string
		zone                   *time.Location
	}{
		{"2026-12-01 09:00", "2026-12-01 09:01", "", "2026-12-08 12:00", tehran},
		{"2026-12-01 09:00", "2026-12-08 11:59", "", "2026-12-08 12:00", tehran},
		{"2026-12-01 23:50", "2026-12-08 12:00", "2026-12-08 12:00", "2026-12-15 12:00", tehran},
		{"2026-12-01 09:00", "2027-01-05 13:00", "2027-01-05 12:00", "2027-01-12 12:00", tehran},
		// noon stays noon when the clocks change
		{"2026-10-20 09:00", "2026-10-27 11:30", "", "2026-10-27 12:00", berlin},
		{"2026-03-24 09:00", "2026-04-07 11:30", "2026-03-31 12:00", "2026-04-07 12:00", berlin},
		{"2026-03-24 09:00", "2026-04-07 12:30", "2026-04-07 12:00", "2026-04-14 12:00", berlin},
		// the first one from the future, or from a clock that began in 1970
		{"2027-12-01 09:00", "2026-12-01 09:00", "", "2027-12-08 12:00", tehran},
		{"1970-01-01 00:05", "2026-12-01 09:00", "2026-11-26 12:00", "2026-12-03 12:00", tehran},
	} {
		at := func(s string) time.Time {
			v, err := time.ParseInLocation(form, s, c.zone)
			if err != nil {
				t.Fatal(err)
			}
			return v
		}
		last, next := listTimes(at(c.first).UTC(), at(c.now))
		got := ""
		if !last.IsZero() {
			got = last.Format(form)
		}
		if got != c.last || next.Format(form) != c.next {
			t.Errorf("first %s, now %s: %q and %q, want %q and %q", c.first, c.now, got, next.Format(form), c.last, c.next)
		}
	}
}

// aRouter runs the weekly loop in a bubble, whose time only passes in a sleep.
type aRouter struct {
	*twoSources
	t     *testing.T
	wrong atomic.Int64 // how far its clock is off
	off   context.CancelFunc
}

func newRouterAt9(t *testing.T) *aRouter {
	r := &aRouter{twoSources: newTwoSources(t), t: t}
	r.u.domesticList.now = func() time.Time { return time.Now().In(tehran).Add(time.Duration(r.wrong.Load())) }
	// the bubble begins at midnight UTC, half past three there
	time.Sleep(5*time.Hour + 30*time.Minute)
	return r
}

func (r *aRouter) start() {
	ctx, cancel := context.WithCancel(r.t.Context())
	r.off = cancel
	r.u.StartRangesRefreshLoop(ctx)
}

func (r *aRouter) stop() {
	r.off()
	synctest.Wait()
}

// during is when the sources were asked in that time, by the router's clock.
func (r *aRouter) during(d time.Duration) []string {
	var asked []string
	for end := time.Now().Add(d); time.Now().Before(end); {
		before := r.nasnetAsks.Load() + r.ghubAsks.Load()
		time.Sleep(time.Minute)
		synctest.Wait()
		if r.nasnetAsks.Load()+r.ghubAsks.Load() != before {
			asked = append(asked, r.u.domesticList.now().Format("2 15:04"))
		}
	}
	return asked
}

func (r *aRouter) want(what string, got []string, want ...string) {
	r.t.Helper()
	if !slices.Equal(got, want) {
		r.t.Errorf("%s: asked on day %q, want %q", what, got, want)
	}
}

const day = 24 * time.Hour

func TestWeeklyList_AfterTwoMinutesThenAtNoon(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		r := newRouterAt9(t)
		r.start()
		defer r.stop()
		r.want("the first days", r.during(3*day), "1 09:02")
		if err := r.u.UpdateDomesticList(t.Context()); err != nil {
			t.Fatal(err)
		}
		r.want("after the button", r.during(12*day), "8 12:00", "15 12:00")
	})
}

func TestWeeklyList_MakesUpForTimeOff(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		r := newRouterAt9(t)
		r.start()
		r.during(day)
		r.stop()
		time.Sleep(2 * day)
		r.start()
		r.want("a restart in the week", r.during(day))
		r.stop()
		time.Sleep(5 * day) // off on the 8th at noon
		r.start()
		r.want("a restart after the time", r.during(7*day), "10 09:02", "15 12:00")
		r.stop()
	})
}

func TestWeeklyList_TriesAgain(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		r := newRouterAt9(t)
		r.start()
		defer r.stop()
		r.during(7 * day)
		failing := func() bool {
			v, err := r.u.DomesticList(t.Context())
			if err != nil {
				t.Fatal(err)
			}
			return v.Failing
		}
		// the VPN is down from 9:00 to 14:30
		r.vpnDown.Store(true)
		time.Sleep(4*time.Hour + 30*time.Minute)
		if failing() {
			t.Error("the card says it after two failures")
		}
		time.Sleep(time.Hour)
		if !failing() {
			t.Error("the card says nothing")
		}
		r.vpnDown.Store(false)
		if got := r.during(8 * day); len(got) != 2 || got[0] > "8 15:10" || got[0] < "8 14:30" || got[1] != "15 12:00" {
			t.Errorf("asked on day %q", got)
		}
		if failing() || r.inUse(t) != listFromNasNet {
			t.Errorf("%q is in use, failing: %v", r.inUse(t), failing())
		}
	})
}

func TestWeeklyList_LeavesARefusalAloneForADay(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		r := newRouterAt9(t)
		r.nasnet, r.github = answer(http.StatusForbidden, ""), answer(http.StatusBadGateway, "")
		r.start()
		defer r.stop()
		r.during(2*day + time.Hour)
		if r.nasnetAsks.Load() != 3 || r.ghubAsks.Load() != 49 {
			t.Errorf("asked NasNet %d times and GitHub %d times", r.nasnetAsks.Load(), r.ghubAsks.Load())
		}
	})
}

// Without a battery a board starts in the past, and jumps once it asked the time.
func TestWeeklyList_WithAWrongClock(t *testing.T) {
	const year = 365 * day
	for name, c := range map[string]struct {
		wrong, rightAfter time.Duration
		hasList           bool
		want              []string // to ten minutes, by the right clock
	}{
		"behind, with a list":                {-year, 10 * time.Minute, true, []string{"8 12:00"}},
		"behind for good, with a list":       {-year, 0, true, []string{"3 09:10"}},
		"behind, without a list":             {-year, 10 * time.Minute, false, []string{"1 09:10", "1 10:10", "7 12:00"}}, // its weeks count from the wrong day
		"ahead, right again, without a list": {year, 10 * time.Minute, false, []string{"1 09:10", "2 09:10"}},
	} {
		t.Run(name, func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				r := newRouterAt9(t)
				if c.hasList {
					r.start()
					r.during(day)
					r.stop()
				}
				r.wrong.Store(int64(c.wrong))
				r.start()
				defer r.stop()
				var got []string
				for left := 6*day + 6*time.Hour; left > 0; left -= 10 * time.Minute {
					if c.rightAfter > 0 && 6*day+6*time.Hour-left == c.rightAfter {
						r.wrong.Store(0)
					}
					before := r.nasnetAsks.Load()
					time.Sleep(10 * time.Minute)
					synctest.Wait()
					if r.nasnetAsks.Load() != before {
						got = append(got, time.Now().In(tehran).Format("2 15:04"))
					}
				}
				r.want("in the week", got, c.want...)
			})
		})
	}
}
