package system

import (
	"context"
	"fmt"
	"regexp"
	"slices"
	"strconv"
	"strings"
)

// nl80211 interface types. Stable kernel ABI.
const (
	nl80211IftypeStation = 2
	nl80211IftypeAP      = 3
)

type Band string

const (
	Band2G Band = "2g"
	Band5G Band = "5g"
	Band6G Band = "6g"
)

// Channel is one frequency and the three separate reasons we might not beacon on it
type Channel struct {
	Number  int `json:"number"`
	FreqMHz int `json:"freq_mhz"`
	// NoIR is "no initiating radiation": we may listen but not beacon. Regdomain
	// 00 sets it on nearly all 5 GHz, which is what kills hostapd at startup.
	NoIR bool `json:"no_ir"`
	// Radar means DFS, which we do not implement
	Radar               bool `json:"radar"`
	DisabledByRegdomain bool `json:"disabled_by_regdomain"`
}

func (c Channel) Beaconable() bool {
	return !c.NoIR && !c.Radar && !c.DisabledByRegdomain
}

// RadioCaps is probed, never inferred from a kernel or distro version
type RadioCaps struct {
	Phy             string             `json:"phy"`
	SupportsAP      bool               `json:"supports_ap"`
	SupportsSTA     bool               `json:"supports_sta"`
	Bands           map[Band][]Channel `json:"bands"`
	MaxAPInterfaces int                `json:"max_ap_interfaces"`
	// APAndSTAConcurrent is diagnostics only. We never offer it even when a
	// radio claims it: same-channel lock, no DFS, halved throughput.
	APAndSTAConcurrent bool `json:"ap_and_sta_concurrent"`
	// The card's own address, the bits it can change, and the addresses it brings
	// along. Every further network needs one of its own.
	MAC     string   `json:"-"`
	MACMask string   `json:"-"`
	MACs    []string `json:"-"`
}

// maxNetworks: every network sends its name ten times a second on the same
// channel, so more than this only makes all of them slower.
const maxNetworks = 8

// Networks is how many names this card can send at once.
func (c RadioCaps) Networks() int {
	if !c.SupportsAP {
		return 0
	}
	return max(1, min(c.MaxAPInterfaces, maxNetworks))
}

// radarRange: some countries don't ask for a radar check here, but the radars
// are there all the same, and phones only listen on these channels.
func radarRange(mhz int) bool { return mhz > 5250 && mhz < 5730 }

func (c RadioCaps) BeaconableChannels(b Band) []Channel {
	if !c.SupportsAP {
		return nil
	}
	var out []Channel
	for _, ch := range c.Bands[b] {
		if ch.Beaconable() && !radarRange(ch.FreqMHz) {
			out = append(out, ch)
		}
	}
	return out
}

func (c RadioCaps) CanBeacon(b Band) bool { return len(c.BeaconableChannels(b)) > 0 }

// RadioProber is behind an interface because CI runs unprivileged with no radios
type RadioProber interface {
	Radios(ctx context.Context) ([]RadioCaps, error)
	RadioFor(ctx context.Context, phy string) (*RadioCaps, error)
}

type FakeRadioProber struct {
	Caps []RadioCaps
	Err  error
}

func (f *FakeRadioProber) Radios(context.Context) ([]RadioCaps, error) {
	if f.Err != nil {
		return nil, f.Err
	}
	return append([]RadioCaps(nil), f.Caps...), nil
}

func (f *FakeRadioProber) RadioFor(_ context.Context, phy string) (*RadioCaps, error) {
	if f.Err != nil {
		return nil, f.Err
	}
	for i := range f.Caps {
		if f.Caps[i].Phy == phy {
			c := f.Caps[i]
			return &c, nil
		}
	}
	return nil, fmt.Errorf("radio %q not found", phy)
}

// bandForFreq keeps 5.9 and 6 GHz out of the 5 GHz bucket
func bandForFreq(mhz int) Band {
	switch {
	case mhz >= 2400 && mhz < 2500:
		return Band2G
	case mhz >= 4900 && mhz < 5900:
		return Band5G
	case mhz >= 5900:
		return Band6G
	}
	return ""
}

func channelForFreq(mhz int) int {
	switch {
	case mhz == 2484:
		return 14
	case mhz >= 2412 && mhz <= 2472:
		return (mhz - 2407) / 5
	case mhz >= 5955:
		return (mhz - 5950) / 5
	case mhz >= 5000 && mhz < 5900:
		return (mhz - 5000) / 5
	}
	return 0
}

func normalizeRegDomain(code string) string {
	return strings.ToUpper(strings.TrimSpace(code))
}

type iftypeCombos struct {
	maxAP    int
	apAndSTA bool
}

