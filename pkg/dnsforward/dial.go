package dnsforward

import (
	"context"
	"errors"
	"net"
	"syscall"
	"time"
)

// DialFunc opens a socket that can only leave by via.
type DialFunc func(ctx context.Context, network, addr string, via Via) (net.Conn, error)

var errNoWay = errors.New("no way out was named for this question")

// Dial is the real one.
func Dial(ctx context.Context, network, addr string, via Via) (net.Conn, error) {
	if via.Mark == 0 && via.IfName == "" {
		return nil, errNoWay
	}
	d := net.Dialer{
		Timeout: 3 * time.Second,
		Control: func(_, _ string, c syscall.RawConn) error {
			var serr error
			if err := c.Control(func(fd uintptr) { serr = bindVia(fd, via) }); err != nil {
				return err
			}
			return serr
		},
	}
	return d.DialContext(ctx, network, addr)
}
