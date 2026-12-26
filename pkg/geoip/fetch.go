package geoip

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/netip"
	"os"
	"path/filepath"
	"strings"
	"time"
)

// DefaultRangesURL is the prefix-fetcher release asset, for when the NasNet API
// can't be used. /latest/download redirects to the newest release, so there is
// no tag to keep bumping.
const DefaultRangesURL = "https://github.com/nasnet-community/prefix-fetcher/" +
	"releases/latest/download/ir_prefixes_v4_collapsed.txt"

// maxRangesBytes caps the body. The collapsed list is ~35 KB, so anything near
// this is a wrong URL rather than a bigger country.
const maxRangesBytes = 8 << 20

// Everything on the list leaves without the VPN, so a list that covers far more
// than the country's 11 million addresses is a wrong one.
const (
	minRangeBits   = 8
	maxRangesAddrs = 1 << 24
)

// Thresholds guarding a refresh. A truncated or censored response must leave the
// working list alone rather than replace it.
const (
	// MinSafeCount is the floor no accepted list may fall under.
	MinSafeCount = 100
	// MinBootstrapCount applies with nothing to compare against.
	MinBootstrapCount = 1000
	// MinRetentionPercent is how much of the previous list must survive.
	MinRetentionPercent = 70
)

// FetchCIDRs downloads the prefix list, keeping only lines that parse: one bad
// element aborts the whole nft transaction.
func FetchCIDRs(ctx context.Context, client *http.Client, rangesURL string) ([]string, error) {
	if rangesURL == "" {
		rangesURL = DefaultRangesURL
	}
	if client == nil {
		client = http.DefaultClient
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, rangesURL, nil)
	if err != nil {
		return nil, err
	}
	resp, err := client.Do(req)
	if err != nil {
		return nil, fmt.Errorf("fetch domestic ranges: %w", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("domestic ranges: unexpected status %d", resp.StatusCode)
	}

	lines := make([]string, 0, 4096)
	sc := bufio.NewScanner(io.LimitReader(resp.Body, maxRangesBytes))
	sc.Buffer(make([]byte, 0, 64*1024), 1024*1024)
	for sc.Scan() {
		lines = append(lines, sc.Text())
	}
	if err := sc.Err(); err != nil {
		return nil, err
	}
	return CheckRanges(lines)
}

// CheckRanges keeps the lines that are public ranges, and refuses a list that
// would take far more than the country out of the VPN.
func CheckRanges(lines []string) ([]string, error) {
	out := make([]string, 0, len(lines))
	for _, l := range lines {
		out = appendPrefix(out, l)
	}
	if len(out) == 0 {
		return nil, fmt.Errorf("%w: no addresses at all", ErrBadList)
	}
	if err := notTooMuch(out); err != nil {
		return nil, err
	}
	return out, nil
}

func notTooMuch(cidrs []string) error {
	total := 0
	for _, c := range cidrs {
		p, err := netip.ParsePrefix(c)
		if err != nil {
			return err
		}
		if p.Bits() < minRangeBits {
			return fmt.Errorf("%w: %s is far too wide", ErrBadList, p)
		}
		total += 1 << (32 - p.Bits())
	}
	if total > maxRangesAddrs {
		return fmt.Errorf("%w: it covers %d addresses", ErrBadList, total)
	}
	return nil
}

// ErrBadList is a list that was downloaded and can't be right.
var ErrBadList = errors.New("refused the domestic list")

// The router sorts private ranges by a rule of its own.
func public(p netip.Prefix) bool {
	a := p.Addr()
	return a.IsGlobalUnicast() && !a.IsPrivate() || p.Bits() < minRangeBits
}

// A bare address is a legitimate single host and becomes a /32.
func appendPrefix(out []string, line string) []string {
	line = strings.TrimSpace(line)
	if line == "" || strings.HasPrefix(line, "#") {
		return out
	}
	if !strings.Contains(line, "/") {
		line += "/32"
	}
	if p, err := netip.ParsePrefix(line); err == nil && p.Addr().Is4() && public(p) {
		return append(out, p.Masked().String())
	}
	return out
}

// AcceptRefresh reports whether a fetched list is safe to install
func AcceptRefresh(fresh, current int) error {
	required := MinSafeCount
	if current == 0 {
		required = MinBootstrapCount
	} else if floor := current * MinRetentionPercent / 100; floor > required {
		required = floor
	}
	if fresh < required {
		return fmt.Errorf("%w: it has %d ranges, at least %d needed "+
			"(previous list had %d); keeping the current one", ErrBadList, fresh, required, current)
	}
	return nil
}

// CachedRanges is the last accepted fetch, kept so a restart need not refetch
type CachedRanges struct {
	// FirstAt is when the very first list came. The weekly times count from it.
	FirstAt   time.Time `json:"first_at,omitzero"`
	FetchedAt time.Time `json:"fetched_at"`
	Source    string    `json:"source"`
	V4        []string  `json:"v4"`
}

// First is FetchedAt for a file from before FirstAt was kept.
func (c *CachedRanges) First() time.Time {
	if c.FirstAt.IsZero() {
		return c.FetchedAt
	}
	return c.FirstAt
}

// LoadCachedRanges returns nil with no error when nothing has been fetched yet
func LoadCachedRanges(path string) (*CachedRanges, error) {
	b, err := os.ReadFile(path)
	if os.IsNotExist(err) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	var c CachedRanges
	if err := json.Unmarshal(b, &c); err != nil {
		// A corrupt cache is not fatal; the build's own list still works.
		return nil, fmt.Errorf("parse cached ranges: %w", err)
	}
	if len(c.V4) == 0 {
		return nil, nil
	}
	return &c, nil
}

// Write then rename
func SaveCachedRanges(path string, c *CachedRanges) error {
	if err := os.MkdirAll(filepath.Dir(path), 0o750); err != nil {
		return err
	}
	b, err := json.Marshal(c)
	if err != nil {
		return err
	}
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, b, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, path)
}
