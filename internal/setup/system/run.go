// Package system is the setup's hand on the server itself: ports, the host's
// firewall and a packet counter.
package system

import (
	"bytes"
	"context"
	"fmt"
	"os"
	"os/exec"
	"strings"
	"time"
)

// Runner runs a program with an optional stdin and returns all it printed.
type Runner func(ctx context.Context, stdin, name string, args ...string) (string, error)

const commandTimeout = 15 * time.Second

// Exec is the real Runner.
func Exec(ctx context.Context, stdin, name string, args ...string) (string, error) {
	ctx, cancel := context.WithTimeout(ctx, commandTimeout)
	defer cancel()
	cmd := exec.CommandContext(ctx, name, args...)
	// The answers below are matched as English.
	cmd.Env = append(os.Environ(), "LC_ALL=C", "LANG=C")
	if stdin != "" {
		cmd.Stdin = strings.NewReader(stdin)
	}
	var out bytes.Buffer
	cmd.Stdout, cmd.Stderr = &out, &out
	if err := cmd.Run(); err != nil {
		return out.String(), fmt.Errorf("%s: %w: %s", name, err, strings.TrimSpace(out.String()))
	}
	return out.String(), nil
}
