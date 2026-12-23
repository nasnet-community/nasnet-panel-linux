package starlink

import (
	"context"
	"errors"

	pb "github.com/nasnet-community/nasnet-panel-linux/pkg/starlink/pb"
)

// ErrNotADish means something answered, but not a Starlink dish.
var ErrNotADish = errors.New("the answer is not from a Starlink dish")

// IsDish asks for one status. Fibre boxes and cable modems sit on the same
// address, so only a dish status counts. A dish that sees no satellite still
// sends one.
func (c *Client) IsDish(ctx context.Context) error {
	resp, err := c.handle(ctx, &pb.Request{Request: &pb.Request_GetStatus{GetStatus: &pb.GetStatusRequest{}}})
	if err != nil {
		return err
	}
	if resp.GetDishGetStatus() == nil {
		return ErrNotADish
	}
	return nil
}
