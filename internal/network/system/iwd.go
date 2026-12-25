package system

import (
	"context"
	"encoding/hex"
	"fmt"
	"maps"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"unicode"
)

// iwdNetworkDir is where iwd reads pre-seeded credentials
const iwdNetworkDir = "/var/lib/iwd"

type WifiNetwork struct {
	SSID      string `json:"ssid"`
	Security  string `json:"security"`
	SignalDBm int    `json:"signal_dbm"`
	Connected bool   `json:"connected"`
	Known     bool   `json:"known"`
}

// StationClient drives a radio in station mode.
//
// networkd cannot associate, so an uplink radio needs iwd. Once associated,
// networkd owns the addressing exactly as it does for an ethernet uplink —
// which is why a station radio's .network file is no different.
//
// One thing the health ladder must not assume: carrier is NOT a reliable signal
// that the upstream network is gone. A deauth drops it, but an AP that simply
// vanishes — power cut, out of range — leaves carrier at 1 and iwd reporting
// "connected" for well over 90s (measured on mac80211_hwsim, 2026-08-31). The
// gateway rung is what catches that: ARP to the gateway goes FAILED and the
// 3-failure damper fires in ~6s. Do not "fix" the carrier probe for this.
type StationClient interface {
	Scan(ctx context.Context, ifName string) error
	Networks(ctx context.Context, ifName string) ([]WifiNetwork, error)
	Connect(ctx context.Context, ifName, ssid, psk string) error
	Disconnect(ctx context.Context, ifName string) error
	// Forget drops the network on every card and deletes its password.
	Forget(ctx context.Context, ifName, ssid string) error
	// Remember saves a network's password without joining it.
	Remember(ctx context.Context, ssid, psk string) error
	State(ctx context.Context, ifName string) (string, error)
}

// validateStationCredentials rejects what cannot associate. iwd fails
// asynchronously with no error back, so this is the difference between a form
// error and silence. An empty PSK is an open network.
func validateStationCredentials(ssid, psk string) error {
	if ssid == "" {
		return fmt.Errorf("no SSID")
	}
	if psk != "" && len(psk) < wpa2MinPSKLen {
		return fmt.Errorf("the passphrase must be at least %d characters", wpa2MinPSKLen)
	}
	return nil
}

// SignalPercent maps dBm onto 0-100. -50 and above is full, -100 and below empty.
func SignalPercent(dbm int) int {
	switch {
	case dbm >= -50:
		return 100
	case dbm <= -100:
		return 0
	}
	return (dbm + 100) * 2
}

func iwdSecurityLabel(raw string) string {
	switch raw {
	case "psk":
		return "WPA2"
	case "open":
		return "Open"
	case "8021x":
		return "Enterprise"
	case "wep":
		return "WEP (insecure)"
	}
	return "Unknown"
}

const iwdHidden = "\n[Settings]\nHidden=true\n"

// iwdNetworkFile pre-seeds a passphrase, which is iwd's documented way for an
// unattended system and also what makes the SSID a known network it
// autoconnects to at boot. An open network needs a file only when it is hidden:
// iwd asks for a hidden name only when it knows it.
func iwdNetworkFile(psk string, hidden bool) string {
	body := "# Managed by nasnet.\n"
	if psk != "" {
		body += "[Security]\n" + iwdSecret(psk) + "\n"
	}
	if hidden {
		body += iwdHidden
	}
	return body
}

// iwdSecret: 64 characters are the finished key, which iwd refuses as a passphrase.
func iwdSecret(psk string) string {
	if len(psk) == 64 {
		return "PreSharedKey=" + psk
	}
	return "Passphrase=" + iwdEscapeValue(psk)
}

