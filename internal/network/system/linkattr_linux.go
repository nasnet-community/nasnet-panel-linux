//go:build linux

package system

import (
	"context"
	"errors"
	"fmt"
	"net"
	"os"

	"github.com/vishvananda/netlink"
	"golang.org/x/sys/unix"
)

type netlinkTuner struct{}

func NewLinkTuner() LinkTuner { return netlinkTuner{} }

func (netlinkTuner) LinkAttrs(context.Context) (map[string]LinkAttr, error) {
	links, err := netlink.LinkList()
	if err != nil {
		return nil, err
	}
	out := map[string]LinkAttr{}
	for _, l := range links {
		at := l.Attrs()
		if l.Type() != "device" || at.Flags&net.FlagLoopback != 0 || len(at.HardwareAddr) != 6 {
			continue
		}
		// iwd and hostapd own a radio's address
		if _, err := os.Stat("/sys/class/net/" + at.Name + "/phy80211"); err == nil {
			continue
		}
		out[at.Name] = LinkAttr{MTU: at.MTU, MAC: at.HardwareAddr.String()}
	}
	return out, nil
}

func (netlinkTuner) SetLinkAttr(_ context.Context, ifName string, want LinkAttr) error {
	link, err := netlink.LinkByName(ifName)
	if err != nil {
		return fmt.Errorf("%s: %w", ifName, err)
	}
	if want.MAC != "" {
		hw, err := net.ParseMAC(want.MAC)
		if err != nil {
			return fmt.Errorf("%s: %w", ifName, err)
		}
		err = netlink.LinkSetHardwareAddr(link, hw)
		if errors.Is(err, unix.EBUSY) {
			// Some cards only take a new address while they are down
			if err = netlink.LinkSetDown(link); err == nil {
				err = netlink.LinkSetHardwareAddr(link, hw)
				if upErr := netlink.LinkSetUp(link); err == nil {
					err = upErr
				}
			}
		}
		if err != nil {
			return fmt.Errorf("set the MAC address of %s: %w", ifName, err)
		}
	}
	if want.MTU != 0 {
		if err := netlink.LinkSetMTU(link, want.MTU); err != nil {
			return fmt.Errorf("set the packet size of %s to %d: %w", ifName, want.MTU, err)
		}
	}
	return nil
}
