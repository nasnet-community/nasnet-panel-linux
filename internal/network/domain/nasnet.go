package domain

import "time"

// Who made a profile. The person's own ones are never touched by a claim.
const (
	VPNSourceOwn    = "own"
	VPNSourceNasNet = "nasnet"
)

// NasNetProfileName is what the free VPN is called until someone renames it.
const NasNetProfileName = "NasNet VPN"

// NasNetStatus is how getting the free VPN is going.
type NasNetStatus string

const (
	NasNetNone    NasNetStatus = "none"
	NasNetGetting NasNetStatus = "getting"
	NasNetReady   NasNetStatus = "ready"
	NasNetFailed  NasNetStatus = "failed"
)

// NasNetVPN is the claim of the free VPN, one row per node. No row means nobody
// asked for one, so an upgrade never starts a claim.
type NasNetVPN struct {
	ID     uint `gorm:"primarykey"`
	NodeID uint `gorm:"uniqueIndex;not null;default:1"`

	// Wanted keeps the retries and refreshes going. Deleting the profile clears it.
	Wanted bool `gorm:"not null;default:false"`
	// EnableWhenReady is a setup's wish: turn the VPN on as soon as it comes.
	EnableWhenReady bool `gorm:"not null;default:false"`

	Status    NasNetStatus `gorm:"not null;default:'none'"`
	Reason    string
	ProfileID uint
	Failures  int `gorm:"not null;default:0"`

	NextTryAt *time.Time
	LastTryAt *time.Time
	ReadyAt   *time.Time
	// DeviceHash is which machine the account is for: a restored backup or a
	// cloned disk must get its own instead of sharing one.
	DeviceHash string

	CreatedAt time.Time
	UpdatedAt time.Time
}

// TableName is pinned: GORM would split NasNet in two.
func (NasNetVPN) TableName() string { return "nasnet_vpn" }
