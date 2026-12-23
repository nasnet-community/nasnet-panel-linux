package usecase

import (
	"context"
	"sync"
	"time"

	"github.com/nasnet-community/nasnet-panel-linux/internal/network/domain"
)

const (
	gatewayPingWait  = 600 * time.Millisecond
	gatewayPingFresh = 5 * time.Second
	// Many routers don't answer pings; asking each time would slow every page.
	gatewayPingSilent = time.Minute
)

type gatewayPing struct {
	at time.Time
	ms time.Duration // 0 when it didn't answer
}

// gatewayPings times one ping to each line's gateway. The health loop only asks
// whether a gateway is there, which gives no time to show.
func (u *networkUsecase) gatewayPings(ctx context.Context, rows []domain.NetworkInterface, lines []lineNow) map[string]time.Duration {
	ping := u.PingGateway
	if ping == nil {
		ping = pingGateway
	}
	gateways := map[string]string{}
	for _, r := range rows {
		gateways[r.IfName] = r.LearnedGateway
		if r.Method == domain.MethodStatic && r.StaticGateway != "" {
			gateways[r.IfName] = r.StaticGateway
		}
	}
	u.pingMu.Lock()
	defer u.pingMu.Unlock()
	if u.pings == nil {
		u.pings = map[string]gatewayPing{}
	}
	var mu sync.Mutex
	var wg sync.WaitGroup
	fresh := map[string]gatewayPing{}
	for _, l := range lines {
		name, gw := l.IfName, gateways[l.IfName]
		age := time.Since(u.pings[name].at)
		if gw == "" || age < gatewayPingFresh || (u.pings[name].ms == 0 && age < gatewayPingSilent) {
			continue
		}
		wg.Go(func() {
			ctx, cancel := context.WithTimeout(ctx, gatewayPingWait)
			defer cancel()
			took, err := ping(ctx, name, gw)
			if err != nil {
				took = 0
			}
			mu.Lock()
			fresh[name] = gatewayPing{at: time.Now(), ms: took}
			mu.Unlock()
		})
	}
	wg.Wait()
	for name, p := range fresh {
		u.pings[name] = p
	}
	out := map[string]time.Duration{}
	for _, l := range lines {
		if p := u.pings[l.IfName]; p.ms > 0 {
			out[l.IfName] = p.ms
		}
	}
	return out
}
