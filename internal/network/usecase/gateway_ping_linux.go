//go:build linux

package usecase

import (
	"context"
	"encoding/binary"
	"math/rand"
	"net"
	"time"
)

// pingGateway sends one echo out of the line and times the reply.
func pingGateway(ctx context.Context, ifName, gateway string) (time.Duration, error) {
	d := &net.Dialer{Control: probeControl(ifName, 0)}
	conn, err := d.DialContext(ctx, "ip4:icmp", gateway)
	if err != nil {
		return 0, err
	}
	defer conn.Close()
	if at, ok := ctx.Deadline(); ok {
		_ = conn.SetDeadline(at)
	}
	id, seq := uint16(rand.Intn(1<<16)), uint16(1)
	start := time.Now()
	if _, err := conn.Write(icmpEcho(id, seq)); err != nil {
		return 0, err
	}
	buf := make([]byte, 256)
	for {
		n, _, err := conn.(*net.IPConn).ReadFrom(buf)
		if err != nil {
			return 0, err
		}
		if isEchoReply(buf[:n], id, seq) {
			return time.Since(start), nil
		}
	}
}

func icmpEcho(id, seq uint16) []byte {
	b := []byte{8, 0, 0, 0, 0, 0, 0, 0}
	binary.BigEndian.PutUint16(b[4:], id)
	binary.BigEndian.PutUint16(b[6:], seq)
	var sum uint32
	for i := 0; i < len(b); i += 2 {
		sum += uint32(binary.BigEndian.Uint16(b[i:]))
	}
	sum = sum>>16 + sum&0xffff
	sum += sum >> 16
	binary.BigEndian.PutUint16(b[2:], ^uint16(sum))
	return b
}

func isEchoReply(b []byte, id, seq uint16) bool {
	return len(b) >= 8 && b[0] == 0 &&
		binary.BigEndian.Uint16(b[4:]) == id && binary.BigEndian.Uint16(b[6:]) == seq
}
