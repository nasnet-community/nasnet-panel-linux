package usecase

import (
	"context"
	"errors"
	"time"

	"github.com/nasnet-community/nasnet-panel-linux/internal/homevpn/domain"
	nodeUC "github.com/nasnet-community/nasnet-panel-linux/internal/node/usecase"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/logger"
)

// tried is a build the VPS didn't take.
type tried struct {
	domain.VPSUpdate
	At    time.Time `json:"at"`
	Times int       `json:"times"`
	// Never is one that cut people off. Only a person sends it again.
	Never bool `json:"never,omitempty"`
}

func (t tried) same(u domain.VPSUpdate) bool { return t.To == u.To && t.Build == u.Build }

// next is when it may be tried again: later each time, up to most of a day.
func (t tried) next() time.Time { return t.At.Add(lookBroken << min(t.Times-1, 7)) }

// updateVPS brings the VPS to what this router runs, and says when to look
// again. It is asked right after a start: the panel may have been updated.
func (s *Service) updateVPS(ctx context.Context) time.Duration {
	// Sending takes minutes on a slow line, and no person waits for that.
	ctx, end, err := s.aside(ctx)
	if err != nil {
		return 0 // somebody changes something: at the next look
	}
	defer end()
	sv := s.now().Server
	if sv == nil || sv.Off || !sv.installed() {
		return 0
	}
	list, err := s.p.VPS.NewerForVPS(ctx, sv.VPS.VPSInstalled, s.d.Nodes.BuiltinXray(ctx))
	if err != nil {
		warn(err, "Can't tell what runs on the VPS")
		return lookBroken
	}
	wait := lookWorking
	for _, u := range list {
		if t := sv.VPS.Tried[u.Part]; t.same(u) {
			if t.Never {
				continue
			}
			if s.d.Now().Before(t.next()) {
				wait = lookBroken
				continue
			}
		}
		if s.sendToVPS(ctx, *sv, u) != nil {
			return lookBroken
		}
	}
	return wait
}

// sendToVPS sends one build and notes how it went.
func (s *Service) sendToVPS(ctx context.Context, sv server, u domain.VPSUpdate) error {
	err := guard(func() error { return s.p.VPS.UpdateVPS(ctx, sv.VPS.VPSInstalled, u, sv.TunnelID) })
	wentBack := errors.Is(err, domain.ErrWentBack)
	if err != nil && !wentBack && ctx.Err() != nil {
		return err // it gave way, that is no failed try
	}
	ctx = context.WithoutCancel(ctx)
	never := wentBack
	if wentBack {
		// Without the line nobody could come back, whatever the VPS runs.
		line, lineErr := s.p.Lines.HomeLine(ctx)
		never = lineErr == nil && line.Up
	}
	warn(s.saveServer(ctx, func(v *server) {
		if v.VPS == nil || v.NodeID != sv.NodeID {
			return
		}
		t := v.VPS.Tried[u.Part]
		delete(v.VPS.Tried, u.Part)
		if err == nil {
			return
		}
		if !t.same(u) {
			t = tried{}
		}
		if v.VPS.Tried == nil {
			v.VPS.Tried = map[domain.VPSPart]tried{}
		}
		v.VPS.Tried[u.Part] = tried{VPSUpdate: u, At: s.d.Now().UTC(), Times: t.Times + 1, Never: never}
	}), "Can't note what the VPS runs")
	what := map[string]any{"part": u.Part, "from": u.From, "to": u.To, "result": "updated"}
	log := logger.GetLogger().WithField("from", u.From).WithField("to", u.To)
	switch {
	case wentBack:
		what["result"] = "went_back"
		log.WithError(err).Warnf("[HomeVPN] The VPS went back to its old %s", u.Part)
	case err != nil:
		log.WithError(err).Warnf("[HomeVPN] The VPS didn't take a new %s", u.Part)
		return err
	default:
		log.Infof("[HomeVPN] The VPS has a new %s", u.Part)
	}
	s.audit(ctx, auditUpdate, what)
	return err
}

// giveXray gives the VPS an Xray somebody picked. given is false when it has
// that one or a newer one already.
func (s *Service) giveXray(ctx context.Context, version string) (given bool, err error) {
	end, err := s.claim(ctx, turn{long: true}, false)
	if err != nil {
		return false, err
	}
	defer end()
	sv := s.now().Server
	if sv == nil || !sv.installed() {
		return false, domain.ErrNotSetUp
	}
	list, err := s.p.VPS.NewerForVPS(ctx, sv.VPS.VPSInstalled, version)
	if err != nil {
		return false, err
	}
	for _, u := range list {
		if u.Part == domain.PartXray {
			return true, s.sendToVPS(ctx, *sv, u)
		}
	}
	return false, nil
}

var errNotNewer = errors.New("the VPS in Iran runs this Xray already, or a newer one")

// UpdateXrayVersion gives the VPS the new Xray before this router gets it. The
// usual way would send the VPS to GitHub.
func (k kept) UpdateXrayVersion(ctx context.Context, id uint, version string) error {
	onVPS, router := k.ours(id)
	if !onVPS && !router {
		return k.NodeUsecase.UpdateXrayVersion(ctx, id, version)
	}
	if router {
		nodeUC.ReportXrayUpdate(ctx, "preparing", "The VPS in Iran goes first.")
	}
	given, err := k.s.giveXray(ctx, version)
	switch {
	case onVPS && err == nil && !given:
		return errNotNewer
	case errors.Is(err, domain.ErrWentBack): // with this router ahead it would be no better
		return domain.ErrWentBack
	case onVPS:
		return err
	}
	warn(err, "The VPS keeps its Xray for now")
	return k.NodeUsecase.UpdateXrayVersion(ctx, id, version)
}

func (k kept) BulkUpdateXrayVersion(ctx context.Context, ids []uint, version string) map[uint]*nodeUC.NodeBulkActionResult {
	var vps, router, others []uint
	for _, id := range ids {
		switch onVPS, here := k.ours(id); {
		case onVPS:
			vps = with(vps, id)
		case here:
			router = with(router, id)
		default:
			others = append(others, id)
		}
	}
	out := k.NodeUsecase.BulkUpdateXrayVersion(ctx, others, version)
	var err error
	// This router gives the VPS the same build first, and then nothing newer is left for it.
	for _, id := range append(vps, router...) {
		if !errors.Is(err, domain.ErrWentBack) { // once is enough to cut people off
			err = k.UpdateXrayVersion(ctx, id, version)
		}
		out[id] = &nodeUC.NodeBulkActionResult{Success: err == nil}
		if err != nil {
			out[id].Error = err.Error()
		}
	}
	return out
}

// ours is whether a node is the VPS, or this router while it has one.
func (k kept) ours(id uint) (onVPS, router bool) {
	onVPS = k.s.has(func(v server) bool { return v.installed() && v.NodeID == id })
	return onVPS, id == k.s.d.Nodes.LocalNodeID() && k.s.has(server.installed)
}
