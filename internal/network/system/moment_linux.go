package system

import (
	"time"

	"golang.org/x/sys/unix"
)

// sinceBoot also counts the time the box was asleep.
func sinceBoot() (time.Duration, bool) {
	var ts unix.Timespec
	if err := unix.ClockGettime(unix.CLOCK_BOOTTIME, &ts); err != nil {
		return 0, false
	}
	return time.Duration(ts.Nano()), true
}
