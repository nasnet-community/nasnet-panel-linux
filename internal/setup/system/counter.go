package system

import (
	"context"
	"encoding/json"
	"fmt"
	"sync"
	"time"

	"github.com/nasnet-community/nasnet-panel-linux/pkg/logger"
)

// CounterTable is a table of our own, so removing it can't touch another rule.
const CounterTable = "nasnet_setup"

// counterIdle removes the counter when nobody asks about it any more.
const counterIdle = 10 * time.Minute

// Counter counts the packets that reach one port from outside.
type Counter struct {
	run  Runner
	idle time.Duration

	mu    sync.Mutex
	port  Port
	on    bool
	timer *time.Timer
}

func NewCounter(run Runner) *Counter {
	if run == nil {
		run = Exec
	}
	return &Counter{run: run, idle: counterIdle}
}

// Packets returns how many packets reached p since it was first asked about,
// or -1 when this server can't count them.
func (c *Counter) Packets(ctx context.Context, p Port) int64 {
	c.mu.Lock()
	defer c.mu.Unlock()
	if !c.on || c.port != p {
		if err := c.start(ctx, p); err != nil {
			logger.GetLogger().WithError(err).Info("[Setup] Can't count packets on this server")
			return -1
		}
	}
	c.timer.Reset(c.idle)
	n, err := c.read(ctx)
	if err != nil {
		// Someone flushed the rules; the next question starts a new counter.
		c.on = false
		return -1
	}
	return n
}

func (c *Counter) start(ctx context.Context, p Port) error {
	// Ahead of every other rule, so a drop later on still counts as reached.
	script := fmt.Sprintf(`table inet %[1]s
delete table inet %[1]s
table inet %[1]s {
	chain reached {
		type filter hook prerouting priority -350; policy accept;
		iif "lo" return
		%[2]s dport %[3]d counter
	}
}
`, CounterTable, p.Proto, p.Number)
	if _, err := c.run(ctx, script, "nft", "-f", "-"); err != nil {
		return err
	}
	c.port, c.on = p, true
	if c.timer == nil {
		c.timer = time.AfterFunc(c.idle, c.Stop)
	}
	return nil
}

func (c *Counter) read(ctx context.Context) (int64, error) {
	out, err := c.run(ctx, "", "nft", "-j", "list", "table", "inet", CounterTable)
	if err != nil {
		return 0, err
	}
	var l nftList
	if err := json.Unmarshal([]byte(out), &l); err != nil {
		return 0, err
	}
	for _, o := range l.Nftables {
		if o.Rule == nil {
			continue
		}
		for _, e := range o.Rule.Expr {
			var n struct {
				Packets int64 `json:"packets"`
			}
			if raw, ok := e["counter"]; ok && json.Unmarshal(raw, &n) == nil {
				return n.Packets, nil
			}
		}
	}
	return 0, fmt.Errorf("no counter in table %s", CounterTable)
}

// Stop removes the counter.
func (c *Counter) Stop() {
	c.mu.Lock()
	defer c.mu.Unlock()
	if !c.on {
		return
	}
	c.on = false
	if c.timer != nil {
		c.timer.Stop()
	}
	c.remove()
}

// Clean removes a counter an earlier run left behind.
func (c *Counter) Clean() {
	c.mu.Lock()
	defer c.mu.Unlock()
	if !c.on {
		c.remove()
	}
}

func (c *Counter) remove() {
	ctx, cancel := context.WithTimeout(context.Background(), commandTimeout)
	defer cancel()
	_, _ = c.run(ctx, "", "nft", "delete", "table", "inet", CounterTable)
}
