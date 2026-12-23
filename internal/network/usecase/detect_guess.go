package usecase

import (
	"net/netip"

	"github.com/nasnet-community/nasnet-panel-linux/internal/network/domain"
)

const (
	guessDomestic = "domestic"
	guessStarlink = "starlink"
	guessHome     = "home"

	reasonDish     = "dish"
	reasonDomestic = "domestic_address"
	reasonForeign  = "foreign_address"
	reasonShared   = "shared_address"
	reasonOffline  = "no_internet"
	reasonNoAddr   = "no_address"
	reasonInUse    = "in_use"

	reachBoth = "both"
	reachNone = "none"
)

// sharedRange is what Starlink hands out, but so do other providers.
var sharedRange = netip.MustParsePrefix("100.64.0.0/10")

// lineFacts is what one port's check found.
type lineFacts struct {
	Addr    netip.Prefix
	Gateway netip.Addr
	Public  netip.Addr
	// Domestic is about Public.
	Domestic bool
	Dish     bool
	Reaches  string
	Guess    string
	Reason   string
}

// guessLine names a line from its facts. A dish settles it, a public address
// nearly does, and what the port can reach is the last thing to go by.
func guessLine(f lineFacts) (guess, reason string) {
	shared := f.Addr.IsValid() && sharedRange.Contains(f.Addr.Addr())
	switch {
	case f.Dish:
		return guessStarlink, reasonDish
	case f.Public.IsValid() && f.Domestic:
		return guessDomestic, reasonDomestic
	case f.Public.IsValid():
		return guessStarlink, reasonForeign
	case f.Reaches == reachBoth && shared:
		return guessStarlink, reasonShared
	case f.Reaches == guessDomestic, f.Reaches == reachBoth:
		return guessDomestic, reasonDomestic
	case f.Reaches == reachForeign && shared:
		return guessStarlink, reasonShared
	case f.Reaches == reachForeign:
		return guessStarlink, reasonForeign
	case f.Addr.IsValid():
		return "", reasonOffline
	}
	return guessHome, reasonNoAddr
}

const reachForeign = "foreign"

// DetectSuggestion is how the ports would be used if nobody changes anything.
type DetectSuggestion struct {
	Setup      string `json:"setup"`
	DomesticID *uint  `json:"domestic_id"`
	StarlinkID *uint  `json:"starlink_id"`
	HomeIDs    []uint `json:"home_ids"`
	// Sure means a real dish answered.
	Sure bool `json:"sure"`
}

// linePort is one port as the suggestion weighs it.
type linePort struct {
	ID    uint
	Role  domain.InterfaceRole
	Slot  domain.UplinkSlot
	Wired bool
	Cable bool
	Facts lineFacts
}

func (p linePort) online() bool {
	return p.Facts.Dish || p.Facts.Public.IsValid() || (p.Facts.Reaches != "" && p.Facts.Reaches != reachNone)
}

// suggestLines picks the lines and leaves the rest to the home. Ports that
// already have a job keep it.
func suggestLines(ports []linePort) DetectSuggestion {
	s := DetectSuggestion{HomeIDs: []uint{}}
	var dom, star *linePort
	// A cable that is out keeps its line, unless it turned up on another port
	first := func(matches ...func(linePort) bool) *linePort {
		for _, cable := range []bool{true, false} {
			for _, match := range matches {
				for i := range ports {
					p := &ports[i]
					if p.Cable == cable && p != dom && p != star && match(*p) {
						return p
					}
				}
			}
		}
		return nil
	}
	free := func(p linePort) bool { return p.Role == domain.RoleUnassigned || p.Role == "" }
	because := func(guess, reason string) func(linePort) bool {
		return func(p linePort) bool { return free(p) && p.Facts.Guess == guess && p.Facts.Reason == reason }
	}

	star = first(
		func(p linePort) bool { return p.Role == domain.RoleWAN && p.Slot.IsSecondary() },
		because(guessStarlink, reasonDish), because(guessStarlink, reasonForeign), because(guessStarlink, reasonShared))
	dom = first(
		func(p linePort) bool { return p.Role == domain.RoleWAN && p.Slot.IsDomestic() },
		func(p linePort) bool { return free(p) && p.Facts.Domestic && !p.Facts.Dish },
		because(guessDomestic, reasonDomestic))
	// One line is known, so the other working one is the other kind. Two with a
	// domestic address stay two domestic lines.
	if star == nil && dom != nil && (dom.Facts.Domestic || dom.Role == domain.RoleWAN) {
		star = first(func(p linePort) bool {
			return free(p) && p.online() && !p.Facts.Domestic && p.Facts.Reaches != guessDomestic
		})
	}
	if dom == nil && star != nil {
		dom = first(func(p linePort) bool {
			return free(p) && p.online() && !p.Facts.Dish && !p.Facts.Public.IsValid() && p.Facts.Reaches != reachForeign
		})
	}

	switch {
	case dom != nil && star != nil:
		s.Setup = "two_lines"
	case star != nil:
		s.Setup = "starlink_only"
	case dom != nil:
		s.Setup = "domestic_only"
	}
	if dom != nil {
		id := dom.ID
		s.DomesticID = &id
	}
	if star != nil {
		id := star.ID
		s.StarlinkID, s.Sure = &id, star.Facts.Dish
	}
	for i := range ports {
		p := &ports[i]
		switch {
		case p == dom || p == star:
		case p.Role == domain.RoleLAN || p.Role == domain.RoleLANMember:
			if p.Wired {
				s.HomeIDs = append(s.HomeIDs, p.ID)
			}
		case !free(*p) || !p.Wired:
		case !p.online() || !p.Cable:
			s.HomeIDs = append(s.HomeIDs, p.ID)
		}
	}
	return s
}
