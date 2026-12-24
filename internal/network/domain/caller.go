package domain

import (
	"context"
	"errors"
)

// ErrKeepFromHome: the panel opens only from home after this change, so a yes from
// anywhere else says nothing.
var ErrKeepFromHome = errors.New("open the panel from the home network to keep this change")

type callerKey struct{}

// WithCaller says which browser asks, where a call has no other place for it.
func WithCaller(ctx context.Context, c Caller) context.Context {
	return context.WithValue(ctx, callerKey{}, c)
}

func CallerFrom(ctx context.Context) (Caller, bool) {
	c, ok := ctx.Value(callerKey{}).(Caller)
	return c, ok
}
