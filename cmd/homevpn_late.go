package cmd

import (
	"context"
	"sync"

	homevpn "github.com/nasnet-community/nasnet-panel-linux/internal/homevpn/domain"
	networkDomain "github.com/nasnet-community/nasnet-panel-linux/internal/network/domain"
)

// homeVPNJob is the VPN server as the router's setup sees it.
type homeVPNJob interface {
	networkDomain.HomeVPNHook
	networkDomain.HomeVPNState
}

// lateHomeVPN is the VPN server for a router that starts before it exists. The
// router asks again until it began, so a setup kept early isn't lost.
type lateHomeVPN struct {
	mu      sync.Mutex
	job     homeVPNJob
	dropped string // told before anybody listened
}

func (l *lateHomeVPN) now() homeVPNJob {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.job
}

// Use hands the router over to the real one.
func (l *lateHomeVPN) Use(job homeVPNJob) {
	l.mu.Lock()
	l.job = job
	dropped := l.dropped
	l.mu.Unlock()
	if dropped != "" {
		job.Drop(dropped)
	}
}

func (l *lateHomeVPN) Hold(ctx context.Context, runID string, req *networkDomain.VPNServerRequest) error {
	if job := l.now(); job != nil {
		return job.Hold(ctx, runID, req)
	}
	return homevpn.ErrNotReady
}

func (l *lateHomeVPN) Begin(ctx context.Context, runID string) error {
	if job := l.now(); job != nil {
		return job.Begin(ctx, runID)
	}
	return homevpn.ErrNotReady
}

func (l *lateHomeVPN) Drop(runID string) {
	l.mu.Lock()
	job := l.job
	if job == nil {
		l.dropped = runID
	}
	l.mu.Unlock()
	if job != nil {
		job.Drop(runID)
	}
}

func (l *lateHomeVPN) Answers(ctx context.Context) (*networkDomain.VPNServerRequest, error) {
	if job := l.now(); job != nil {
		return job.Answers(ctx)
	}
	return nil, nil
}

func (l *lateHomeVPN) NeedsLogin(vps homevpn.VPSRequest) bool {
	job := l.now()
	return job == nil || job.NeedsLogin(vps)
}

func (l *lateHomeVPN) Settled() bool {
	job := l.now()
	return job != nil && job.Settled()
}
