// SPDX-License-Identifier: AGPL-3.0-or-later

package realityscan

import (
	"slices"

	"github.com/nasnet-community/nasnet-panel-linux/pkg/sitename"
)

func sortStable[T any](s []T, key func(T) int) {
	slices.SortStableFunc(s, func(a, b T) int { return key(a) - key(b) })
}

func nameClass(n string) int { return sitename.Class(n) }
