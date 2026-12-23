import type { RouterHealth, TunnelHealth } from "@/lib/types/health"
import type { NetworkOverview, OverviewVPN } from "@/lib/types/setup"
import type { TunnelStatus, VPNPoolStatus, VPNProfile } from "@/lib/types/network"

/** One VPN with everything the page knows about it. */
export interface VpnRow {
    profile: VPNProfile
    state: OverviewVPN["state"]
    seen?: OverviewVPN
    tunnel?: TunnelStatus
    health?: TunnelHealth
}

export const isNasNet = (p: Pick<VPNProfile, "source">) => p.source === "nasnet"

/** The ones that are on, in the order they are used, then the rest. */
export function vpnRows(
    profiles: VPNProfile[],
    { overview, status, health }: { overview?: NetworkOverview; status?: VPNPoolStatus; health?: RouterHealth },
): VpnRow[] {
    const last = (p: VPNProfile) => (p.enabled ? 0 : isNasNet(p) ? 1 : 2)
    return [...profiles]
        .sort((a, b) => last(a) - last(b) || (a.enabled ? a.priority - b.priority : 0) || a.id - b.id)
        .map((profile) => {
            const seen = overview?.vpns.find((v) => v.id === profile.id)
            // the overview can be a moment behind the switch
            const state = !profile.enabled ? "off" : seen && seen.state !== "off" ? seen.state : "connecting"
            return {
                profile,
                state,
                seen,
                tunnel: status?.tunnels.find((x) => x.profile_id === profile.id),
                health: health?.vpn?.tunnels.find((x) => x.profile_id === profile.id),
            }
        })
}

const RANK: Record<VpnRow["state"], number> = { in_use: 0, connecting: 1, down: 2, spare: 3, off: 4 }

/** The one the page talks about: what is in use, or what should be. */
export function mainRow(rows: VpnRow[]): VpnRow | undefined {
    return rows.filter((r) => r.profile.enabled).sort((a, b) => RANK[a.state] - RANK[b.state])[0]
}

/** The address a VPN really talks to. NasNet VPN changes it by itself. */
export const serverOf = ({ profile, seen }: VpnRow) => seen?.server || profile.server || profile.config?.peer?.endpoint || ""
