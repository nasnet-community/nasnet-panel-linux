package server

import (
	"context"
	"testing"

	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"

	pb "github.com/nasnet-community/nasnet-panel-linux/pkg/agent/pb"
)

// The panel sends its config again as soon as it sees Xray stop. During a
// removal that would leave a folder behind.
func TestNothingBringsXrayBackDuringARemoval(t *testing.T) {
	s := &Server{}
	s.nukeInFlight.Store(true)
	for name, call := range map[string]func(context.Context) (*pb.CommandResponse, error){
		"push": func(ctx context.Context) (*pb.CommandResponse, error) {
			return s.PushConfig(ctx, &pb.ConfigPayload{JsonContent: "{}"})
		},
		"start": func(ctx context.Context) (*pb.CommandResponse, error) { return s.StartXray(ctx, &pb.Empty{}) },
		"restart": func(ctx context.Context) (*pb.CommandResponse, error) {
			return s.RestartXray(ctx, &pb.RestartRequest{})
		},
	} {
		if _, err := call(t.Context()); status.Code(err) != codes.FailedPrecondition {
			t.Errorf("%s: %v", name, err)
		}
	}
}
