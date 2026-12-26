// Package system is the privileged edge
// netlink, the networkd config dir, the nft table and sysctl..
package system

import (
	"context"
	"net/netip"
	"slices"
)

// Rule is one routing policy rule. Zero FwMask -> no mark match
type Rule struct {
	Pref    int
	FwMark  uint32
	FwMask  uint32
	OifName string
	Table   int
	// Blackhole terminates a group (so traffic won't leak to any other uplink)
	Blackhole bool
	// SuppressPrefixLen mirrors suppress_prefixlength.
	SuppressPrefixLen int
	SuppressSet       bool
}

// Equal compares the whole spec. Pref alone is not identity — the pin rules and
// the group rules differ only in mark and action.
func (r Rule) Equal(o Rule) bool {
	return r.Pref == o.Pref && r.FwMark == o.FwMark && r.FwMask == o.FwMask &&
		r.OifName == o.OifName && r.Table == o.Table && r.Blackhole == o.Blackhole &&
		r.SuppressPrefixLen == o.SuppressPrefixLen && r.SuppressSet == o.SuppressSet
}

// Nexthop is one leg of a multipath route. Device-only, because WireGuard
// links are point-to-point and have no gateway address.
type Nexthop struct {
	OifName string
	Weight  int
}

// Route is one route in one table. Dest "default" -> 0.0.0.0/0.
type Route struct {
	OnLink  bool // the gateway is directly reachable even outside the address prefix
	Table   int
	Dest    string
	Gateway string
	OifName string
	Scope   string // "" | "link"
	Metric  int
	// Nexthops non-empty makes this multipath; Gateway/OifName are ignored then.
	Nexthops []Nexthop
}

func (r Route) NexthopsEqual(o Route) bool {
	if len(r.Nexthops) != len(o.Nexthops) {
		return false
	}
	for i := range r.Nexthops {
		if r.Nexthops[i] != o.Nexthops[i] {
			return false
		}
	}
	return true
}

// Addr is one address on one interface, in CIDR form.
type Addr struct {
	IfName string
	CIDR   string
}

// HasAddr looks for one address on a link, or on any link when ifName is "".
func HasAddr(addrs []Addr, ifName, cidr string) bool {
	want, wantErr := netip.ParsePrefix(cidr)
	return slices.ContainsFunc(addrs, func(a Addr) bool {
		if ifName != "" && a.IfName != ifName {
			return false
		}
		got, err := netip.ParsePrefix(a.CIDR)
		return a.CIDR == cidr || (err == nil && wantErr == nil && got == want)
	})
}

// Backend is every privileged kernel operation this feature needs
type Backend interface {
	Links(ctx context.Context) ([]string, error)
	// LinkDel removes a virtual link. Deleting an absent one is a no-op.
	LinkDel(ctx context.Context, name string) error
	// BridgeUp makes the bridge if it isn't there, with this address and no other.
	BridgeUp(ctx context.Context, name, cidr string) error
	Addrs(ctx context.Context) ([]Addr, error)

	RuleList(ctx context.Context) ([]Rule, error)
	// RuleAdd is idempotent: adding an existing rule is a no-op.
	RuleAdd(ctx context.Context, r Rule) error
	// RuleDel is idempotent: deleting an absent rule is a no-op.
	RuleDel(ctx context.Context, r Rule) error

	RouteList(ctx context.Context, table int) ([]Route, error)
	// RouteReplace overwrites the route for (Table, Dest).
	RouteReplace(ctx context.Context, r Route) error
	RouteDel(ctx context.Context, r Route) error
	// RouteGet asks the kernel where dst would go with this fwmark — the same
	// decision a real packet gets, rules and all.
	RouteGet(ctx context.Context, dst string, mark uint32) (*Route, error)

	SysctlSet(ctx context.Context, key, value string) error
	SysctlGet(ctx context.Context, key string) (string, error)
}
