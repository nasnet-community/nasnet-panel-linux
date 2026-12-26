package domain

import (
	"fmt"
	"slices"
	"strings"
	"time"
)

// Where the traffic of an added Wi-Fi network goes.
const (
	WifiSplit    = "split"    // like the rest of the home
	WifiVPN      = "vpn"      // through the VPN or nowhere
	WifiDomestic = "domestic" // over the domestic line, never the VPN
)

const WifiBothBands = "both"

// WifiNetwork is a network next to the home's own, on the same cards. It is on
// the air while the home Wi-Fi is on in its band.
type WifiNetwork struct {
	ID   uint   `gorm:"primarykey" json:"id"`
	SSID string `gorm:"not null" json:"ssid"`
	// PSK is a secret, see WifiConfig.
	PSK    string `json:"-"`
	Band   string `gorm:"size:8;not null;default:'both'" json:"band"` // "2g" | "5g" | "both"
	Route  string `gorm:"size:16;not null;default:'split'" json:"route"`
	Hidden bool   `gorm:"not null;default:false" json:"hidden"`
	// Guest keeps its devices away from the home, the router and each other.
	Guest   bool `gorm:"not null;default:false" json:"guest"`
	Enabled bool `gorm:"not null;default:false" json:"enabled"`

	CreatedAt time.Time `json:"created_at"`
	UpdatedAt time.Time `json:"updated_at"`
}

// On says whether the network belongs on this band.
func (n WifiNetwork) On(band string) bool { return n.Band == WifiBothBands || n.Band == band }

// ValidateWifiNetwork checks the form. taken are the names of the other networks,
// was is the one this network had.
func ValidateWifiNetwork(n WifiNetwork, taken []string, was string) []Verdict {
	vs := ValidateWifiConfig(WifiConfig{Mode: "ap", SSID: n.SSID, PSK: n.PSK, Band: "2g", CountryCode: "PA"}, was)
	reject := func(rule, format string, args ...any) {
		vs = append(vs, Verdict{Rule: rule, Level: LevelReject, Message: fmt.Sprintf(format, args...)})
	}
	if slices.ContainsFunc(taken, func(t string) bool { return strings.TrimSpace(t) == strings.TrimSpace(n.SSID) }) {
		reject("WIFI_taken", "This router already has a Wi-Fi with this name. Choose another one.")
	}
	if !slices.Contains([]string{"2g", "5g", WifiBothBands}, n.Band) {
		reject("V40", "unknown band %q", n.Band)
	}
	if !slices.Contains([]string{WifiSplit, WifiVPN, WifiDomestic}, n.Route) {
		reject("WIFI_route", "unknown network type %q", n.Route)
	}
	return vs
}
