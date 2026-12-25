package tool

import (
	"bytes"
	"os"
	"os/exec"
	"path/filepath"

	"github.com/nasnet-community/nasnet-panel-linux/internal/tool/ui"
)

// runScript hands a job over to nasnet-tool.sh, so restoring and uninstalling
// have one implementation. It reports whether the job went well.
func runScript(cfg *Config, args ...string) bool {
	script := findScript(cfg)
	if script == "" {
		ui.StepFail("nasnet-tool.sh isn't next to the panel, and this needs it. Nothing was changed.")
		return false
	}
	cmd := exec.Command("bash", append([]string{script}, args...)...)
	cmd.Stdin, cmd.Stdout, cmd.Stderr = os.Stdin, os.Stdout, os.Stderr
	return cmd.Run() == nil
}

func findScript(cfg *Config) string {
	dirs := []string{cfg.ProjectDir, cfg.InstallDir}
	if exe, err := os.Executable(); err == nil {
		dirs = append(dirs, filepath.Dir(exe))
	}
	for _, dir := range dirs {
		script := filepath.Join(dir, "nasnet-tool.sh")
		// an older script doesn't know these commands and would open its menu
		if b, err := os.ReadFile(script); err == nil && bytes.Contains(b, []byte("action_restore_file()")) {
			return script
		}
	}
	return ""
}
