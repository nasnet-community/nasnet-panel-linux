package geoip

import (
	_ "embed"
	"fmt"
	"net/netip"
	"strings"
	"sync"
)

//go:generate go run ../../cmd/gen-iran-list -release 202612250510 -o iran_announced.txt

//go:embed iran_announced.txt
var iranText string

// IranAnnounced is the build's own list of Iranian ranges, for a VPS and for a
// router that has downloaded none yet. Only what networks in Iran announce: a
// block rented out abroad would otherwise skip the VPN. Don't change it.
var IranAnnounced = sync.OnceValues(func() (*CIDRSet, error) {
	cs := &CIDRSet{Code: "IR"}
	for n, line := range strings.Split(iranText, "\n") {
		line = strings.TrimSpace(line)
		if line == "" || line[0] == '#' {
			continue
		}
		p, err := netip.ParsePrefix(line)
		switch {
		case err != nil || p != p.Masked():
			return nil, fmt.Errorf("iran_announced.txt line %d: %q", n+1, line)
		case p.Addr().Is4():
			cs.V4 = append(cs.V4, line)
		default:
			cs.V6 = append(cs.V6, line)
		}
	}
	return cs, nil
})
