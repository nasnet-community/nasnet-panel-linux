import type { PoolStrategy, TunnelStatus, VPNProfile } from "@/lib/types/network"
import type { TunnelHealth } from "@/lib/types/health"
import i18n from "@/i18n"

/** handshakeLabel turns the only liveness signal WireGuard offers into words.
 *  There is no link state to read: the interface is up whether or not anyone
 *  is on the other end. */
export function handshakeLabel(status: { handshake_age_seconds: number | null }): string {
    if (status.handshake_age_seconds === null) return i18n.t("lib:vpn.handshake.none")
    const s = status.handshake_age_seconds
    if (s < 60) return i18n.t("lib:vpn.handshake.justNow")
    if (s < 3600) return i18n.t("lib:vpn.handshake.minutes", { n: Math.floor(s / 60) })
    return i18n.t("lib:vpn.handshake.hours", { n: Math.floor(s / 3600) })
}

/** The table's compact form of the same signal. */
export function handshakeShort(age: number | null): string {
    if (age === null) return i18n.t("lib:vpn.never")
    if (age < 60) return i18n.t("lib:utils.justNow")
    if (age < 3600) return i18n.t("lib:utils.minutesAgo", { n: Math.floor(age / 60) })
    return i18n.t("lib:utils.hoursAgo", { n: Math.floor(age / 3600) })
}

export function formatBytes(n: number): string {
    if (n < 1024) return `${n} B`
    const units = ["KB", "MB", "GB", "TB"]
    let v = n / 1024
    let i = 0
    while (v >= 1024 && i < units.length - 1) {
        v /= 1024
        i++
    }
    return `${v < 10 ? v.toFixed(1) : Math.round(v)} ${units[i]}`
}

/** detectFormat tells the two accepted forms apart. They cannot be confused, so
 *  the operator never has to say which one they pasted. */
export function detectFormat(raw: string): "uri" | "conf" | "" {
    const t = raw.trim().toLowerCase()
    if (t.startsWith("wireguard://") || t.startsWith("wg://")) return "uri"
    if (t.includes("[interface]")) return "conf"
    return ""
}

/** The three ways to use a pool. Only the selected blurb is shown. */
export const POOL_STRATEGIES: { value: PoolStrategy; label: string; blurb: string }[] = [
    {
        value: "spread",
        get label() { return i18n.t("lib:vpn.strategy.spread.label") },
        get blurb() { return i18n.t("lib:vpn.strategy.spread.blurb") },
    },
    {
        value: "order",
        get label() { return i18n.t("lib:vpn.strategy.order.label") },
        get blurb() { return i18n.t("lib:vpn.strategy.order.blurb") },
    },
    {
        value: "fastest",
        get label() { return i18n.t("lib:vpn.strategy.fastest.label") },
        get blurb() { return i18n.t("lib:vpn.strategy.fastest.blurb") },
    },
]

export function strategyLabel(s: PoolStrategy): string {
    return POOL_STRATEGIES.find((x) => x.value === s)?.label ?? s
}

/** What one VPN is doing, in one word. The old table said this twice. */
export type PoolRowState = "carrying" | "next-up" | "standby" | "not-answering" | "checking" | "off"

export interface PoolRowCondition {
    state: PoolRowState
    /** Slow or lossy but still carrying. A tone, not a state. */
    degraded: boolean
}

export function poolRowCondition(
    profile: VPNProfile,
    status: TunnelStatus | undefined,
    health: TunnelHealth | undefined,
    nextUp: boolean,
): PoolRowCondition {
    if (!profile.enabled) return { state: "off", degraded: false }
    const degraded = health?.degraded ?? false
    if (health?.verdict === "no-internet") return { state: "not-answering", degraded }
    // No verdict yet: the damper is warming up.
    if (!health || health.verdict === "") return { state: "checking", degraded }
    if (status?.in_pool) return { state: "carrying", degraded }
    if (nextUp) return { state: "next-up", degraded }
    return { state: "standby", degraded }
}

export const POOL_STATE_LABEL: Record<PoolRowState, string> = {
    get "carrying"() { return i18n.t("lib:vpn.poolState.carrying") },
    get "next-up"() { return i18n.t("lib:vpn.poolState.nextUp") },
    get "standby"() { return i18n.t("lib:vpn.poolState.standby") },
    get "not-answering"() { return i18n.t("lib:vpn.poolState.notAnswering") },
    get "checking"() { return i18n.t("lib:vpn.poolState.checking") },
    get "off"() { return i18n.t("lib:vpn.poolState.off") },
}
