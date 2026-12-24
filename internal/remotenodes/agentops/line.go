// SPDX-License-Identifier: AGPL-3.0-or-later

package agentops

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"sync"
	"time"

	"github.com/nasnet-community/mtproto-remote-plugin/installer"
)

// lineLimits is how long a line may give no sign of life before it is given up.
type lineLimits struct {
	dial    time.Duration // to connect, and then to shake hands
	signIn  time.Duration // for all of it, with the first command
	command time.Duration
	write   time.Duration // for one write to leave this machine
	quiet   time.Duration // with nothing back during an upload
}

// OpenSSH answers an upload about every 96 KB, so quiet still allows 2 KB/s.
var defaultLimits = lineLimits{
	dial: 20 * time.Second, signIn: 40 * time.Second, command: 2 * time.Minute, write: 20 * time.Second, quiet: time.Minute,
}

func (e *Env) limits() lineLimits { return cmp.Or(e.line, defaultLimits) }

// lineConn is a connection that ends itself on a line that went silent. An SSH
// session can't be closed while a write is stuck; only the socket can.
type lineConn struct {
	net.Conn
	limit time.Duration

	mu    sync.Mutex
	quiet time.Duration // 0 while silence is fine
	room  int           // bytes that may still come in, 0 for no limit
}

// maxAnswer is the most a server may send for one command. All of it is kept in
// memory, and a long list of firewall rules has about 1 MB.
const maxAnswer = 4 << 20

var errTooMuch = errors.New("the server sends more than it should")

// answer gives the next command's answer its room.
func (c *lineConn) answer() {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.room = maxAnswer
}

func (c *lineConn) Write(p []byte) (int, error) {
	c.Conn.SetWriteDeadline(time.Now().Add(c.limit))
	n, err := c.Conn.Write(p)
	if errors.Is(err, os.ErrDeadlineExceeded) {
		c.Conn.Close()
	}
	return n, err
}

func (c *lineConn) Read(p []byte) (int, error) {
	n, err := c.Conn.Read(p)
	c.mu.Lock()
	defer c.mu.Unlock()
	if err == nil && c.quiet > 0 {
		c.Conn.SetReadDeadline(time.Now().Add(c.quiet))
	}
	if c.room > 0 {
		if c.room -= n; c.room <= 0 {
			c.Conn.Close()
			return 0, errTooMuch
		}
	}
	return n, err
}

// watch gives the line up when nothing arrives for limit, until stop is called.
func (c *lineConn) watch(limit time.Duration) (stop func()) {
	set := func(quiet time.Duration, until time.Time) {
		c.mu.Lock()
		defer c.mu.Unlock()
		c.quiet = quiet
		c.Conn.SetReadDeadline(until)
	}
	set(limit, time.Now().Add(limit))
	return func() { set(0, time.Time{}) }
}

// lineShell is a signed-in server and the connection to it.
type lineShell struct {
	*installer.Conn
	line *lineConn
}

// Run and Root leave ctx to bounded, which closes the connection. The library
// would answer at once, and read an output that is still coming in.
func (s *lineShell) Run(ctx context.Context, cmd string, stdin io.Reader) (string, error) {
	s.line.answer()
	return s.Conn.Run(context.WithoutCancel(ctx), cmd, stdin)
}

func (s *lineShell) Root(ctx context.Context, cmd string, stdin io.Reader) (string, error) {
	s.line.answer()
	return s.Conn.Root(context.WithoutCancel(ctx), cmd, stdin)
}

func (s *lineShell) watch(limit time.Duration) (stop func()) { return s.line.watch(limit) }

// signIn is installer.Connect with an end to it: the command that comes with
// a login waits for as long as the connection lives.
func (e *Env) signIn(ctx context.Context, t installer.Target) (Shell, error) {
	sctx, cancel := context.WithTimeout(ctx, e.limits().signIn)
	defer cancel()
	sh, release := &lineShell{}, func() bool { return true }
	t.Timeout = e.limits().signIn // the library's own, which must not end before sctx
	dial := t.Dial
	t.Dial = func(_ context.Context, network, addr string) (net.Conn, error) {
		dctx, cancel := context.WithTimeout(sctx, e.limits().dial)
		defer cancel()
		c, err := dial(dctx, network, addr)
		if err != nil {
			return nil, err
		}
		sh.line = c.(*lineConn)
		sh.line.answer()
		release = context.AfterFunc(sctx, func() { c.Close() })
		return c, nil
	}
	var err error
	sh.Conn, err = installer.Connect(context.WithoutCancel(ctx), t) // sctx closes the connection
	if !release() {
		if err == nil {
			sh.Conn.Close()
		}
		return nil, fmt.Errorf("it stopped answering: %w", sctx.Err())
	}
	if err != nil {
		return nil, err
	}
	return sh, nil
}
