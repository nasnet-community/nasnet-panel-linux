// SPDX-License-Identifier: AGPL-3.0-or-later

package sitefinder

import (
	_ "embed"
	"fmt"
	"math/rand/v2"
	"net/netip"
	"slices"
	"strings"
	"sync"
)

// Both lists are hand-picked; how is in each file's head.
var (
	//go:embed iran_ranges.txt
	rangesText string
	//go:embed iran_sites.txt
	sitesText string
)

// Tiers of Ranges, in the order they are tried.
const (
	TierSites   = "sites"   // a scan finds real sites' names there
	TierServers = "servers" // mostly the hosts' own server names
)

// Range is one hosting range.
type Range struct {
	Prefix   netip.Prefix
	Tier     string
	Provider string
}

var ranges = sync.OnceValue(func() []Range {
	var out []Range
	for _, l := range lines(rangesText) {
		f := strings.Fields(l.text)
		if len(f) < 2 {
			panic(fmt.Sprintf("sitefinder: iran_ranges.txt line %d: %q", l.n+1, l.text))
		}
		p, err := netip.ParsePrefix(f[0])
		if err != nil || p != p.Masked() || !p.Addr().Is4() || p.Bits() < 24 || (f[1] != TierSites && f[1] != TierServers) {
			panic(fmt.Sprintf("sitefinder: iran_ranges.txt line %d: %q", l.n+1, l.text))
		}
		r := Range{Prefix: p, Tier: f[1]}
		if len(f) > 2 {
			r.Provider = f[2]
		}
		out = append(out, r)
	}
	return out
})

var sites = sync.OnceValue(func() []string {
	var out []string
	for _, l := range lines(sitesText) {
		if strings.ContainsAny(l.text, " \t:/") || !strings.Contains(l.text, ".") {
			panic(fmt.Sprintf("sitefinder: iran_sites.txt line %d: %q", l.n+1, l.text))
		}
		out = append(out, l.text+":443")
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

// Ranges is the hosting ranges in the order of the file. A copy.
func Ranges() []Range { return slices.Clone(ranges()) }

// Sites is the well-known sites, host:443, in the order of the file. A copy.
func Sites() []string { return slices.Clone(sites()) }

// Sample is MaxSites of Sites, shuffled so that servers spread over the list.
func Sample(rnd *rand.Rand) []string {
	list := Sites()
	shuffle(rnd, list)
	return list[:min(len(list), MaxSites)]
}

// Order puts every "sites" range before every "servers" range. Each search
// shuffles anew, or all servers would land in the same one.
func Order(list []Range, rnd *rand.Rand) []Range {
	var sites, servers []Range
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

func shuffle[T any](rnd *rand.Rand, s []T) {
	swap := func(i, j int) { s[i], s[j] = s[j], s[i] }
	if rnd == nil {
		rand.Shuffle(len(s), swap)
		return
	}
	rnd.Shuffle(len(s), swap)
}
