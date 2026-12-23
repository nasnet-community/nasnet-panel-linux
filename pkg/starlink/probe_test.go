package starlink

import (
	"context"
	"errors"
	"net"
	"testing"
	"time"

	pb "github.com/nasnet-community/nasnet-panel-linux/pkg/starlink/pb"
	"google.golang.org/grpc"
	"google.golang.org/grpc/test/bufconn"
)

type fakeDevice struct {
	pb.UnimplementedDeviceServer
	resp *pb.Response
}

func (f fakeDevice) Handle(context.Context, *pb.Request) (*pb.Response, error) { return f.resp, nil }

func serveDevice(t *testing.T, resp *pb.Response) *bufconn.Listener {
	t.Helper()
	lis := bufconn.Listen(1 << 16)
	srv := grpc.NewServer()
	pb.RegisterDeviceServer(srv, fakeDevice{resp: resp})
	go func() { _ = srv.Serve(lis) }()
	t.Cleanup(srv.Stop)
	return lis
}

func probe(t *testing.T, dial DialFunc) error {
	t.Helper()
	c, err := NewClient("", WithDialer(dial))
	if err != nil {
		t.Fatal(err)
	}
	defer c.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	return c.IsDish(ctx)
}

// Two lines, two dishes, one address: each client must use its own way out.
func TestWithDialer_ChoosesTheWay(t *testing.T) {
	lis := serveDevice(t, &pb.Response{Response: &pb.Response_DishGetStatus{DishGetStatus: &pb.DishGetStatusResponse{}}})
	var asked string
	err := probe(t, func(ctx context.Context, addr string) (net.Conn, error) {
		asked = addr
		return lis.DialContext(ctx)
	})
	if err != nil {
		t.Fatalf("a dish with no satellite in sight is still a dish: %v", err)
	}
	if asked != DefaultDishAddress {
		t.Errorf("dialled %q", asked)
	}
}

func TestIsDish_OtherDevicesDontCount(t *testing.T) {
	for name, resp := range map[string]*pb.Response{
		"another device": {Response: &pb.Response_GetDeviceInfo{GetDeviceInfo: &pb.GetDeviceInfoResponse{}}},
		"empty":          {},
	} {
		lis := serveDevice(t, resp)
		err := probe(t, func(ctx context.Context, _ string) (net.Conn, error) { return lis.DialContext(ctx) })
		if !errors.Is(err, ErrNotADish) {
			t.Errorf("%s: err = %v", name, err)
		}
	}
}

// A fibre box takes the connection and then has nothing to say.
func TestIsDish_ASilentBoxIsNotADish(t *testing.T) {
	c, err := NewClient("", WithDialer(func(context.Context, string) (net.Conn, error) {
		near, far := net.Pipe()
		go func() {
			b := make([]byte, 512)
			for {
				if _, err := far.Read(b); err != nil {
					return
				}
			}
		}()
		return near, nil
	}))
	if err != nil {
		t.Fatal(err)
	}
	defer c.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 200*time.Millisecond)
	defer cancel()
	if err := c.IsDish(ctx); err == nil {
		t.Error("a silent box passed for a dish")
	}
}
