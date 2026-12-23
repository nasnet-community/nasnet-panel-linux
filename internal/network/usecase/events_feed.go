package usecase

import (
	"context"
	"strings"
	"time"

	"github.com/nasnet-community/nasnet-panel-linux/internal/network/domain"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/feed"
)

// Two things this close together are one story: a VPN dropped, another took over.
const sameStory = 10 * time.Minute

// EventsFeed is what happened lately, newest first. It reads the stored spans,
// not the in-memory recorder, so a restart doesn't empty it.
func (u *networkUsecase) EventsFeed(ctx context.Context, limit int) ([]feed.Event, error) {
	var own []feed.Event
	if u.traffic != nil {
		spans, err := u.traffic.recent(ctx, time.Now())
		if err != nil {
			return nil, err
		}
		own = spanEvents(spans, u.uplinkLabels(ctx))
	}
	var others []feed.Event
	if u.OtherEvents != nil {
		// The other half is still worth showing without it.
		others, _ = u.OtherEvents(ctx, limit)
	}
	return feed.Latest(limit, own, others), nil
}

func (k *trafficKeeper) recent(ctx context.Context, now time.Time) ([]domain.PathSpan, error) {
	k.mu.Lock()
	defer k.mu.Unlock()
	return k.spansSince(ctx, now.Add(-trafficKeep).Unix())
}

// spanEvents tells the story of the spans, which come oldest first.
func spanEvents(spans []domain.PathSpan, labels map[string]string) []feed.Event {
	var out []feed.Event
	last := map[string]domain.PathSpan{}
	downSince := map[string]int64{}
	var drop domain.PathSpan
	blockedAt := func(at int64) bool {
		for _, s := range spans {
			if s.Subject == domain.PathForeign && s.State == domain.SpanBlocked &&
				s.FromUnix <= at+int64(sameStory/time.Second) && (s.Open || s.ToUnix > at) {
				return true
			}
		}
		return false
	}
	for _, s := range spans {
		line, isLine := strings.CutPrefix(s.Subject, lineSubject)
		if !isLine && !strings.HasPrefix(s.Subject, vpnSubject) {
			continue
		}
		p := last[s.Subject]
		last[s.Subject] = s
		at := time.Unix(s.FromUnix, 0)
		joined := p.ToUnix == s.FromUnix && p.Subject != ""
		since, wasDown := downSince[s.Subject]
		if isLine {
			if labels[line] != "" {
				line = labels[line]
			}
			switch {
			case s.State == domain.SpanDown && joined:
				downSince[s.Subject] = s.FromUnix
				out = append(out, feed.New(at, "line_stopped", map[string]any{"line": line}))
			case s.State == domain.SpanWorking && wasDown:
				delete(downSince, s.Subject)
				out = append(out, feed.New(at, "line_back", map[string]any{"line": line, "seconds": s.FromUnix - since}))
			}
			continue
		}
		switch {
		case s.State == domain.SpanDown && joined && p.State == domain.SpanInUse:
			downSince[s.Subject], drop = s.FromUnix, s
			out = append(out, feed.New(at, "vpn_stopped", map[string]any{
				"vpn": s.Name, "blocked": blockedAt(s.FromUnix)}))
		case s.State == domain.SpanInUse && wasDown:
			delete(downSince, s.Subject)
			out = append(out, feed.New(at, "vpn_back", map[string]any{"vpn": s.Name, "seconds": s.FromUnix - since}))
		case s.State == domain.SpanInUse && drop.Subject != "" && drop.Subject != s.Subject &&
			at.Sub(time.Unix(drop.FromUnix, 0)) <= sameStory:
			out = append(out, feed.New(at, "vpn_took_over", map[string]any{"vpn": s.Name, "instead_of": drop.Name}))
		}
	}
	return out
}