// parseIftypes reads the "Supported interface modes" and the combination blocks
func parseIftypes(out string) (map[int]bool, iftypeCombos) {
	types := map[int]bool{}
	var combos iftypeCombos
	inModes := false

	for _, raw := range strings.Split(out, "\n") {
		line := strings.TrimSpace(raw)
		switch {
		case strings.HasPrefix(line, "Supported interface modes:"):
			inModes = true
		case inModes && strings.HasPrefix(line, "* "):
			switch strings.TrimPrefix(line, "* ") {
			case "AP":
				types[nl80211IftypeAP] = true
			case "managed":
				types[nl80211IftypeStation] = true
			}
		default:
			inModes = false
		}
	}
	for _, c := range combinations(out) {
		ap, sta := c.of("AP"), c.of("managed")
		combos.maxAP = max(combos.maxAP, ap)
		if ap > 0 && sta > 0 && !c.together("AP", "managed") {
			combos.apAndSTA = true
		}
	}
	if combos.maxAP == 0 && types[nl80211IftypeAP] {
		combos.maxAP = 1
	}
	return types, combos
}

// combination is one "valid interface combination": groups of types with how many
// of each group may run at once, and how many in all.
type combination struct {
	groups []comboGroup
	total  int
}

type comboGroup struct {
	types []string
	max   int
}

func (c combination) of(kind string) int {
	for _, g := range c.groups {
		if slices.Contains(g.types, kind) {
			if c.total > 0 {
				return min(g.max, c.total)
			}
			return g.max
		}
	}
	return 0
}

func (c combination) together(a, b string) bool {
	return slices.ContainsFunc(c.groups, func(g comboGroup) bool {
		return slices.Contains(g.types, a) && slices.Contains(g.types, b)
	})
}

var (
	comboGroupShape = regexp.MustCompile(`#\{([^}]*)\}\s*<=\s*(\d+)`)
	comboTotalShape = regexp.MustCompile(`total\s*<=\s*(\d+)`)
)

// combinations reads them all. iw starts each with a star and wraps long ones, so
// the total can be on a line of its own.
func combinations(out string) []combination {
	var texts []string
	open := false
	for _, raw := range strings.Split(out, "\n") {
		line := strings.TrimSpace(raw)
		switch {
		case strings.HasPrefix(line, "* #{"), strings.HasPrefix(line, "#{") && !open:
			texts, open = append(texts, line), true
		case open && (strings.Contains(line, "<=") || strings.Contains(line, "#{")):
			texts[len(texts)-1] += " " + line
		default:
			open = false
		}
	}
	var all []combination
	for _, text := range texts {
		var c combination
		for _, m := range comboGroupShape.FindAllStringSubmatch(text, -1) {
			g := comboGroup{}
			g.max, _ = strconv.Atoi(m[2])
			for _, t := range strings.Split(m[1], ",") {
				g.types = append(g.types, strings.TrimSpace(t))
			}
			c.groups = append(c.groups, g)
		}
		if m := comboTotalShape.FindStringSubmatch(text); m != nil {
			c.total, _ = strconv.Atoi(m[1])
		}
		all = append(all, c)
	}
	return all
}

// parseChannels keeps the three flags that decide whether an AP may transmit.
//
// Two formats in the wild: iw 5.x prints "* 2412 MHz [1]", iw 6.x prints
// "* 2412.0 MHz [1]". Anything that cannot be read as a frequency is skipped
// rather than guessed at.
func parseChannels(out string) []Channel {
	var chans []Channel
	for _, raw := range strings.Split(out, "\n") {
		line := strings.TrimSpace(raw)
		if !strings.HasPrefix(line, "* ") || !strings.Contains(line, "MHz") {
			continue
		}
		mhzField, _, _ := strings.Cut(strings.TrimPrefix(line, "* "), " MHz")
		mhz := parseMHz(mhzField)
		if mhz == 0 {
			continue
		}
		lower := strings.ToLower(line)
		ch := Channel{
			FreqMHz:             mhz,
			NoIR:                strings.Contains(lower, "no ir"),
			Radar:               strings.Contains(lower, "radar detection"),
			DisabledByRegdomain: strings.Contains(lower, "disabled"),
		}
		// iw prints the channel number in brackets. Trust it over arithmetic:
		// it is right about 6 GHz and about anything the bands gain later.
		if n, ok := bracketNumber(line); ok {
			ch.Number = n
		} else {
			ch.Number = channelForFreq(mhz)
		}
		chans = append(chans, ch)
	}
	return chans
}

// parseMHz reads "2412" and "2412.0" alike, truncating any fraction. 0 means
// the field was not a frequency.
func parseMHz(field string) int {
	whole, _, _ := strings.Cut(strings.TrimSpace(field), ".")
	mhz, err := strconv.Atoi(whole)
	if err != nil || mhz <= 0 {
		return 0
	}
	return mhz
}

// bracketNumber pulls the channel number out of "* 2412.0 MHz [1] (20.0 dBm)"
func bracketNumber(line string) (int, bool) {
	_, rest, ok := strings.Cut(line, "[")
	if !ok {
		return 0, false
	}
	inner, _, ok := strings.Cut(rest, "]")
	if !ok {
		return 0, false
	}
	n, err := strconv.Atoi(strings.TrimSpace(inner))
	if err != nil || n <= 0 {
		return 0, false
	}
	return n, true
}
