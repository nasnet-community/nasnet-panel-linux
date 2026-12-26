package domain

import (
	"time"

	"gorm.io/gorm"
)

// ManagedBridgeName is the one interface nasnet creates and names itself. It is
// never a port, so it can never hold a role.
const ManagedBridgeName = "lan0"

// GuestBridgeName joins the guest networks. They have addresses of their own, away
// from everything at home.
const GuestBridgeName = "nsguest0"

// IsOwnBridge says whether nasnet made this bridge.
func IsOwnBridge(ifName string) bool {
	return ifName == ManagedBridgeName || ifName == GuestBridgeName
}

// Tried in this order. The first is what nearly every router gets.
var guestCIDRs = []string{"10.79.0.1/24", "172.30.79.1/24", "192.168.179.1/24", "10.179.0.1/24"}

// GuestCIDR is this router's address for its guests: always the same for the same
// home, and clear of its networks. Empty when nothing is free.
func GuestCIDR(lan LANConfig, rows []NetworkInterface, mgmtCIDR string) string {
	for _, c := range guestCIDRs {
		if !overlaps(c, lan.CIDR) && !Rejected(ValidateLANConfig(LANConfig{CIDR: c}, rows, mgmtCIDR)) {
			return c
		}
	}
	return ""
}

// LANConfig is the client facing segment
type LANConfig struct {
	ID     uint `gorm:"primarykey" json:"id"`
	NodeID uint `gorm:"index;not null;default:1" json:"node_id"`

	BridgeName    string `gorm:"not null;default:'lan0'" json:"bridge_name"`
	CIDR          string `gorm:"not null;default:'10.77.0.1/24'" json:"cidr"` // 10.77.0.0/24 by default
	DHCPRangeLow  string `gorm:"not null;default:'10.77.0.100'" json:"dhcp_range_low"`
	DHCPRangeHigh string `gorm:"not null;default:'10.77.0.200'" json:"dhcp_range_high"`
	LeaseHours    int    `gorm:"not null;default:12" json:"lease_hours"`
	Enabled       bool   `gorm:"not null;default:false" json:"enabled"`

	// InputFirewall arms filter_in. Off by default: the one change here that can
	// lock an operator out, so it goes through the dead-man like a role change.
	InputFirewall bool `gorm:"not null;default:false" json:"input_firewall"`
	// PanelHomeOnly closes the panel's login on the internet lines. The wizard
	// turns it on; routers that ran before it stay as they are.
	PanelHomeOnly bool `gorm:"not null;default:false" json:"panel_home_only"`

	CreatedAt time.Time      `json:"created_at"`
	UpdatedAt time.Time      `json:"updated_at"`
	DeletedAt gorm.DeletedAt `gorm:"index" json:"-"`
}

// WifiConfig is an AP or station config
type WifiConfig struct {
	ID          uint `gorm:"primarykey" json:"id"`
	InterfaceID uint `gorm:"index;not null" json:"interface_id"`

	Mode string `gorm:"not null;default:'ap'" json:"mode"` // "ap" | "station"
	SSID string `json:"ssid"`
	// PSK is stored as written. Treat like other secrets: never logged, never
	// returned by a list endpoint.
	PSK string `json:"-"`
	// CountryCode is the one the panel sets, or on a row from before that the one
	// somebody chose. Nobody is asked for it or for the channel.
	CountryCode string `json:"country_code"`
	Band        string `gorm:"not null;default:'2g'" json:"band"`
	Channel     int    `gorm:"not null;default:0" json:"channel"`
	Hidden      bool   `gorm:"not null;default:false" json:"hidden"`
	Enabled     bool   `gorm:"not null;default:false" json:"enabled"`
	// BothBands means a second radio carries the same name on the other band.
	// That radio's own row names this one in FollowsID.
	BothBands bool `gorm:"not null;default:false" json:"both_bands"`
	FollowsID uint `gorm:"not null;default:0" json:"follows_id"`
	// SSID5G asks for a name of its own on 5 GHz. The second card's row keeps it.
	SSID5G string `gorm:"-" json:"-"`

	CreatedAt time.Time      `json:"created_at"`
	UpdatedAt time.Time      `json:"updated_at"`
	DeletedAt gorm.DeletedAt `gorm:"index" json:"-"`
}

// AfterFind: older versions offered 6 GHz for the home Wi-Fi, but it could only
// ever run on 5 GHz. A channel that doesn't fit is picked again.
func (c *WifiConfig) AfterFind(*gorm.DB) error {
	if c.Mode == "ap" && c.Band == "6g" {
		c.Band = "5g"
	}
	return nil
}
