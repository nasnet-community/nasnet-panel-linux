package system

import (
	"context"
	"fmt"
	"strings"
	"sync"
)

// LinkAttr is what a .network file changes on a card but never changes back:
// taking the line out of the file leaves the last value in place.
type LinkAttr struct {
	MTU int    `json:"mtu"`
	MAC string `json:"mac"`
}

// LinkTuner reads and sets a card's packet size and hardware address.
type LinkTuner interface {
	// LinkAttrs lists the wired cards; bridges, tunnels and radios stay out.
	LinkAttrs(ctx context.Context) (map[string]LinkAttr, error)
	// SetLinkAttr leaves a zero field as it is.
	SetLinkAttr(ctx context.Context, ifName string, want LinkAttr) error
}

// missing is the part of want the card doesn't have yet.
func (a LinkAttr) missing(want LinkAttr) (LinkAttr, bool) {
	var d LinkAttr
	if want.MTU != 0 && want.MTU != a.MTU {
		d.MTU = want.MTU
	}
	if want.MAC != "" && !strings.EqualFold(want.MAC, a.MAC) {
		d.MAC = want.MAC
	}
	return d, d != LinkAttr{}
}

// ConvergeLinkAttrs sets only what differs, so a settled box isn't touched.
func ConvergeLinkAttrs(ctx context.Context, t LinkTuner, want map[string]LinkAttr) error {
	if t == nil || len(want) == 0 {
		return nil
	}
	have, err := t.LinkAttrs(ctx)
	if err != nil {
		return fmt.Errorf("read the cards: %w", err)
	}
	var errs []string
	for name, w := range want {
		cur, ok := have[name]
		if !ok {
			continue
		}
		if d, need := cur.missing(w); need {
			if err := t.SetLinkAttr(ctx, name, d); err != nil {
				errs = append(errs, err.Error())
			}
		}
	}
	if len(errs) > 0 {
		return fmt.Errorf("%s", strings.Join(errs, "; "))
	}
	return nil
}

// FakeLinkTuner is the in-memory LinkTuner for tests.
type FakeLinkTuner struct {
	mu    sync.Mutex
	Links map[string]LinkAttr
	Sets  int
	Err   error
}

func (f *FakeLinkTuner) LinkAttrs(context.Context) (map[string]LinkAttr, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	out := make(map[string]LinkAttr, len(f.Links))
	for k, v := range f.Links {
		out[k] = v
	}
	return out, f.Err
}

func (f *FakeLinkTuner) SetLinkAttr(_ context.Context, ifName string, want LinkAttr) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.Err != nil {
		return f.Err
	}
	cur, ok := f.Links[ifName]
	if !ok {
		return fmt.Errorf("no such card %s", ifName)
	}
	if want.MTU != 0 {
		cur.MTU = want.MTU
	}
	if want.MAC != "" {
		cur.MAC = want.MAC
	}
	f.Links[ifName] = cur
	f.Sets++
	return nil
}
