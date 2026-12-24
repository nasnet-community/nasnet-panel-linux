package system

import (
	"context"
	"errors"
	"fmt"
	"net"
	"net/netip"
	"slices"

	"github.com/vishvananda/netlink"
	"golang.org/x/sys/unix"
)

// EndTCP ends this machine's open connections to exactly these places and says
// how many it ended. IPv4 only, like the lines that change their way.
func EndTCP(ctx context.Context, to []netip.AddrPort) (int, error) {
	socks, err := netlink.SocketDiagTCP(unix.AF_INET)
	if err != nil && !errors.Is(err, netlink.ErrDumpInterrupted) {
		return 0, fmt.Errorf("list connections: %w", err)
	}
	ended := 0
	var failed error
	for _, s := range socks {
		ip, _ := netip.AddrFromSlice(s.ID.Destination.To4())
		if s.State != netlink.TCP_ESTABLISHED || !slices.Contains(to, netip.AddrPortFrom(ip, s.ID.DestinationPort)) {
			continue
		}
		if err := ctx.Err(); err != nil {
			return ended, err
		}
		err := netlink.SocketDestroy(
			&net.TCPAddr{IP: s.ID.Source, Port: int(s.ID.SourcePort)},
			&net.TCPAddr{IP: s.ID.Destination, Port: int(s.ID.DestinationPort)})
		switch {
		case err == nil:
			ended++
		case !errors.Is(err, unix.ENOENT): // that one ended by itself
			failed = fmt.Errorf("end a connection: %w", err)
		}
	}
	return ended, failed
}
