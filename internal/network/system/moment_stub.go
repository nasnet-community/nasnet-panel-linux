//go:build !linux

package system

import "time"

func sinceBoot() (time.Duration, bool) { return 0, false }
