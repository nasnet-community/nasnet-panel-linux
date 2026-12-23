package usecase

import (
	"context"
	"time"

	"github.com/nasnet-community/nasnet-panel-linux/internal/audit/domain"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/logger"
)

const bufferSize = 1000

type auditUsecase struct {
	repo    domain.AuditLogRepository
	logChan chan *domain.AuditLog
	done    chan struct{}
}

func NewAuditUsecase(repo domain.AuditLogRepository) domain.AuditLogUsecase {
	u := &auditUsecase{
		repo:    repo,
		logChan: make(chan *domain.AuditLog, bufferSize),
		done:    make(chan struct{}),
	}
	go u.writer()
	return u
}

// oncePerDay is what a page does each time it opens; one entry says as much.
var oncePerDay = map[string]bool{string(domain.AuditNetworkViewWifiPassword): true}

// Log enqueues an audit entry without blocking the caller. One without a name
// gets that of whoever asked on ctx; without anyone, the panel did it itself.
func (u *auditUsecase) Log(ctx context.Context, entry *domain.AuditLog) {
	if a := domain.ActorFrom(ctx); a != (domain.Actor{}) && entry.ActorID == 0 && entry.ActorName == "" {
		entry.ActorID, entry.ActorName, entry.IPAddress, entry.RequestID = a.ID, a.Name, a.IP, a.RequestID
	}
	select {
	case u.logChan <- entry:
	default:
		logger.GetLogger().Warn("Audit log buffer full, dropping entry")
	}
}

// List returns audit logs matching the given filters
func (u *auditUsecase) List(ctx context.Context, filters domain.AuditListFilters) ([]*domain.AuditLog, int64, error) {
	return u.repo.List(ctx, filters)
}

// Cleanup removes audit logs older than the specified number of days
func (u *auditUsecase) Cleanup(ctx context.Context, days int) (int64, error) {
	return u.repo.CleanupOlderThan(ctx, days)
}

// Stop closes the log channel and waits for the writer to drain
func (u *auditUsecase) Stop() {
	close(u.logChan)
	<-u.done
}

// loggedToday is only for the writer: it alone knows what is saved already.
func (u *auditUsecase) loggedToday(e *domain.AuditLog) bool {
	y, m, d := time.Now().Date()
	from := time.Date(y, m, d, 0, 0, 0, 0, time.Local)
	to := from.AddDate(0, 0, 1)
	_, n, err := u.repo.List(context.Background(), domain.AuditListFilters{
		Action: e.Action, ActorID: e.ActorID, ActorName: e.ActorName, DateFrom: &from, DateTo: &to, Limit: 1,
	})
	return err == nil && n > 0
}

// writer is a background goroutine that persists audit entries
func (u *auditUsecase) writer() {
	defer close(u.done)
	log := logger.GetLogger()
	for entry := range u.logChan {
		if oncePerDay[entry.Action] && u.loggedToday(entry) {
			continue
		}
		if err := u.repo.Create(context.Background(), entry); err != nil {
			log.WithError(err).WithField("action", entry.Action).Error("Failed to persist audit log")
		}
	}
}
