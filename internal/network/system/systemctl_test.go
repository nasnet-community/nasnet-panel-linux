package system

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/stretchr/testify/require"
)

// Several quick changes, or a change and its undo, must not run into the start limit.
func TestSystemctl_ARestartIsNeverOneTooMany(t *testing.T) {
	dir := t.TempDir()
	said := filepath.Join(dir, "said")
	put(t, filepath.Join(dir, "systemctl"), "#!/bin/sh\necho \"$*\" >> "+said+"\n[ \"$1\" != reset-failed ]\n", 0o755)
	t.Setenv("PATH", dir)

	require.NoError(t, systemctl(t.Context(), "restart", "dnsmasq"))
	require.NoError(t, systemctl(t.Context(), "stop", "hostapd"))
	require.NoError(t, HostTools{}.withDefaults().Systemctl(t.Context(), "restart", "hostapd"))

	b, err := os.ReadFile(said)
	require.NoError(t, err)
	require.Equal(t, "reset-failed dnsmasq\nrestart dnsmasq\nstop hostapd\nreset-failed hostapd\nrestart hostapd\n", string(b))
}
