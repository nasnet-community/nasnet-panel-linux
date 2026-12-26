package usecase

import (
	"context"
	"strings"
	"time"

	"github.com/nasnet-community/nasnet-panel-linux/internal/network/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/network/system"
)

func (u *networkUsecase) air() system.Air {
	if u.Air != nil {
		return u.Air
	}
	return system.NewAir()
}

// PickChannel listens and takes the quietest channel when a card's Wi-Fi is turned
// on. One that is on already keeps its channel: a hop throws everyone off.
func (u *networkUsecase) PickChannel(ctx context.Context, row domain.NetworkInterface, caps system.RadioCaps,
	band system.Band, stored domain.WifiConfig) int {

	keep := stored.Mode == "ap" && stored.Band == string(band) && caps.Allows(band, stored.Channel)
	if keep && stored.Enabled {
		return stored.Channel
	}
	nets, err := u.listen(ctx, row)
	if err != nil && keep {
		return stored.Channel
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
