//go:build !linux

package system

import (
	"context"
	"errors"
	"net"
)

var errLinesLinuxOnly = errors.New("finding lines needs Linux")

type stubLines struct{}

func NewLineKernel() LineKernel { return stubLines{} }

func (stubLines) Link(context.Context, string) (LinkState, error) {
	return LinkState{}, errLinesLinuxOnly
}
func (stubLines) SetUp(context.Context, string, bool) error { return errLinesLinuxOnly }
func (stubLines) Lease(context.Context, string) (*DHCPLease, error) {
	return nil, errLinesLinuxOnly
}
func (stubLines) Release(context.Context, string, uint32, *DHCPLease) error { return nil }
func (stubLines) OpenLine(context.Context, LinePath) error                  { return errLinesLinuxOnly }
func (stubLines) CloseLine(context.Context, LinePath) error                 { return nil }
func (stubLines) SweepLines(context.Context) error                          { return nil }
func (stubLines) Dial(context.Context, string, uint32, string, string) (net.Conn, error) {
	return nil, errLinesLinuxOnly
}
