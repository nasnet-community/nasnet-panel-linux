package system

import (
	"context"
	"fmt"
	"os/exec"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

// AirNetwork is one network a radio can hear.
type AirNetwork struct {
	SSID      string
	SignalDBm int
	FreqMHz   int
	Secure    bool
}

// Air listens and sets the country. It needs no iwd, so it works on a card
// that has no role yet.
type Air interface {
	Country(ctx context.Context) (string, error)
	SetCountry(ctx context.Context, code string) error
	// Scan needs the card up.
	Scan(ctx context.Context, ifName string) ([]AirNetwork, error)
}

type iwAir struct{}

func NewAir() Air { return iwAir{} }

func (iwAir) Country(ctx context.Context) (string, error) { return ReadRegDomain(ctx) }

func (iwAir) SetCountry(ctx context.Context, code string) error {
	if err := SetRegDomain(ctx, code); err != nil {
		return err
	}
	return waitRegDomain(ctx, code)
}

// waitRegDomain waits until the kernel has taken the country. Asked sooner,
// the cards still list the old channels.
func waitRegDomain(ctx context.Context, code string) error {
	for try := range 15 {
		got, err := ReadRegDomain(ctx)
		// A card with a country of its own gets what both allow, which has no name
		if err == nil && (got == normalizeRegDomain(code) || (try >= 5 && (got == "98" || got == "99"))) {
			return nil
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(100 * time.Millisecond):
		}
	}
	return fmt.Errorf("the Wi-Fi cards did not take the country %s", code)
}

func (iwAir) Scan(ctx context.Context, ifName string) ([]AirNetwork, error) {
	out, err := exec.CommandContext(ctx, "iw", "dev", ifName, "scan").CombinedOutput()
	if err != nil {
		return nil, fmt.Errorf("listen on %s: %w (%s)", ifName, err, strings.TrimSpace(string(out)))
	}
	return ParseIWScan(string(out)), nil
}

// ParseIWScan reads `iw dev X scan`. Hidden networks are left out.
func ParseIWScan(out string) []AirNetwork {
	var nets []AirNetwork
	var cur *AirNetwork
	flush := func() {
		if cur != nil && strings.Trim(cur.SSID, "\x00") != "" {
			nets = append(nets, *cur)
		}
		cur = nil
	}
	for _, raw := range strings.Split(out, "\n") {
		if strings.HasPrefix(raw, "BSS ") {
			flush()
			cur = &AirNetwork{SignalDBm: -100}
			continue
		}
		if cur == nil {
			continue
		}
		line := strings.TrimLeft(raw, "\t ")
		key, val, _ := strings.Cut(line, ":")
		switch key {
		case "freq":
			cur.FreqMHz = parseMHz(val)
		case "signal":
			field, _, _ := strings.Cut(strings.TrimSpace(val), " ")
			if f, err := strconv.ParseFloat(field, 64); err == nil {
				cur.SignalDBm = int(f)
			}
		case "SSID":
			cur.SSID = unescapeSSID(strings.TrimPrefix(val, " "))
		case "RSN", "WPA":
			cur.Secure = true
		case "capability":
			// WEP says nothing else
			if strings.Contains(val, "Privacy") {
				cur.Secure = true
			}
		}
	}
	flush()
	sort.SliceStable(nets, func(i, j int) bool { return nets[i].SignalDBm > nets[j].SignalDBm })
	return nets
}

// unescapeSSID undoes iw's \xNN, or a Persian name comes out as noise.
func unescapeSSID(s string) string {
	if !strings.Contains(s, "\\x") {
		return s
	}
	b := make([]byte, 0, len(s))
	for i := 0; i < len(s); i++ {
		if s[i] == '\\' && i+3 < len(s) && s[i+1] == 'x' {
			if v, err := strconv.ParseUint(s[i+2:i+4], 16, 8); err == nil {
				b = append(b, byte(v))
				i += 3
				continue
			}
		}
		b = append(b, s[i])
	}
	return string(b)
}

// FakeAir is the in-memory Air for tests.
type FakeAir struct {
	mu      sync.Mutex
	Code    string
	Nets    []AirNetwork
	Scans   []string
	ScanErr error
}

func (f *FakeAir) Country(context.Context) (string, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.Code, nil
}

func (f *FakeAir) SetCountry(_ context.Context, code string) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.Code = code
	return nil
}

func (f *FakeAir) Scan(_ context.Context, ifName string) ([]AirNetwork, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.Scans = append(f.Scans, ifName)
	if f.ScanErr != nil {
		return nil, f.ScanErr
	}
	return append([]AirNetwork(nil), f.Nets...), nil
}
