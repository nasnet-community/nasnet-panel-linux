package system

import (
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"strings"
)

var machineIDForm = regexp.MustCompile("^[0-9a-f]{32}$")

// MachineID names this machine: the OS install and the board under it. Neither
// is enough alone: a cloned disk copies the first, and cheap boards share the
// second. Reinstalling the panel changes neither.
func MachineID() (string, error) { return machineIDUnder("/") }

func machineIDUnder(root string) (string, error) {
	id := ""
	for _, p := range []string{"etc/machine-id", "var/lib/dbus/machine-id"} {
		b, err := os.ReadFile(filepath.Join(root, p))
		if v := strings.TrimSpace(string(b)); err == nil && machineIDForm.MatchString(v) {
			id = v
			break
		}
	}
	if id == "" {
		return "", errors.New("this machine has no /etc/machine-id; run systemd-machine-id-setup")
	}
	for _, p := range []string{"sys/class/dmi/id/product_uuid", "proc/device-tree/serial-number"} {
		b, err := os.ReadFile(filepath.Join(root, p))
		if errors.Is(err, fs.ErrNotExist) {
			continue
		}
		if err != nil {
			// Going on without it would give this machine a second identity.
			return "", fmt.Errorf("read the board's ID: %w", err)
		}
		if v := strings.ToLower(strings.Trim(string(b), "\x00 \n")); v != "" {
			return id + "/" + v, nil
		}
	}
	return id, nil
}
