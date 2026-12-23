package usecase

import (
	"context"
	"sync"
	"time"

	"github.com/sirupsen/logrus"

	"github.com/nasnet-community/nasnet-panel-linux/internal/serveroverview/repository"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/cache"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/feed"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/logger"
)

// How long an answer is shared. The dashboard asks every few seconds, from every
// open tab; peak hours read a week of rows and hardly move.
const (
	freshNow   = 3 * time.Second
	freshMonth = time.Minute
	freshPeak  = 10 * time.Minute
)

type Usecase interface {
	Overview(ctx context.Context) (*Overview, error)
	EventsFeed(ctx context.Context, limit int) ([]feed.Event, error)
	// PanelEvents is EventsFeed for the router's dashboard, which has its own list.
	PanelEvents(ctx context.Context, limit int) ([]feed.Event, error)
	StartDayMarks(ctx context.Context)
	// Changed makes the next answer a new one, for whoever just changed something.
	Changed()
}

type Deps struct {
	Repo *repository.Repository
	// Booted is when this machine started.
	Booted func() time.Time
	// Machine measures it in percent, for a panel with no server of its own.
	Machine func(ctx context.Context) (cpu, memory, disk float64)
	// Address is where people reach a server. The built-in one only knows 127.0.0.1.
	Address   func(ctx context.Context, nodeID uint) string
	BackupDir string
	Now       func() time.Time
	// Online is who is connected and from which addresses.
	Online func() map[string]map[string]int64
	// OnServer says whether someone is connected through this server.
	OnServer func(email string, nodeID uint) bool
}

type overviewUsecase struct {
	Deps
	log *logrus.Entry

	now   held[*Overview]
	month held[*monthNumbers]
	peak  held[Peak]
	today held[Bytes]
	feed  held[[]feed.Event]
}

func New(d Deps) Usecase { return newUsecase(d) }

func newUsecase(d Deps) *overviewUsecase {
	if d.Now == nil {
		d.Now = time.Now
	}
	if d.Online == nil {
		d.Online = cache.GetAllOnlineIPs
	}
	if d.OnServer == nil {
		d.OnServer = cache.IsOnlineOnNode
	}
	return &overviewUsecase{Deps: d, log: logger.GetLogger().WithField("component", "server_overview")}
}

// held is one answer and when it was made. Whoever asks while it's being made
// waits for it instead of making another.
type held[T any] struct {
	mu sync.Mutex
	at time.Time
	v  T
}

func (h *held[T]) forget() {
	h.mu.Lock()
	h.at = time.Time{}
	h.mu.Unlock()
}

func (h *held[T]) get(now time.Time, fresh time.Duration, load func() (T, error)) (T, error) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if age := now.Sub(h.at); !h.at.IsZero() && age >= 0 && age < fresh {
		return h.v, nil
	}
	v, err := load()
	if err != nil {
		return v, err
	}
	h.v, h.at = v, now
	return v, nil
}
