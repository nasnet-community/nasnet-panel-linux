// SPDX-License-Identifier: AGPL-3.0-or-later

package agentops

import (
	_ "embed"
	"fmt"
	"math/rand/v2"
	"net/netip"
	"slices"
	"strings"
	"sync"

	"github.com/nasnet-community/nasnet-panel-linux/internal/remotenodes/model"
)

// The lists a node falls back on when nothing next to it will do as a
// Reality target. Both are hand-picked; how is in each file's head.
var (
	//go:embed iran_ranges.txt
	iranRangesText string
	//go:embed iran_sites.txt
	iranSitesText string
)

// Tiers of IranRanges, in the order they are tried.
const (
	TierSites   = "sites"   // a scan finds real sites' names there
	TierServers = "servers" // mostly the hosts' own server names
)

// IranRange is one range of IranRanges.
type IranRange struct {
	Prefix   netip.Prefix
	Tier     string
	Provider string
}

var iranRanges = sync.OnceValue(func() []IranRange {
	var out []IranRange
	for _, l := range lines(iranRangesText) {
		n, line := l.n, l.text
		f := strings.Fields(line)
		if len(f) < 2 {
			panic(fmt.Sprintf("agentops: iran_ranges.txt line %d: %q", n+1, line))
		}
		p, err := netip.ParsePrefix(f[0])
		if err != nil || p != p.Masked() || !p.Addr().Is4() || p.Bits() < 24 || (f[1] != TierSites && f[1] != TierServers) {
			panic(fmt.Sprintf("agentops: iran_ranges.txt line %d: %q", n+1, line))
		}
		r := IranRange{Prefix: p, Tier: f[1]}
		if len(f) > 2 {
			r.Provider = f[2]
		}
		out = append(out, r)
	}
	return out
})

var iranSites = sync.OnceValue(func() []string {
	var out []string
	for _, l := range lines(iranSitesText) {
		n, line := l.n, l.text
		host, _, err := parseTarget(line)
		if err != nil || strings.ContainsAny(line, " \t:") {
			panic(fmt.Sprintf("agentops: iran_sites.txt line %d: %q", n+1, line))
		}
		out = append(out, host+":443")
	}
	return out
})

type line struct {
	n    int // zero-based, for the message about a bad one
	text string
}

// lines is the lines of an embedded list that say something, in order.
func lines(text string) []line {
	var out []line
	for n, l := range strings.Split(text, "\n") {
		if l = strings.TrimSpace(l); l != "" && l[0] != '#' {
			out = append(out, line{n, l})
		}
	}
	return out
}

// IranRanges is the ranges in the order of the file. A copy.
func IranRanges() []IranRange { return slices.Clone(iranRanges()) }

// IranSites is the sites, host:443, in the order of the file. A copy.
func IranSites() []string { return slices.Clone(iranSites()) }

// rangeOrder is the ranges a search tries, in order: every "sites" range,
// shuffled, then every "servers" range, shuffled. Each search shuffles anew,
// so that nodes spread over the ranges instead of all landing in one.
func rangeOrder(list []IranRange, rnd *rand.Rand) []IranRange {
	var sites, servers []IranRange
	for _, r := range list {
		if r.Tier == TierSites {
			sites = append(sites, r)
		} else {
			servers = append(servers, r)
		}
	}
	shuffle(rnd, sites)
	shuffle(rnd, servers)
	return append(sites, servers...)
}

// LegacyTargets are the foreign sites releases before the finder chose from
// when no target was given. A node on one of them gets a new target found
// for it.
func LegacyTargets() []string { return model.LegacyTargets() }

// IsLegacyTarget is whether a target is one of LegacyTargets.
func IsLegacyTarget(target string) bool { return model.IsLegacyTarget(target) }

func shuffle[T any](rnd *rand.Rand, s []T) {
	if rnd == nil {
		rand.Shuffle(len(s), func(i, j int) { s[i], s[j] = s[j], s[i] })
		return
	}
	rnd.Shuffle(len(s), func(i, j int) { s[i], s[j] = s[j], s[i] })
}
