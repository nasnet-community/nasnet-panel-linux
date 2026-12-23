// Package unit starts systemd units.
package unit

import "time"

var retryWait = time.Second

// Start starts a unit through run, which calls systemctl.
func Start(run func(args ...string) ([]byte, error), name string) ([]byte, error) {
	start := func() ([]byte, error) {
		// Every config change is a restart; without this systemd refuses after a few.
		_, _ = run("reset-failed", name)
		return run("start", name)
	}
	out, err := start()
	if err != nil {
		time.Sleep(retryWait)
		out, err = start()
	}
	return out, err
}
