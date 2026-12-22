package system

import (
	"os"
	"path/filepath"
	"testing"
)

const testMachineID = "0123456789abcdef0123456789abcdef"

func machineRoot(t *testing.T, files map[string]string) string {
	t.Helper()
	root := t.TempDir()
	for name, body := range files {
		p := filepath.Join(root, name)
		if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(p, []byte(body), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	return root
}

func TestMachineID(t *testing.T) {
	for name, tc := range map[string]struct {
		files map[string]string
		want  string
	}{
		"install and board": {map[string]string{
			"etc/machine-id":                testMachineID + "\n",
			"sys/class/dmi/id/product_uuid": "4C4C4544-0000-1000-8000-000000000001\n",
		}, testMachineID + "/4c4c4544-0000-1000-8000-000000000001"},
		"an ARM board has a serial": {map[string]string{
			"etc/machine-id":                 testMachineID,
			"proc/device-tree/serial-number": "10000000abcdef01\x00",
		}, testMachineID + "/10000000abcdef01"},
		"a board that says nothing": {map[string]string{"etc/machine-id": testMachineID}, testMachineID},
		"only the dbus copy": {map[string]string{
			"etc/machine-id":          "uninitialized\n",
			"var/lib/dbus/machine-id": testMachineID,
		}, testMachineID},
	} {
		got, err := machineIDUnder(machineRoot(t, tc.files))
		if err != nil || got != tc.want {
			t.Errorf("%s: got %q, %v; want %q", name, got, err, tc.want)
		}
	}
}

// An ID made of the board alone would be shared by every box of that model.
func TestMachineID_NeedsAMachineID(t *testing.T) {
	root := machineRoot(t, map[string]string{"sys/class/dmi/id/product_uuid": "4c4c4544"})
	if id, err := machineIDUnder(root); err == nil {
		t.Errorf("got %q without a machine-id", id)
	}
}

// Skipping it would move the box to another account until the next good read.
func TestMachineID_AnUnreadableBoardIDIsAnError(t *testing.T) {
	root := machineRoot(t, map[string]string{
		"etc/machine-id":                  testMachineID,
		"sys/class/dmi/id/product_uuid/x": "a directory can't be read as a file",
	})
	if id, err := machineIDUnder(root); err == nil {
		t.Errorf("got %q with the board's ID unreadable", id)
	}
}
