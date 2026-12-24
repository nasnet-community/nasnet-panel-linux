// SPDX-License-Identifier: AGPL-3.0-or-later

package sitefinder

import (
	"context"
	"errors"
	"net"
	"slices"
	"sync"
	"time"

	pb "github.com/nasnet-community/nasnet-panel-linux/pkg/agent/pb"
)

// MaxHandshake is what REALITY reads of the site's side of the handshake. The
// agent only warns about a longer one, but it breaks a link that reconnects.
const MaxHandshake = 8192

// ProbeLimit is how long one site may take to answer.
const ProbeLimit = 6 * time.Second

// Server looks from where REALITY will run. *agent.Client is one.
type Server interface {
	ScanRealityTargets(context.Context, *pb.RealityScanRequest) (*pb.RealityScanResponse, error)
	ProbeRealityDest(context.Context, *pb.RealityDestProbeRequest) (*pb.RealityDestProbeResponse, error)
}

var (
	// ErrCantScan is what a Server says when it can only probe.
	ErrCantScan = errors.New("this server can't scan a range")
	// ErrNoAnswer is a check that came back empty.
	ErrNoAnswer = errors.New("the check came back without an answer")
)

// Works is whether REALITY can use the site at all.
func Works(c *pb.RealityDestCheck) bool {
	return c.GetOk() && c.GetFlightBytes() <= MaxHandshake
}

// Fits is whether a search takes the site: REALITY's guide asks for h2, and a
// stranger who calls the server is shown the site's certificate.
func Fits(c *pb.RealityDestCheck) bool {
	return Works(c) && c.GetAlpn() == "h2" && c.GetCertError() == ""
}

// Check has the server shake hands with dest, with name in the hello.
func Check(ctx context.Context, s Server, dest, name string) (*pb.RealityDestCheck, error) {
	checks, err := probe(ctx, s, dest, []string{name})
	if err != nil {
		return nil, err
	}
	return checks[0], nil
}

// CheckAll checks each site under its own name, a few at a time. With an error,
// the ones that weren't done are nil.
func CheckAll(ctx context.Context, s Server, dests []string) ([]*pb.RealityDestCheck, error) {
	checks := make([]*pb.RealityDestCheck, len(dests))
	errs := make([]error, len(dests))
	slots := make(chan struct{}, 4) // the agent does the same with the names of one call
	var wg sync.WaitGroup
	for i, dest := range dests {
		wg.Add(1)
		go func() {
			defer wg.Done()
			select {
			case slots <- struct{}{}:
				defer func() { <-slots }()
			case <-ctx.Done():
				errs[i] = ctx.Err()
				return
			}
			checks[i], errs[i] = Check(ctx, s, dest, helloName(dest))
		}()
	}
	wg.Wait()
	for _, err := range errs {
		if err != nil {
			return checks, err
		}
	}
	return checks, nil
}

// Answers is whether the site at dest also takes a hello with these names. The
// certificate won't be theirs, but a phone with an old code never sees it.
func Answers(ctx context.Context, s Server, dest, own string, names []string) (bool, error) {
	var others []string
	for _, n := range names {
		if n != own && !slices.Contains(others, n) {
			others = append(others, n)
		}
	}
	if len(others) == 0 {
		return true, nil
	}
	checks, err := probe(ctx, s, dest, others)
	if errors.Is(err, ErrNoAnswer) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	for _, c := range checks {
		if !Works(c) {
			return false, nil
		}
	}
	return true, nil
}

func probe(ctx context.Context, s Server, dest string, names []string) ([]*pb.RealityDestCheck, error) {
	ctx, cancel := context.WithTimeout(ctx, ProbeLimit+6*time.Second)
	defer cancel()
	resp, err := s.ProbeRealityDest(ctx, &pb.RealityDestProbeRequest{
		Dest: dest, ServerNames: names, TimeoutMs: int32(ProbeLimit / time.Millisecond),
	})
	if err != nil {
		return nil, err
	}
	if len(resp.GetChecks()) != len(names) {
		return nil, ErrNoAnswer
	}
	return resp.GetChecks(), nil
}

// helloName is the host of dest. An address can't be a name in the hello.
func helloName(dest string) string {
	host, _, err := net.SplitHostPort(dest)
	if err != nil || net.ParseIP(host) != nil {
		return ""
	}
	return host
}
