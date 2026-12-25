package tool

import (
	"os"

	"github.com/nasnet-community/nasnet-panel-linux/internal/tool/ui"
)

// ActionUninstall saves the panel's data and removes the panel.
func ActionUninstall(cfg *Config) {
	runScript(cfg, "uninstall")
	ui.PressAnyKey()
	if _, err := os.Stat(cfg.EnvFile); err != nil {
		os.Exit(0) // nothing left to manage
	}
}
