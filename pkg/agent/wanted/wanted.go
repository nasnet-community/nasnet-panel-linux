// Package wanted lets a hub take back an agent build it has sent. A call that
// broke off may still be carried out by a slow server, long after that.
package wanted

import (
	"context"
	"os"

	"google.golang.org/grpc/metadata"
)

// Suffix makes the name of the file, beside the program, that has to be there
// for as long as the hub wants the new build.
const Suffix = ".wanted"

const header = "nasnet-only-while-wanted"

// Only marks a call: the build may only go in while the file is there.
func Only(ctx context.Context) context.Context {
	return metadata.AppendToOutgoingContext(ctx, header, "1")
}

// Gone is whether the hub that made this call has taken the build for bin back.
func Gone(ctx context.Context, bin string) bool {
	if len(metadata.ValueFromIncomingContext(ctx, header)) == 0 {
		return false
	}
	_, err := os.Lstat(bin + Suffix)
	return err != nil
}
