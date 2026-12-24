//go:build !linux

package system

import (
	"context"
	"errors"
	"net/netip"
)

func EndTCP(context.Context, []netip.AddrPort) (int, error) {
	return 0, errors.New("ending connections needs Linux")
}
