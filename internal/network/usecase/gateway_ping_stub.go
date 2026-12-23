//go:build !linux

package usecase

import (
	"context"
	"errors"
	"time"
)

func pingGateway(context.Context, string, string) (time.Duration, error) {
	return 0, errors.New("router mode requires Linux")
}
