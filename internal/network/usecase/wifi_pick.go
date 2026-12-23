package usecase

import (
	"context"
	"net/netip"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/nasnet-community/nasnet-panel-linux/internal/network/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/network/system"
)

// homeCountry is the country of the domestic ranges the panel ships.
const homeCountry = "IR"

func (u *networkUsecase) air() system.Air {
	if u.Air != nil {
		return u.Air
	}
	return system.NewAir()
}

// PickCountry finds the country the radios have to follow: what they already
// follow, then the line's address, then the clock's timezone.
func (u *networkUsecase) PickCountry(ctx context.Context) string {
	if code, err := u.air().Country(ctx); err == nil && !system.RegDomainIsUnset(code) {
		return code
	}
	if u.hasDomesticAddress(ctx) {
		return homeCountry
	}
	if code := countryFromTimezone("/"); code != "" {
		return code
	}
	return homeCountry
}

// hasDomesticAddress looks at what the search for lines found and at the
// addresses the ports hold now.
func (u *networkUsecase) hasDomesticAddress(ctx context.Context) bool {
	for _, a := range u.foundPublicAddrs() {
		if u.IsDomesticAddr(ctx, a) {
			return true
		}
	}
	if u.Backend == nil {
		return false
	}
	addrs, err := u.Backend.Addrs(ctx)
	if err != nil {
		return false
	}
	for _, a := range addrs {
		p, err := netip.ParsePrefix(a.CIDR)
		if err == nil && !p.Addr().IsPrivate() && u.IsDomesticAddr(ctx, p.Addr()) {
			return true
		}
	}
	return false
}

// countryFromTimezone reads the zone the clock is set to and looks it up in the
// table every system ships.
func countryFromTimezone(root string) string {
	zone := ""
	if dst, err := os.Readlink(filepath.Join(root, "etc/localtime")); err == nil {
		_, zone, _ = strings.Cut(dst, "zoneinfo/")
	}
	if zone == "" {
		if b, err := os.ReadFile(filepath.Join(root, "etc/timezone")); err == nil {
			zone = strings.TrimSpace(string(b))
		}
	}
	if zone == "" {
		return ""
	}
	// zone.tab first: it has one country per line
	for _, name := range []string{"zone.tab", "zone1970.tab"} {
		b, err := os.ReadFile(filepath.Join(root, "usr/share/zoneinfo", name))
		if err != nil {
			continue
		}
		for _, line := range strings.Split(string(b), "\n") {
			f := strings.Split(line, "\t")
			if strings.HasPrefix(line, "#") || len(f) < 3 || strings.TrimSpace(f[2]) != zone {
				continue
			}
			code, _, _ := strings.Cut(f[0], ",")
			return code
		}
	}
	return ""
}

// PickChannel listens and takes the quietest channel. A card that is already
// an access point can't listen, so it keeps the one it has.
func (u *networkUsecase) PickChannel(ctx context.Context, row domain.NetworkInterface, caps system.RadioCaps,
	band system.Band, stored domain.WifiConfig) int {

	nets, err := u.listen(ctx, row)
	if err != nil && stored.Channel > 0 && stored.Band == string(band) {
		for _, ch := range caps.BeaconableChannels(band) {
			if ch.Number == stored.Channel {
				return stored.Channel
			}
		}
	}
	ch, err := system.QuietChannel(caps, band, nets)
	if err != nil {
		// hostapd's own check says why, once the country is really set
		return 0
	}
	return ch
}

const listenTimeout = 12 * time.Second

// listen scans with one radio, raising it just for that when it is down.
func (u *networkUsecase) listen(ctx context.Context, row domain.NetworkInterface) ([]system.AirNetwork, error) {
	ctx, cancel := context.WithTimeout(ctx, listenTimeout)
	defer cancel()
	k := u.lines()
	if st, err := k.Link(ctx, row.IfName); err == nil && !st.Up {
		if err := k.SetUp(ctx, row.IfName, true); err != nil {
			return nil, err
		}
		defer func() { _ = k.SetUp(context.WithoutCancel(ctx), row.IfName, false) }()
	}
	var nets []system.AirNetwork
	var err error
	// "Busy" means another scan is running; it's over in a moment
	for try := range 3 {
		if try > 0 {
			select {
			case <-ctx.Done():
				return nil, ctx.Err()
			case <-time.After(listenRetry):
			}
		}
		if nets, err = u.air().Scan(ctx, row.IfName); err == nil || !strings.Contains(err.Error(), "busy") {
			break
		}
	}
	return nets, err
}

var listenRetry = time.Second
