package system

import (
	"context"
	"fmt"
	"os/exec"
	"strings"
)

// Forget empties dnsmasq's memory and has it read the hosts files again.
func (d *DNSMasq) Forget(ctx context.Context) error {
	if _, err := exec.LookPath("systemctl"); err != nil {
		return nil
	}
	out, err := exec.CommandContext(ctx, "systemctl", "kill", "--signal=HUP", "dnsmasq.service").CombinedOutput()
	if err != nil {
		return fmt.Errorf("clear the DNS cache: %w (output: %s)", err, strings.TrimSpace(string(out)))
	}
	return nil
}
