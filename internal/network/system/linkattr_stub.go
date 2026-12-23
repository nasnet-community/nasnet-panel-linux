//go:build !linux

package system

import "context"

type stubTuner struct{}

func NewLinkTuner() LinkTuner { return stubTuner{} }

func (stubTuner) LinkAttrs(context.Context) (map[string]LinkAttr, error) { return nil, nil }

func (stubTuner) SetLinkAttr(context.Context, string, LinkAttr) error { return nil }
