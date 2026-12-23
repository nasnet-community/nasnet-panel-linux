package system

import (
	"os"
	"strconv"
	"strings"
	"time"
)

// Boot says which boot this is and when it began. Interface counters start
// again with each one. Both are empty where the kernel doesn't say.
func Boot() (id string, at time.Time) {
	if b, err := os.ReadFile("/proc/stat"); err == nil {
		at = bootTime(string(b))
	}
	return bootID(), at
}

func bootID() string {
	b, err := os.ReadFile("/proc/sys/kernel/random/boot_id")
	if err != nil {
		return ""
	}
	return strings.TrimSpace(string(b))
}

func bootTime(procStat string) time.Time {
	for _, line := range strings.Split(procStat, "\n") {
		if v, ok := strings.CutPrefix(line, "btime "); ok {
			if n, err := strconv.ParseInt(strings.TrimSpace(v), 10, 64); err == nil {
				return time.Unix(n, 0)
			}
		}
	}
	return time.Time{}
}
