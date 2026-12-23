//go:build linux

package usecase

import (
	"context"
	"os"
	"testing"
	"time"
)

func TestPingGateway_Loopback(t *testing.T) {
	if os.Geteuid() != 0 {
		t.Skip("raw sockets need root")
	}
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	took, err := pingGateway(ctx, "lo", "127.0.0.1")
	if err != nil {
		t.Fatal(err)
	}
	if took <= 0 || took > time.Second {
		t.Errorf("took %v", took)
	}
}

func TestICMPEcho_ChecksumAddsUp(t *testing.T) {
	b := icmpEcho(0xabcd, 1)
	var sum uint32
	for i := 0; i < len(b); i += 2 {
		sum += uint32(b[i])<<8 | uint32(b[i+1])
	}
	if sum = sum>>16 + sum&0xffff; sum != 0xffff {
		t.Errorf("sum = %#x", sum)
	}
	reply := append([]byte{0}, b[1:]...)
	if !isEchoReply(reply, 0xabcd, 1) || isEchoReply(b, 0xabcd, 1) || isEchoReply(reply, 1, 1) {
		t.Error("mistook a packet for the reply")
	}
}
