// SPDX-License-Identifier: AGPL-3.0-or-later

package main

import (
	"context"
	"runtime"
	"testing"
	"time"
)

func TestFreeMemoryCollectsUntilStopped(t *testing.T) {
	var before runtime.MemStats
	runtime.ReadMemStats(&before)
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() {
		freeMemory(ctx, 10*time.Millisecond)
		close(done)
	}()
	deadline := time.Now().Add(5 * time.Second)
	for {
		var now runtime.MemStats
		runtime.ReadMemStats(&now)
		if now.NumForcedGC >= before.NumForcedGC+2 {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("forced collections went from %d to %d", before.NumForcedGC, now.NumForcedGC)
		}
		time.Sleep(5 * time.Millisecond)
	}
	cancel()
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Fatal("freeMemory kept going after its context ended")
	}
}
