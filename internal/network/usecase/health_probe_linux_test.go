//go:build linux

package usecase

import (
	"context"
	"net"
	"testing"
	"time"
)

// A resolver that says nothing may not hold up whoever cancels the probe.
func TestKernelProbe_ADNSProbeStopsWhenAsked(t *testing.T) {
	silent, err := net.ListenPacket("udp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer silent.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 50*time.Millisecond)
	defer cancel()
	began := time.Now()
	r := kernelProbe{}.ProbeTarget(ctx, "lo", 0, ProbeTarget{Address: silent.LocalAddr().String(), Proto: "dns"})
	if took := time.Since(began); r.OK || took > time.Second {
		t.Errorf("ok %v after %s", r.OK, took)
	}
}
