// SPDX-License-Identifier: AGPL-3.0-or-later

// Package memlimit sizes the Go memory limits of the hub and the bridge from
// the container's memory cap. RouterOS stops the whole container as soon as
// anything in it is killed for memory, whichever process that was, so the two
// heaps have to fit under the cap together with the programs themselves.
package memlimit

import (
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"
)

// CgroupDir is where a container finds its own cgroup files.
const CgroupDir = "/sys/fs/cgroup"

const (
	// Reserve is what the cap holds besides the two heaps: both programs,
	// which upx unpacks into memory (about 40 MB), a probe's copy of the
	// bridge, socket buffers and the files being written.
	Reserve = 64 << 20
	// MinHub and MinBridge are the least each gets on a tight cap. Any less
	// and the garbage collector would hardly stop running.
	MinHub    = 16 << 20
	MinBridge = 24 << 20
	// DefaultHub and DefaultBridge are for when there is no cap: the limits
	// the image had before.
	DefaultHub    = 96 << 20
	DefaultBridge = 128 << 20
)

// Limits are the heap limits in bytes, and the cap they come from (0: none).
type Limits struct {
	Cap    int64
	Hub    int64
	Bridge int64
}

// For splits a cap: a third of what is left after Reserve to the hub, the
// rest to the bridge, which carries the traffic. Both are whole MiB. A cap of
// zero gives the defaults.
func For(limit int64) Limits {
	if limit <= 0 {
		return Limits{Hub: DefaultHub, Bridge: DefaultBridge}
	}
	heaps := (limit - Reserve) >> 20
	hub := max(heaps/3<<20, MinHub)
	bridge := max((heaps-heaps/3)<<20, MinBridge)
	return Limits{Cap: limit, Hub: hub, Bridge: bridge}
}

// Read gives the cap from the cgroup files in dir: the lower of memory.high,
// past which RouterOS slows the container down, and memory.max, past which
// it stops it. 0 when neither is set or there is nothing to read.
func Read(dir string) int64 {
	var limit int64
	for _, name := range []string{"memory.high", "memory.max"} {
		n, ok := readBytes(filepath.Join(dir, name))
		if ok && (limit == 0 || n < limit) {
			limit = n
		}
	}
	return limit
}

// readBytes reads a cgroup memory limit. "max" is no limit.
func readBytes(path string) (int64, bool) {
	data, err := os.ReadFile(path)
	if err != nil {
		return 0, false
	}
	n, err := strconv.ParseInt(strings.TrimSpace(string(data)), 10, 64)
	if err != nil || n <= 0 {
		return 0, false
	}
	return n, true
}

// Env writes a limit the way GOMEMLIMIT takes it.
func Env(n int64) string { return fmt.Sprintf("%dMiB", n>>20) }
