package system

import "time"

// Moment is one look at both clocks. A box without a clock battery gets the
// right time only once it is online, so the wall clock can jump by years.
type Moment struct {
	Wall time.Time
	// BootID and Up are empty where the kernel doesn't say.
	BootID string
	Up     time.Duration // since that boot
}

func Now() Moment {
	m := Moment{Wall: time.Now()}
	if up, ok := sinceBoot(); ok {
		if id := bootID(); id != "" {
			m.BootID, m.Up = id, up
		}
	}
	return m
}
