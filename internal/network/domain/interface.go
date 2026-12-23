// Package domain holds the network models
// .network files, ip rules, routes and the nft table are rendered from these
// rows by one reconciler.
//
// SCHEMA IS ADDITIVE ONLY. No migration framework — AutoMigrate plus ad-hoc
// db.Exec for indexes, and AutoMigrate will not rename, drop or backfill.
// Every change must be a new column with an app-level default.
package domain

import (
	"time"

	"gorm.io/gorm"
)

// InterfaceRole is what an interface is for. Typed column, not a substring of
// a free-text comment.
type InterfaceRole string

const (
	RoleUnassigned InterfaceRole = "unassigned" // networkd leaves it alone (Default)
	RoleWAN        InterfaceRole = "wan"        // uplink, belongs to exactly one group
	RoleLAN        InterfaceRole = "lan"        // client facing L3 segment. Singleton.
	RoleLANMember  InterfaceRole = "lan_member" // enslaved to the LAN bridge, no L3 of its own
	RoleMgmt       InterfaceRole = "mgmt"       // reserved recovery port. Singleton.
)

func AllRoles() []InterfaceRole {
	return []InterfaceRole{RoleUnassigned, RoleWAN, RoleLAN, RoleLANMember, RoleMgmt}
}

func (r InterfaceRole) Valid() bool {
	switch r {
	case RoleUnassigned, RoleWAN, RoleLAN, RoleLANMember, RoleMgmt:
		return true
	}
	return false
}

// IsSingleton must agree with ux_netif_singleton_role, or app validation and
// the DB disagree.
func (r InterfaceRole) IsSingleton() bool {
	return r == RoleLAN || r == RoleMgmt
}

// Phy returns the radio name, "" for wired.
func (n NetworkInterface) Phy() string { return n.PhyName }

// UplinkSlot is the operator-facing name for an uplink. Stage 1 has two groups
// of one member, so exposing groups buys nothing. WANGroupMember rows sit
// behind these unchanged, so multi-member groups later need no migration.
type UplinkSlot string

const (
	SlotNone     UplinkSlot = ""
	SlotDomestic UplinkSlot = "domestic"
	// Backup domestic lines. The slot number is the failover priority.
	SlotDomestic2 UplinkSlot = "domestic2"
	SlotDomestic3 UplinkSlot = "domestic3"
	SlotDomestic4 UplinkSlot = "domestic4"
	SlotSecondary UplinkSlot = "secondary" // Starlink
	// More transport legs for the pool to spread over.
	SlotSecondary2 UplinkSlot = "secondary2"
	SlotSecondary3 UplinkSlot = "secondary3"
	SlotSecondary4 UplinkSlot = "secondary4"
)

func (s UplinkSlot) IsDomestic() bool {
	switch s {
	case SlotDomestic, SlotDomestic2, SlotDomestic3, SlotDomestic4:
		return true
	}
	return false
}

// DomesticSlots is the failover order.
func DomesticSlots() []UplinkSlot {
	return []UplinkSlot{SlotDomestic, SlotDomestic2, SlotDomestic3, SlotDomestic4}
}

func (s UplinkSlot) IsSecondary() bool {
	switch s {
	case SlotSecondary, SlotSecondary2, SlotSecondary3, SlotSecondary4:
		return true
	}
	return false
}

// SecondarySlots is the deal order.
func SecondarySlots() []UplinkSlot {
	return []UplinkSlot{SlotSecondary, SlotSecondary2, SlotSecondary3, SlotSecondary4}
}

// AddressMethod is how an uplink gets its address.
type AddressMethod string

const (
	MethodDHCP4  AddressMethod = "dhcp4"
	MethodStatic AddressMethod = "static"
	MethodRawIP  AddressMethod = "rawip" // cellular, networkd cannot DHCP these
)

// NetworkInterface is one NIC's persisted role and config. Rows survive the
// device vanishing (Present=false plus LastSeenAt, so a dongle keeps its role across a replug)
type NetworkInterface struct {
	ID uint `gorm:"primarykey" json:"id"`

	// NodeID scopes the singleton index and matches every other model here.
	// Single-node deployments use 1.
	NodeID uint `gorm:"index;not null;default:1" json:"node_id"`

	// Key is the stable identity. Anything but KeyKind "permaddr" ties the role
	// to a port, not a device.
	Key     string `gorm:"index;not null" json:"key"`
	KeyKind string `gorm:"not null;default:'ifname'" json:"key_kind"`

	IfName  string `gorm:"not null" json:"if_name"`
	PermMAC string `json:"perm_mac"`
	IDPath  string `json:"id_path"`

	// Label is operator text shown over the kernel name. Never parsed.
	Label string `json:"label"`

	Source           string `gorm:"not null;default:'unknown'" json:"source"`
	SourceOverride   string `json:"source_override"`
	SourceConfidence int    `gorm:"not null;default:0" json:"source_confidence"`

	// PhyName is the nl80211 radio, "" for wired. (V13 validation) one-radio-one-role without probing sysfs.
	PhyName      string `json:"phy_name"`
	USBSpeedMbit int    `gorm:"not null;default:0" json:"usb_speed_mbit"`

	Role InterfaceRole `gorm:"index;not null;default:'unassigned'" json:"role"`
	Slot UplinkSlot    `gorm:"index;not null;default:''" json:"slot"`

	// MasterID points at the RoleLAN row when Role is RoleLANMember.
	MasterID *uint `json:"master_id"`

	Method        AddressMethod `gorm:"not null;default:'dhcp4'" json:"method"`
	StaticAddress string        `json:"static_address"` // CIDR, e.g. 192.168.1.34/24
	StaticGateway string        `json:"static_gateway"`
	GatewayOnLink bool          `gorm:"not null;default:false" json:"gateway_on_link"`
	DNSServer2    string        `gorm:"not null;default:''" json:"dns_server_2"`
	DNSServer     string        `json:"dns_server"`  // per link DNS= for resolved
	DNSDomains    string        `json:"dns_domains"` // per link Domains=, e.g. "~ir" or "~."
	RouteTable    int           `gorm:"not null;default:0" json:"route_table"`
	// The line's packet size and hardware address. 0 and "" leave the card alone.
	LinkMTU int    `gorm:"column:link_mtu;not null;default:0" json:"link_mtu"`
	LinkMAC string `gorm:"column:link_mac;not null;default:''" json:"link_mac"`

	// Ephemeral sources (phone tethers) get a high metric, no RequiredForOnline,
	// and do not satisfy the two-uplink minimum.
	Ephemeral bool `gorm:"not null;default:false" json:"ephemeral"`

	// LearnedGateway is the DHCP gateway, remembered the first time it is seen.
	// Failover deletes the default route, and that route was the only place the
	// gateway lived — without this the uplink can never be brought back.
	LearnedGateway string `gorm:"not null;default:''" json:"learned_gateway"`

	// Health, maintained by the probe loop. Never written to xray's config.
	Healthy    bool   `gorm:"not null;default:false" json:"healthy"`
	ForceState string `gorm:"not null;default:''" json:"force_state"` // "", "up", "down"

	Present    bool       `gorm:"not null;default:true" json:"present"`
	LastSeenAt *time.Time `json:"last_seen_at"`

	CreatedAt time.Time      `json:"created_at"`
	UpdatedAt time.Time      `json:"updated_at"`
	DeletedAt gorm.DeletedAt `gorm:"index" json:"-"`
}
