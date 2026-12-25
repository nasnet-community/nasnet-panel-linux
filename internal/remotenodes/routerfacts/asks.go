// SPDX-License-Identifier: AGPL-3.0-or-later

package routerfacts

import (
	"bytes"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
)

// The files the hub leaves for the router's script, in the folder of its
// report. The script looks at them on every run, once a minute.
const (
	// askLocal holds "on" while the router should forward a port on its
	// Domestic link to the router's own entry. Absent means it should not.
	askLocal = "local"
	// askHost holds the name or address the entry's links carry when the script
	// may not know it, one set by hand or kept from IP Cloud, so it can count
	// it among those a device at home reaches the entry by. Absent means the
	// links carry the router's own address on the Domestic link.
	askHost = "host"
	// askRequest holds one thing for the script to do once; it removes the
	// file when it has: "new-port", or "port=" and the port to move to.
	askRequest = "request"

	requestNewPort = "new-port"
	requestPort    = "port="
)

// Asks writes what the hub wants of the router. A file is written only when
// what it holds would change, to spare the flash, and it is replaced whole,
// so the script never reads half of one.
type Asks struct {
	dir string
	mu  sync.Mutex
}

// NewAsks leaves its files beside the router's report, whose path it is given:
// the script looks for them in the folder it writes the report to.
func NewAsks(reportPath string) *Asks { return &Asks{dir: filepath.Dir(reportPath)} }

// SetLocal says whether the router should forward a port to its own entry.
func (a *Asks) SetLocal(on bool) error {
	if on {
		return a.put(askLocal, "on")
	}
	return a.put(askLocal, "")
}

// SetHost leaves the name or address the entry's links carry, or takes it away
// with "".
func (a *Asks) SetHost(host string) error {
	if strings.ContainsAny(host, "\r\n") {
		return fmt.Errorf("routerfacts: a host name can't hold a line break")
	}
	return a.put(askHost, host)
}

// NewPort asks the router to pick another port for the entry. Asking again
// before it has is the same request.
func (a *Asks) NewPort() error { return a.put(askRequest, requestNewPort) }

// ChoosePort asks the router to move the entry to the given port. Like
// NewPort it replaces any request the script hasn't carried out yet.
func (a *Asks) ChoosePort(port uint16) error {
	if port == 0 {
		return fmt.Errorf("routerfacts: there is no port 0")
	}
	return a.put(askRequest, requestPort+strconv.Itoa(int(port)))
}

// put makes the file hold one line, or removes it for an empty one.
func (a *Asks) put(name, line string) error {
	a.mu.Lock()
	defer a.mu.Unlock()
	path := filepath.Join(a.dir, name)
	if line == "" {
		if err := os.Remove(path); err != nil && !errors.Is(err, fs.ErrNotExist) {
			return fmt.Errorf("routerfacts: %w", err)
		}
		return nil
	}
	want := []byte(line + "\n")
	if have, err := os.ReadFile(path); err == nil && bytes.Equal(have, want) {
		return nil
	}
	if err := os.MkdirAll(a.dir, 0o755); err != nil {
		return fmt.Errorf("routerfacts: %w", err)
	}
	tmp := path + ".new"
	if err := os.WriteFile(tmp, want, 0o644); err != nil {
		return fmt.Errorf("routerfacts: %w", err)
	}
	if err := os.Rename(tmp, path); err != nil {
		os.Remove(tmp)
		return fmt.Errorf("routerfacts: %w", err)
	}
	return nil
}
