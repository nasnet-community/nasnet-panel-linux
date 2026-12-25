package main

import (
	"context"
	"testing"

	"nasnet-panel-linux-installer/internal/linux"
)

func TestOneRunAtATime(t *testing.T) {
	a := NewApp()
	a.ctx = context.Background()
	ctx, release, err := a.claim()
	if err != nil {
		t.Fatal(err)
	}
	if _, err := a.Check(linux.Options{}); err == nil {
		t.Error("a check ran beside a run")
	}
	if a.Start(linux.Options{}, linux.ActionInstall, "", false) == nil {
		t.Error("a second run started")
	}
	a.dropCancel()
	a.CancelRun()
	if ctx.Err() != nil {
		t.Error("cancelled past the point of no return")
	}
	release()

	ctx, release, err = a.claim()
	if err != nil {
		t.Fatal(err)
	}
	defer release()
	a.CancelRun()
	if ctx.Err() == nil {
		t.Error("cancel did nothing")
	}
}
