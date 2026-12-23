// SPDX-License-Identifier: AGPL-3.0-or-later

//go:build unix

package main

import (
	"context"
	"testing"
	"time"

	"golang.org/x/sys/unix"
)

// The kernel probes a connection to a portal far sooner than Xray's own
// keepalive would, so a quiet one whose peer is gone fails in about a minute.
func TestTheKernelProbesAConnectionToAPortal(t *testing.T) {
	s := testSpec()
	tr := newTracker(s, time.Now)
	src, dest := portalOf(s, 0)
	end, _ := tcpPair(t)
	l := tr.wrap(context.Background(), src, dest, end).(*linkConn)

	raw, err := l.SyscallConn()
	if err != nil {
		t.Fatal(err)
	}
	var on, every, count int
	var errs [3]error
	if err := raw.Control(func(fd uintptr) {
		on, errs[0] = unix.GetsockoptInt(int(fd), unix.SOL_SOCKET, unix.SO_KEEPALIVE)
		every, errs[1] = unix.GetsockoptInt(int(fd), unix.IPPROTO_TCP, unix.TCP_KEEPINTVL)
		count, errs[2] = unix.GetsockoptInt(int(fd), unix.IPPROTO_TCP, unix.TCP_KEEPCNT)
	}); err != nil {
		t.Fatal(err)
	}
	for _, err := range errs {
		if err != nil {
			t.Fatal(err)
		}
	}
	if on == 0 || every != int(linkKeepAlive.Interval/time.Second) || count != linkKeepAlive.Count {
		t.Errorf("keepalive on=%d every=%ds count=%d, want on, every %s, %d probes", on, every, count, linkKeepAlive.Interval, linkKeepAlive.Count)
	}
}
