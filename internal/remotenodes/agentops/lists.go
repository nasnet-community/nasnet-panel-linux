// SPDX-License-Identifier: AGPL-3.0-or-later

package agentops

import (
	"github.com/nasnet-community/nasnet-panel-linux/internal/remotenodes/model"
	"github.com/nasnet-community/nasnet-panel-linux/internal/sitefinder"
)

// The lists are internal/sitefinder's, which the panel uses too.

// Tiers of IranRanges, in the order they are tried.
const (
	TierSites   = sitefinder.TierSites
	TierServers = sitefinder.TierServers
)

// IranRange is one range of IranRanges.
type IranRange = sitefinder.Range

// IranRanges is the ranges in the order of the file. A copy.
func IranRanges() []IranRange { return sitefinder.Ranges() }

// IranSites is the sites, host:443, in the order of the file. A copy.
func IranSites() []string { return sitefinder.Sites() }

// LegacyTargets are the foreign sites releases before the finder chose from
// when no target was given. A node on one of them gets a new target found
// for it.
func LegacyTargets() []string { return model.LegacyTargets() }

// IsLegacyTarget is whether a target is one of LegacyTargets.
func IsLegacyTarget(target string) bool { return model.IsLegacyTarget(target) }
