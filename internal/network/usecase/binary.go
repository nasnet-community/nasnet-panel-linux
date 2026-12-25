package usecase

import (
	"os/exec"

	"github.com/nasnet-community/nasnet-panel-linux/internal/network/system"
)

func binaryExists(name string) bool {
	_, err := exec.LookPath(name)
	return err == nil
}

func iwdInstalled() bool { return system.IWDPath() != "" }
