package usecase

import (
	"context"
	"net/netip"
	"sync"
	"time"

	"github.com/nasnet-community/nasnet-panel-linux/internal/network/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/network/system"
)

const (
	byCable = "cable"
	byWifi  = "wifi"
)

const (
	// Two people looking share one reading.
	deviceRateFresh = 2 * time.Second
	// Older than this the last reading says nothing about now. It also keeps
	// under the time a closed connection stays listed.
	deviceRateStale = 30 * time.Second
	// How long the first reading waits for a second one to compare with.
	deviceRateFirst = 700 * time.Millisecond
)

type flowKey struct {
	proto, src, dst string
	sport, dport    uint16
}

// deviceRates works out what each home device moves from the kernel's
// connection list, which already counts bytes. It reads only when asked, so it
// costs nothing with no page open.
type deviceRates struct {
	mu    sync.Mutex
	flows map[flowKey]byteCount // orig and reply bytes
	at    time.Time
	bps   map[string]byteCount // by address
}

// read returns bits a second by address, rx being what the device downloads.
// Not ok means the kernel wouldn't say.
func (r *deviceRates) read(ctx context.Context, src system.FlowSource, home netip.Prefix) (map[string]byteCount, bool) {
	r.mu.Lock()
	defer r.mu.Unlock()
	age := time.Since(r.at)
	if r.bps != nil && age < deviceRateFresh {
		return r.bps, true
	}
	if r.flows == nil || age > deviceRateStale {
		if !r.sample(ctx, src, home) {
			return nil, false
		}
		select {
		case <-ctx.Done():
			return nil, false
		case <-time.After(deviceRateFirst):
		}
	}
	return r.bps, r.sample(ctx, src, home)
}

func (r *deviceRates) sample(ctx context.Context, src system.FlowSource, home netip.Prefix) bool {
	flows, err := src.Conntrack(ctx)
	if err != nil {
		return false
	}
	now := time.Now()
	r.bps = flowRates(r.flows, flows, home, now.Sub(r.at))
	r.flows, r.at = make(map[flowKey]byteCount, len(flows)), now
	for i := range flows {
		if a, b := flowEnds(&flows[i], home); a != "" || b != "" {
			r.flows[keyOf(&flows[i])] = byteCount{int64(flows[i].OrigBytes), int64(flows[i].ReplyBytes)}
		}
	}
	return true
}

func keyOf(f *system.CTFlow) flowKey {
	return flowKey{f.Proto, f.SrcIP, f.DstIP, f.SrcPort, f.DstPort}
}

// flowEnds names the home devices on either end: who opened it, and who answers
// when it came in through a port forward.
func flowEnds(f *system.CTFlow, home netip.Prefix) (opened, answers string) {
	in := func(s string) bool {
		ip, err := netip.ParseAddr(s)
		return err == nil && home.Contains(ip) && ip != home.Addr()
	}
	if in(f.SrcIP) {
		opened = f.SrcIP
	}
	if in(f.ReplySrcIP) {
		answers = f.ReplySrcIP
	}
	return opened, answers
}

func flowRates(before map[flowKey]byteCount, flows []system.CTFlow, home netip.Prefix, took time.Duration) map[string]byteCount {
	out := map[string]byteCount{}
	if before == nil || took <= 0 {
		return out
	}
	for i := range flows {
		f := &flows[i]
		opened, answers := flowEnds(f, home)
		if opened == "" && answers == "" {
			continue
		}
		orig, reply := int64(f.OrigBytes), int64(f.ReplyBytes)
		// A smaller count is a new connection on the same ports.
		if was, ok := before[keyOf(f)]; ok && was.rx <= orig && was.tx <= reply {
			orig, reply = orig-was.rx, reply-was.tx
		}
		if opened != "" {
			out[opened] = out[opened].plus(byteCount{rx: reply, tx: orig})
		}
		if answers != "" {
			out[answers] = out[answers].plus(byteCount{rx: orig, tx: reply})
		}
	}
	for ip, n := range out {
		out[ip] = byteCount{int64(float64(n.rx) * 8 / took.Seconds()), int64(float64(n.tx) * 8 / took.Seconds())}
	}
	return out
}

// addLinks says how each device is connected and what it moves now.
func (u *networkUsecase) addLinks(ctx context.Context, lan *domain.LANConfig, ds []LANDevice) {
	radio := map[string]bool{}
	if u.IfRepo != nil {
		rows, _ := u.IfRepo.List(ctx)
		for _, r := range rows {
			radio[r.IfName] = radio[r.IfName] || r.PhyName != "" // a gone card can have the same name
		}
	}
	online := false
	for i := range ds {
		switch {
		case ds[i].Port == "": // only a lease; it isn't here now
		case radio[ds[i].Port]:
			ds[i].By = byWifi
		default:
			ds[i].By = byCable
		}
		online = online || ds[i].Online
	}
	home, err := netip.ParsePrefix(lan.CIDR)
	if err != nil || !online {
		return
	}
	bps, ok := u.devRates.read(ctx, u.flowSource(), home)
	if !ok {
		return
	}
	for i := range ds {
		for _, ip := range ds[i].IPs {
			ds[i].RxBps += bps[ip].rx
			ds[i].TxBps += bps[ip].tx
		}
	}
}
