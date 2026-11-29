// SPDX-License-Identifier: AGPL-3.0-or-later

package memlimit

import (
	"os"
	"path/filepath"
	"testing"
)

const mib = 1 << 20

func TestForSplitsWhatTheProgramsLeave(t *testing.T) {
	for _, tc := range []struct {
		limit, hub, bridge int64
	}{
		{0, DefaultHub, DefaultBridge},
		{192 * mib, 42 * mib, 86 * mib},
		{256 * mib, 64 * mib, 128 * mib},
		{96 * mib, MinHub, MinBridge},
		{32 * mib, MinHub, MinBridge}, // less than Reserve itself
	} {
		got := For(tc.limit)
		if got.Hub != tc.hub || got.Bridge != tc.bridge {
			t.Errorf("For(%d MiB) = hub %d MiB, bridge %d MiB, want %d and %d",
				tc.limit/mib, got.Hub/mib, got.Bridge/mib, tc.hub/mib, tc.bridge/mib)
		}
		if tc.limit > 0 && got.Cap != tc.limit {
			t.Errorf("For(%d MiB).Cap = %d", tc.limit/mib, got.Cap)
		}
		if tc.limit >= Reserve+MinHub+MinBridge && got.Hub+got.Bridge+Reserve > tc.limit {
			t.Errorf("For(%d MiB) leaves the programs no room", tc.limit/mib)
		}
	}
}

func TestReadTakesTheLowerLimit(t *testing.T) {
	for _, tc := range []struct {
		name      string
		high, max string // "" leaves the file out
		want      int64
	}{
		{"both", "201326592\n", "268435456\n", 192 * mib},
		{"max only", "max\n", "268435456\n", 256 * mib},
		{"high only", "134217728\n", "max\n", 128 * mib},
		{"neither", "max\n", "max\n", 0},
		{"no files", "", "", 0},
		{"garbage", "lots\n", "", 0},
	} {
		t.Run(tc.name, func(t *testing.T) {
			dir := t.TempDir()
			for name, v := range map[string]string{"memory.high": tc.high, "memory.max": tc.max} {
				if v != "" {
					if err := os.WriteFile(filepath.Join(dir, name), []byte(v), 0o644); err != nil {
						t.Fatal(err)
					}
				}
			}
			if got := Read(dir); got != tc.want {
				t.Errorf("Read = %d, want %d", got, tc.want)
			}
		})
	}
}

func TestEnv(t *testing.T) {
	if got := Env(86 * mib); got != "86MiB" {
		t.Errorf("Env = %q", got)
	}
}
