package server

import (
	"context"
	"testing"

	"github.com/nasnet-community/nasnet-panel-linux/pkg/agent/pb"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
)

func TestScanRealityTargetsRefusesWhatItWontRun(t *testing.T) {
	s := &Server{}
	for name, req := range map[string]*pb.RealityScanRequest{
		"no range":         {},
		"wider than a /24": {Cidr: "10.9.0.0/16"},
		"IPv6":             {Cidr: "2001:db8::/120"},
		"a bad skip":       {Cidr: "10.9.8.0/24", Skip: []string{"nope"}},
	} {
		if _, err := s.ScanRealityTargets(context.Background(), req); status.Code(err) != codes.InvalidArgument {
			t.Errorf("%s: %v", name, err)
		}
	}
}

func TestScanRealityTargetsRunsOneAtATime(t *testing.T) {
	s := &Server{}
	scanning.Store(true) // as while another scan runs
	defer scanning.Store(false)
	if _, err := s.ScanRealityTargets(context.Background(), &pb.RealityScanRequest{Cidr: "10.9.8.0/24"}); status.Code(err) != codes.ResourceExhausted {
		t.Fatalf("a second scan: %v", err)
	}
}

func TestScanRealityTargetsEndsWithItsCaller(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	_, err := (&Server{}).ScanRealityTargets(ctx, &pb.RealityScanRequest{Cidr: "192.0.2.0/30"})
	if status.Code(err) != codes.Canceled {
		t.Fatalf("a cancelled scan: %v", err)
	}
	if scanning.Load() {
		t.Fatal("a cancelled scan still holds the turn")
	}
}
