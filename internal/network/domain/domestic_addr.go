package domain

import (
	"errors"
	"fmt"
	"net/netip"
	"strings"
	"time"
	"unicode/utf8"
)

// MaxDomesticAddrs keeps the check of every address quick.
const MaxDomesticAddrs = 500

// DomesticAddr is an address or a range somebody added to the domestic list.
type DomesticAddr struct {
	ID        uint      `gorm:"primarykey" json:"id"`
	NodeID    uint      `gorm:"index;not null;default:1" json:"-"`
	Address   string    `gorm:"uniqueIndex;not null" json:"address"`
	Note      string    `gorm:"not null;default:''" json:"note"`
	CreatedAt time.Time `json:"-"`
	UpdatedAt time.Time `json:"-"`
}

func (DomesticAddr) TableName() string { return "network_domestic_addrs" }

// Prefix is the range Clean left behind, invalid for a broken row.
func (a DomesticAddr) Prefix() netip.Prefix {
	p, _ := parseIPv4Range(a.Address)
	return p
}

// One address reads as a range of one.
func parseIPv4Range(s string) (netip.Prefix, error) {
	if !strings.Contains(s, "/") {
		s += "/32"
	}
	p, err := netip.ParsePrefix(s)
	if err != nil || !p.Addr().Is4() {
		return netip.Prefix{}, errDomesticAddr
	}
	return p.Masked(), nil
}

// A mistyped mask must not send half the internet past the VPN.
const minDomesticBits = 8

var (
	errDomesticAddr = errors.New("Enter an IPv4 address or range like 203.0.113.0/24.")

	homeLinePrefixes = []netip.Prefix{
		netip.MustParsePrefix("10.0.0.0/8"),
		netip.MustParsePrefix("172.16.0.0/12"),
		netip.MustParsePrefix("192.168.0.0/16"),
	}
	neverDomestic = []netip.Prefix{
		netip.MustParsePrefix("0.0.0.0/8"),
		cgnat, // Starlink's own
		netip.MustParsePrefix("127.0.0.0/8"),
		netip.MustParsePrefix("169.254.0.0/16"),
		netip.MustParsePrefix("224.0.0.0/3"),
	}
)

// Clean checks what was typed and writes it the one way.
func (a *DomesticAddr) Clean() error {
	p, err := parseIPv4Range(strings.TrimSpace(a.Address))
	if err != nil {
		return err
	}
	if p.Bits() < minDomesticBits {
		return fmt.Errorf("%s is too wide. The widest range is /%d.", p, minDomesticBits)
	}
	for _, q := range homeLinePrefixes {
		if q.Overlaps(p) {
			return fmt.Errorf("%s is private, and private addresses use the home line already.", p)
		}
	}
	for _, q := range neverDomestic {
		if q.Overlaps(p) {
			return fmt.Errorf("%s isn't an address on the internet.", p)
		}
	}
	a.Address = p.String()
	if p.IsSingleIP() {
		a.Address = p.Addr().String()
	}
	a.Note = strings.Join(strings.Fields(a.Note), " ")
	if utf8.RuneCountInString(a.Note) > 100 {
		return errors.New("The note is too long.")
	}
	return nil
}
