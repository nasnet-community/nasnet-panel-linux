package server

import (
	"context"
	"errors"
	"net"
	"slices"
	"sync"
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

func TestRealityChecksGoOutThroughTheGivenDialer(t *testing.T) {
	var mu sync.Mutex
	var dialed []string
	s := &Server{}
	s.SetRealityDialer(func(_ context.Context, _, address string) (net.Conn, error) {
		mu.Lock()
		defer mu.Unlock()
		dialed = append(dialed, address)
		return nil, errors.New("closed")
	})
	resp, err := s.ProbeRealityDest(context.Background(), &pb.RealityDestProbeRequest{Dest: "192.0.2.9:443", ServerNames: []string{"www.example.org"}})
	if err != nil || resp.GetOk() {
		t.Fatalf("a check nobody answers: %v, %v", resp, err)
	}
	if _, err := s.ScanRealityTargets(context.Background(), &pb.RealityScanRequest{Cidr: "192.0.2.0/31"}); err != nil {
		t.Fatal(err)
	}
	slices.Sort(dialed)
	if want := []string{"192.0.2.0:443", "192.0.2.1:443", "192.0.2.9:443"}; !slices.Equal(dialed, want) {
		t.Fatalf("dialed %v, want %v", dialed, want)
	}
}
