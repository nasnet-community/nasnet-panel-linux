package usecase

import (
	"context"
	"os"
	"regexp"
	"strconv"
	"strings"
	"time"

	auditDomain "github.com/nasnet-community/nasnet-panel-linux/internal/audit/domain"
	nodeDomain "github.com/nasnet-community/nasnet-panel-linux/internal/node/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/serveroverview/repository"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/feed"
)

var backupName = regexp.MustCompile(`^backup_\d{8}_\d{6}(_\d{4})?\.sql$`)

// EventsFeed puts together what the audit log, the people, the servers' outages
// and the backup folder already know.
func (u *overviewUsecase) EventsFeed(ctx context.Context, limit int) ([]feed.Event, error) {
	servers, err := u.serverEvents(ctx)
	if err != nil {
		return nil, err
	}
	panel, err := u.PanelEvents(ctx, limit)
	if err != nil {
		return nil, err
	}
	return feed.Latest(limit, servers, panel), nil
}

func (u *overviewUsecase) PanelEvents(ctx context.Context, limit int) ([]feed.Event, error) {
	all, err := u.feed.get(u.Now(), freshNow, func() ([]feed.Event, error) {
		audited, err := u.auditEvents(ctx)
		if err != nil {
			return nil, err
		}
		people, err := u.peopleEvents(ctx)
		if err != nil {
			return nil, err
		}
		updates, err := u.updates(ctx)
		if err != nil {
			return nil, err
		}
		return feed.Latest(feed.MaxLimit, people, audited, updates, u.backups()), nil
	})
	return all[:min(len(all), limit)], err
}

func (u *overviewUsecase) auditEvents(ctx context.Context) ([]feed.Event, error) {
	rows, err := u.Repo.Audited(ctx, []string{
		string(auditDomain.AuditAdminLogin), string(auditDomain.AuditSubExtend), string(auditDomain.AuditSubAddData),
	}, feed.MaxLimit)
	if err != nil {
		return nil, err
	}
	var ids []uint
	for _, r := range rows {
		if strings.HasPrefix(r.Action, "subscription.") {
			ids = append(ids, r.EntityID)
		}
	}
	people, err := u.Repo.ByID(ctx, ids)
	if err != nil {
		return nil, err
	}
	names := map[uint]string{}
	for _, p := range people {
		names[p.ID] = nameOf(p)
	}
	var out []feed.Event
	for _, r := range rows {
		if e, ok := auditEvent(r, names); ok {
			out = append(out, e)
		}
	}
	return out, nil
}

// peopleEvents are read from the people themselves: neither is in the audit log.
func (u *overviewUsecase) peopleEvents(ctx context.Context) ([]feed.Event, error) {
	added, err := u.Repo.Newest(ctx, feed.MaxLimit)
	if err != nil {
		return nil, err
	}
	over, err := u.Repo.RanOut(ctx, u.Now(), feed.MaxLimit)
	if err != nil {
		return nil, err
	}
	var out []feed.Event
	tell := func(p repository.PersonAt, kind string) {
		out = append(out, feed.New(time.Unix(p.AtUnix, 0), kind, map[string]any{"name": nameOf(p.Person), "subscription_id": p.ID}))
	}
	for _, p := range over {
		if p.Status == "expired" {
			tell(p, "person_ended")
		} else {
			tell(p, "person_used_up")
		}
	}
	for _, p := range added {
		tell(p, "person_added")
	}
	return out, nil
}

func auditEvent(r repository.AuditRow, names map[uint]string) (feed.Event, bool) {
	if r.Action == string(auditDomain.AuditAdminLogin) {
		return feed.New(r.CreatedAt, "signed_in", map[string]any{"by": r.ActorName}), true
	}
	name, ok := names[r.EntityID]
	if !ok {
		return feed.Event{}, false
	}
	p := map[string]any{"by": r.ActorName, "subscription_id": r.EntityID, "name": name}
	// Kept as "30 days" and "+5 GB".
	amount, _, _ := strings.Cut(strings.TrimPrefix(r.NewValues, "+"), " ")
	n, err := strconv.ParseFloat(amount, 64)
	if err != nil {
		return feed.Event{}, false
	}
	if r.Action == string(auditDomain.AuditSubExtend) {
		p["days"] = int(n)
		return feed.New(r.CreatedAt, "renewed", p), true
	}
	p["bytes"] = int64(n * (1 << 30))
	return feed.New(r.CreatedAt, "data_added", p), true
}

func (u *overviewUsecase) updates(ctx context.Context) ([]feed.Event, error) {
	rows, err := u.Repo.Updates(ctx, feed.MaxLimit)
	var out []feed.Event
	for _, r := range rows {
		out = append(out, feed.New(r.FinishedAt, "panel_updated", map[string]any{"version": r.ToVersion}))
	}
	return out, err
}

// backups come from the folder: the audit log only has those saved by hand.
func (u *overviewUsecase) backups() []feed.Event {
	if u.BackupDir == "" {
		return nil
	}
	entries, err := os.ReadDir(u.BackupDir)
	if err != nil {
		return nil // no backup yet
	}
	var out []feed.Event
	for _, e := range entries {
		if e.IsDir() || !backupName.MatchString(e.Name()) {
			continue
		}
		if info, err := e.Info(); err == nil {
			out = append(out, feed.New(info.ModTime(), "backup_saved", map[string]any{"bytes": info.Size()}))
		}
	}
	return out
}

func (u *overviewUsecase) serverEvents(ctx context.Context) ([]feed.Event, error) {
	rows, err := u.Repo.ServerEvents(ctx, 2*feed.MaxLimit)
	if err != nil {
		return nil, err
	}
	var out []feed.Event
	down := map[uint]time.Time{}
	for i := len(rows) - 1; i >= 0; i-- {
		r := rows[i]
		if r.Status == "offline" {
			delete(down, r.NodeID)
			switch r.Reason {
			case nodeDomain.NodeOfflineReasonAdminDisabled, nodeDomain.NodeOfflineReasonMaintenance,
				nodeDomain.NodeOfflineReasonHubShutdown, nodeDomain.NodeOfflineReasonPanelDown:
				continue // on purpose, or it was the panel that stopped
			}
			down[r.NodeID] = r.Timestamp
			out = append(out, feed.New(r.Timestamp, "server_stopped", map[string]any{"server": r.Name}))
			continue
		}
		since, ok := down[r.NodeID]
		if !ok {
			continue // back from maintenance, or its first time
		}
		delete(down, r.NodeID)
		out = append(out, feed.New(r.Timestamp, "server_back",
			map[string]any{"server": r.Name, "seconds": int64(r.Timestamp.Sub(since).Seconds())}))
	}
	return out, nil
}