// writeIWDNetworkFile keeps a hidden network marked as one. 0600: it holds a
// secret.
func writeIWDNetworkFile(ssid, psk string, hidden bool) error {
	if err := os.MkdirAll(iwdNetworkDir, 0o700); err != nil {
		return fmt.Errorf("iwd network dir: %w", err)
	}
	path := iwdNetworkFilePath(ssid, psk)
	old, _ := os.ReadFile(path)
	hidden = hidden || strings.Contains(string(old), "\nHidden=true\n")
	return os.WriteFile(path, []byte(iwdNetworkFile(psk, hidden)), 0o600)
}

// iwdKnowsPSK says whether this is the password saved for the network now.
func iwdKnowsPSK(ssid, psk string) bool {
	body, _ := os.ReadFile(iwdNetworkFilePath(ssid, psk))
	return strings.Contains("\n"+string(body), "\n"+iwdSecret(psk)+"\n")
}

func removeIWDNetworkFile(ssid string) error {
	for _, psk := range []string{"", "psk"} {
		if err := os.Remove(iwdNetworkFilePath(ssid, psk)); err != nil && !os.IsNotExist(err) {
			return fmt.Errorf("remove iwd network file: %w", err)
		}
	}
	return nil
}

func iwdNetworkFilePath(ssid, psk string) string {
	ext := ".psk"
	if psk == "" {
		ext = ".open"
	}
	return filepath.Join(iwdNetworkDir, iwdEscapeSSID(ssid)+ext)
}

// iwdEscapeSSID is iwd's storage_get_network_file_path: a name with anything
// but letters, digits, space, - and _ in it is '=' and its hex.
func iwdEscapeSSID(ssid string) string {
	for _, r := range ssid {
		if r > 0x7e || !unicode.IsLetter(r) && !unicode.IsDigit(r) && !strings.ContainsRune("-_ ", r) {
			return "=" + hex.EncodeToString([]byte(ssid))
		}
	}
	return ssid
}

// iwdEscapeValue is ell's escape_value: iwd drops spaces at the start and can't
// read a value with a lone backslash.
func iwdEscapeValue(v string) string {
	rest := strings.TrimLeft(v, " ")
	return strings.Repeat(`\s`, len(v)-len(rest)) + strings.ReplaceAll(rest, `\`, `\\`)
}

// FakeStationClient is the in-memory implementation for CI
type FakeStationClient struct {
	mu        sync.Mutex
	Scanned   []string
	Nets      []WifiNetwork
	Connected map[string]string
	// Known is the password saved for each network
	Known map[string]string
	Err   error
}

func NewFakeStationClient() *FakeStationClient {
	return &FakeStationClient{Connected: map[string]string{}, Known: map[string]string{}}
}

func (f *FakeStationClient) Scan(_ context.Context, ifName string) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.Err != nil {
		return f.Err
	}
	f.Scanned = append(f.Scanned, ifName)
	return nil
}

func (f *FakeStationClient) Networks(context.Context, string) ([]WifiNetwork, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]WifiNetwork(nil), f.Nets...), f.Err
}

func (f *FakeStationClient) Connect(_ context.Context, ifName, ssid, psk string) error {
	if err := validateStationCredentials(ssid, psk); err != nil {
		return err
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	f.Known[ssid] = psk // like iwd, before it knows whether it's right
	if f.Err != nil {
		return f.Err
	}
	f.Connected[ifName] = ssid
	return nil
}

func (f *FakeStationClient) Disconnect(_ context.Context, ifName string) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	delete(f.Connected, ifName)
	return f.Err
}

func (f *FakeStationClient) Forget(_ context.Context, _, ssid string) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	maps.DeleteFunc(f.Connected, func(_, on string) bool { return on == ssid })
	delete(f.Known, ssid)
	return f.Err
}

func (f *FakeStationClient) Remember(_ context.Context, ssid, psk string) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.Known[ssid] = psk
	return f.Err
}

func (f *FakeStationClient) State(_ context.Context, ifName string) (string, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.Err != nil {
		return "", f.Err
	}
	if f.Connected[ifName] != "" {
		return "connected", nil
	}
	return "disconnected", nil
}
