package system

import (
	"context"
	"fmt"
	"net"
	"os"
	"strconv"
	"strings"
)

// CTFlow is one conntrack entry, already reduced to what the flow page shows.
type CTFlow struct {
	Proto                     string
	SrcIP, DstIP              string
	SrcPort, DstPort          uint16
	Mark                      uint32
	OrigBytes, ReplyBytes     uint64
	OrigPackets, ReplyPackets uint64
	// ReplySrcIP is who answers. Behind a port forward that is the home device,
	// which DstIP doesn't name.
	ReplySrcIP string
}

// LinkStat is one interface's cumulative counters. Index tells a new interface
// under an old name apart, 0 when it isn't known.
type LinkStat struct {
	RxBytes, TxBytes, RxPackets, TxPackets uint64
	Index                                  int
}

// FlowSource reads live traffic accounting: what flowed, marked how.
type FlowSource interface {
	Conntrack(ctx context.Context) ([]CTFlow, error)
	LinkStats(ctx context.Context) (map[string]LinkStat, error)
}

type LiveFlowSource struct{ ProcNetDev string }

func NewFlowSource() *LiveFlowSource { return &LiveFlowSource{ProcNetDev: "/proc/net/dev"} }

func (s *LiveFlowSource) LinkStats(context.Context) (map[string]LinkStat, error) {
	b, err := os.ReadFile(s.ProcNetDev)
	if err != nil {
		return nil, fmt.Errorf("read %s: %w", s.ProcNetDev, err)
	}
	out := parseProcNetDev(string(b))
	links, _ := net.Interfaces() // without them only a rebuilt interface is missed
	for _, l := range links {
		if s, ok := out[l.Name]; ok {
			s.Index = l.Index
			out[l.Name] = s
		}
	}
	return out, nil
}

func parseProcNetDev(text string) map[string]LinkStat {
	out := map[string]LinkStat{}
	for _, line := range strings.Split(text, "\n") {
		name, rest, ok := strings.Cut(line, ":")
		if !ok {
			continue // the two header lines
		}
		f := strings.Fields(rest)
		if len(f) < 10 {
			continue
		}
		var n [4]uint64
		for i, col := range [4]int{0, 8, 1, 9} {
			n[i], _ = strconv.ParseUint(f[col], 10, 64)
		}
		out[strings.TrimSpace(name)] = LinkStat{RxBytes: n[0], TxBytes: n[1], RxPackets: n[2], TxPackets: n[3]}
	}
	return out
}

var ctProtoNames = map[uint8]string{1: "icmp", 6: "tcp", 17: "udp"}

func ctProto(p uint8) string {
	if n, ok := ctProtoNames[p]; ok {
		return n
	}
	return strconv.Itoa(int(p))
}
