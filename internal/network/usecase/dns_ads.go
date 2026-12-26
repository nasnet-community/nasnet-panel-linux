package usecase

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/nasnet-community/nasnet-panel-linux/internal/network/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/network/system"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/logger"
)

const (
	// adListURL is StevenBlack's unified list (MIT), the one nasnet-panel uses.
	adListURL = "https://raw.githubusercontent.com/StevenBlack/hosts/master/hosts"

	adListMax     = 30 << 20
	adNamesMin    = 1000 // fewer is an error page or half a file
	adNamesMax    = 1_000_000
	adListRefresh = 7 * 24 * time.Hour
	adListCheck   = time.Hour
)

// AdListView is the list as it lies on the router.
type AdListView struct {
	Names     int        `json:"names"`
	FetchedAt *time.Time `json:"fetched_at,omitempty"`
	// Error is why the last refresh failed. The old list stays in use.
	Error string `json:"error,omitempty"`
}

func (u *networkUsecase) adMetaPath() string {
	return filepath.Join(filepath.Dir(u.dnsForward().AdListPath()), "ads.json")
}

func (u *networkUsecase) adListView() AdListView {
	var v AdListView
	if b, err := os.ReadFile(u.adMetaPath()); err == nil {
		_ = json.Unmarshal(b, &v)
	}
	return v
}

func (u *networkUsecase) noteAdList(v AdListView) {
	if b, err := json.Marshal(v); err == nil {
		_ = system.WriteDurable(u.adMetaPath(), b)
	}
}

// SetAdBlock applies at once. Turning it on fetches the list first, so it never
// says "on" with nothing behind it.
func (u *networkUsecase) SetAdBlock(ctx context.Context, on bool) error {
	if u.DNSRepo == nil {
		return fmt.Errorf("no DNS storage configured")
	}
	if lan := u.lanConfig(ctx); lan == nil || !lan.Enabled {
		return ErrNoHomeNetwork
	}
	if on {
		if v := u.adListView(); v.Names == 0 || v.FetchedAt == nil || time.Since(*v.FetchedAt) > adListRefresh {
			if err := u.fetchAdList(ctx); err != nil && v.Names == 0 {
				return err
			}
		}
	}
	u.planMu.Lock()
	defer u.planMu.Unlock()
	if err := u.noChangeWaiting(); err != nil {
		return err
	}
	s, err := u.DNSRepo.Settings(ctx)
	if err != nil {
		return err
	}
	s.AdBlock = on
	if err := u.DNSRepo.SaveSettings(ctx, s); err != nil {
		return err
	}
	return u.applyHomeDNS(context.WithoutCancel(ctx))
}

// RefreshAdList fetches a new list and has dnsmasq read it.
func (u *networkUsecase) RefreshAdList(ctx context.Context) error {
	_, missing := os.Stat(u.dnsForward().AdListPath())
	if err := u.fetchAdList(ctx); err != nil {
		return err
	}
	if !u.dnsSettings(ctx).AdBlock || !u.dnsmasqStatus(ctx).Running {
		return nil
	}
	if missing != nil { // so dnsmasq was never told of it, say after a restore
		return u.applyHomeDNS(context.WithoutCancel(ctx))
	}
	return u.forgetNames(ctx)
}

func (u *networkUsecase) fetchAdList(ctx context.Context) error {
	u.dns.adsMu.Lock()
	defer u.dns.adsMu.Unlock()
	// RangesClient leaves through the VPN and checks certificates.
	names, body, err := downloadAdList(ctx, u.RangesClient)
	if err != nil {
		logger.GetLogger().WithError(err).Warn("[DNS] the ad list wasn't fetched")
		err = errors.New("The ad list couldn't be downloaded. Check the VPN and try again.")
		v := u.adListView()
		v.Error = err.Error()
		u.noteAdList(v)
		return err
	}
	path := u.dnsForward().AdListPath()
	// dnsmasq reads it as a user of its own.
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return err
	}
	if err := system.WriteDurable(path, body); err != nil {
		return err
	}
	if err := os.Chmod(path, 0o644); err != nil {
		return err
	}
	now := time.Now()
	u.noteAdList(AdListView{Names: names, FetchedAt: &now})
	return nil
}

func downloadAdList(ctx context.Context, client *http.Client) (int, []byte, error) {
	if client == nil {
		return 0, nil, errors.New("no way to fetch it")
	}
	ctx, cancel := context.WithTimeout(ctx, 90*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, adListURL, nil)
	if err != nil {
		return 0, nil, err
	}
	resp, err := client.Do(req)
	if err != nil {
		return 0, nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return 0, nil, fmt.Errorf("HTTP %d", resp.StatusCode)
	}
	return parseAdList(io.LimitReader(resp.Body, adListMax))
}

// parseAdList takes only the names out and writes a file of its own: nothing
// somebody else wrote reaches dnsmasq as it is, least of all another address.
func parseAdList(r io.Reader) (int, []byte, error) {
	var out bytes.Buffer
	out.WriteString("# Managed by nasnet. Ads and trackers, from github.com/StevenBlack/hosts (MIT).\n")
	seen := map[string]bool{}
	sc := bufio.NewScanner(r)
	for sc.Scan() {
		line, _, _ := strings.Cut(sc.Text(), "#")
		f := strings.Fields(line)
		if len(f) != 2 || (f[0] != "0.0.0.0" && f[0] != "127.0.0.1") {
			continue
		}
		name := strings.ToLower(f[1])
		rec := domain.DNSRecord{Name: name, Address: "0.0.0.0"}
		if !strings.Contains(name, ".") || strings.HasPrefix(name, "*") || rec.Clean() != nil ||
			rec.Name == "localhost.localdomain" || seen[rec.Name] {
			continue
		}
		if len(seen) >= adNamesMax {
			return 0, nil, errors.New("the list is far too long")
		}
		seen[rec.Name] = true
		out.WriteString("0.0.0.0 " + rec.Name + "\n")
	}
	if err := sc.Err(); err != nil {
		return 0, nil, err
	}
	if len(seen) < adNamesMin {
		return 0, nil, fmt.Errorf("only %d names in it", len(seen))
	}
	return len(seen), out.Bytes(), nil
}

// StartAdListLoop keeps the list fresh while it is used.
func (u *networkUsecase) StartAdListLoop(ctx context.Context) {
	go func() {
		for wait := rangesFirstAttemptDelay; ; wait = adListCheck {
			select {
			case <-ctx.Done():
				return
			case <-time.After(wait):
			}
			v := u.adListView()
			if u.dnsSettings(ctx).AdBlock && (v.FetchedAt == nil || time.Since(*v.FetchedAt) > adListRefresh) {
				_ = u.RefreshAdList(ctx) // the page says why it failed
			}
		}
	}()
}
