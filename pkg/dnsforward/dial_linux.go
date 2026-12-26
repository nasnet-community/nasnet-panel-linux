package dnsforward

import (
	"syscall"

	"golang.org/x/sys/unix"
)

func bindVia(fd uintptr, via Via) error {
	if via.Mark != 0 {
		if err := unix.SetsockoptInt(int(fd), unix.SOL_SOCKET, unix.SO_MARK, int(via.Mark)); err != nil {
			return err
		}
	}
	if via.IfName != "" {
		return unix.SetsockoptString(int(fd), unix.SOL_SOCKET, unix.SO_BINDTODEVICE, via.IfName)
	}
	return nil
}

// blocked: the kernel has no route behind the mark, which is the kill switch at work.
func blockedErrno(e syscall.Errno) bool {
	switch e {
	case unix.EINVAL, unix.ENETUNREACH, unix.EHOSTUNREACH, unix.EACCES, unix.EPERM,
		unix.ENODEV, unix.ENETDOWN, unix.EADDRNOTAVAIL:
		return true
	}
	return false
}
