//go:build !linux

package dnsforward

import (
	"errors"
	"syscall"
)

// Nothing here can pick a way out, so nothing is sent.
func bindVia(uintptr, Via) error { return errors.New("choosing a way out needs Linux") }

func blockedErrno(syscall.Errno) bool { return false }
