package usecase

import (
	"context"
	"time"

	"github.com/nasnet-community/nasnet-panel-linux/internal/homevpn/domain"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/logger"
)

// firstLine finds out if Xray started before the home internet line was there.
type firstLine struct {
	looked, missed bool
	cameAt         time.Time
}

// see takes one more look. It is over when Xray had the line all along, or when
// the line came later and is still there at the next look.
func (f *firstLine) see(line domain.LineStatus, now time.Time) (over bool) {
	first := !f.looked
	f.looked = true
	if !line.Up || !line.Address.IsValid() {
		// Right after a start a good line may not have been asked yet.
		f.missed = f.missed || !first || !line.Address.IsValid()
		f.cameAt = time.Time{}
		return false
	}
	if f.missed && f.cameAt.IsZero() {
		f.cameAt = now
		return false
	}
	return true
}

// waitForLine restarts Xray once if the line came after it. A line that comes
// and goes later changes nothing.
func (s *Service) waitForLine(ctx context.Context) {
	var line firstLine
	for s.pairsHere() {
		now, err := s.p.Lines.HomeLine(ctx)
		if err == nil && line.see(now, s.d.Now()) {
			if !line.missed {
				return
			}
			if err = guard(func() error { return s.restartOnce(ctx, line.cameAt) }); err == nil {
				return
			}
			warn(err, "Can't restart Xray for the home internet line; trying again")
		}
		select {
		case <-ctx.Done():
			return
		case <-time.After(s.waits.line):
		}
	}
}

// pairsHere is whether this router's own Xray pairs with a site.
func (s *Service) pairsHere() bool {
	part, _ := s.XrayPart(s.d.Nodes.LocalNodeID())
	return len(part.InboundTags) > 0
}

func (s *Service) restartOnce(ctx context.Context, cameAt time.Time) error {
	end, err := s.claimLater(ctx)
	if err != nil {
		return err
	}
	defer end()
	id := s.d.Nodes.LocalNodeID()
	node, err := s.d.Nodes.GetNodeWithSystemStats(ctx, id)
	if err != nil {
		return err
	}
	startedAt := s.d.Now().Add(-time.Duration(node.XrayUptime) * time.Second)
	if !s.pairsHere() || node.XrayStopped || startedAt.After(cameAt) {
		return nil
	}
	// REALITY asks the site how it answers only once, when Xray starts: without the line it never learned it.
	if err := s.d.Nodes.RestartXray(ctx, id); err != nil {
		return err
	}
	logger.GetLogger().Info("[HomeVPN] Xray started before the home internet line was there, so it was restarted once")
	return nil
}
