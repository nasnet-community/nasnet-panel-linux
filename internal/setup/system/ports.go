package system

import (
	"bufio"
	"context"
	"crypto/tls"
	"errors"
	"fmt"
	"net"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"time"
)

// Ports looks at which programs hold which ports.
type Ports struct {
	Proc string // "/proc"
}

func NewPorts() *Ports { return &Ports{Proc: "/proc"} }

// Holder says whether something holds p, and its name when we may see it.
func (s *Ports) Holder(p Port) (name string, held bool) {
	inodes := map[string]bool{}
	for _, suffix := range []string{"", "6"} {
		for _, inode := range s.sockets(p, suffix) {
			inodes[inode] = true
		}
	}
	if len(inodes) > 0 {
		return s.owner(inodes), true
	}
	return "", p.Last == 0 && taken(p)
}

// sockets returns the inodes bound to p in one /proc/net table.
func (s *Ports) sockets(p Port, suffix string) []string {
	f, err := os.Open(filepath.Join(s.Proc, "net", p.Proto+suffix))
	if err != nil {
		return nil
	}
	defer f.Close()
	var out []string
	sc := bufio.NewScanner(f)
	for sc.Scan() {
		fields := strings.Fields(sc.Text())
		if len(fields) < 10 {
			continue
		}
		_, hexPort, ok := strings.Cut(fields[1], ":")
		if !ok {
			continue
		}
		n, err := strconv.ParseUint(hexPort, 16, 16)
		if err != nil || int(n) < p.Number || int(n) > p.end() {
			continue
		}
		// 0A is a listening TCP socket; the others are only talking.
		if p.Proto == "tcp" && fields[3] != "0A" {
			continue
		}
		out = append(out, fields[9])
	}
	return out
}

func (s *Ports) owner(inodes map[string]bool) string {
	fds, _ := filepath.Glob(filepath.Join(s.Proc, "[0-9]*", "fd", "*"))
	for _, fd := range fds {
		link, err := os.Readlink(fd)
		if err != nil {
			continue
		}
		inode, ok := strings.CutPrefix(link, "socket:[")
		if !ok || !inodes[strings.TrimSuffix(inode, "]")] {
			continue
		}
		comm, err := os.ReadFile(filepath.Join(filepath.Dir(filepath.Dir(fd)), "comm"))
		if err == nil {
			return strings.TrimSpace(string(comm))
		}
	}
	return ""
}

// taken tries the port for real, for where /proc says nothing.
func taken(p Port) bool {
	addr := fmt.Sprintf(":%d", p.Number)
	if p.Proto == "udp" {
		c, err := net.ListenPacket("udp", addr)
		if err == nil {
			c.Close()
		}
		return errors.Is(err, syscall.EADDRINUSE)
	}
	l, err := net.Listen("tcp", addr)
	if err == nil {
		l.Close()
	}
	return errors.Is(err, syscall.EADDRINUSE)
}

const answerEvery = 500 * time.Millisecond

// Answers waits for the connection on p to answer from this server. sni set
// means a TLS handshake for that name has to finish too.
func (s *Ports) Answers(ctx context.Context, p Port, sni string) error {
	var last error
	for {
		if last = s.answer(ctx, p, sni); last == nil {
			return nil
		}
		select {
		case <-ctx.Done():
			return last
		case <-time.After(answerEvery):
		}
	}
}

func (s *Ports) answer(ctx context.Context, p Port, sni string) error {
	if p.Proto == "udp" {
		// UDP says nothing back to a stranger; holding the port is all to see.
		if _, held := s.Holder(p); !held {
			return fmt.Errorf("nothing listens on %s yet", p)
		}
		return nil
	}
	dctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	c, err := (&net.Dialer{}).DialContext(dctx, "tcp", fmt.Sprintf("127.0.0.1:%d", p.Number))
	if err != nil {
		return err
	}
	defer c.Close()
	if sni == "" {
		return nil
	}
	// The cover site's own certificate comes back through Xray, which proves
	// both ends; whether it is trusted here doesn't matter.
	return tls.Client(c, &tls.Config{ServerName: sni, InsecureSkipVerify: true, MinVersion: tls.VersionTLS12}).HandshakeContext(dctx)
}
