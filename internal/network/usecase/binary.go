package usecase

import (
	"os"
	"os/exec"
)

func binaryExists(name string) bool {
	_, err := exec.LookPath(name)
	return err == nil
}

// Debian and Ubuntu keep the iwd daemon out of PATH.
var iwdPaths = []string{"/usr/libexec/iwd", "/usr/lib/iwd/iwd"}

func iwdInstalled() bool {
	for _, p := range iwdPaths {
		if st, err := os.Stat(p); err == nil && !st.IsDir() {
			return true
		}
	}
	return binaryExists("iwd")
}
