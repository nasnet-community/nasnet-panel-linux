import type { UseQueryResult } from "@tanstack/react-query"
import type { SubscriptionCounts } from "@/lib/api/subscriptions"
import type { BlockedDomainSummary, Node } from "@/lib/types"
import type { OverviewServer, ServerOverview } from "@/lib/types/setup"
import { condition, isRunning } from "./names"

type Asked<T> = Pick<UseQueryResult<T>, "data" | "errorUpdateCount">

/** Stays true while it is asked again, so the words don't come and go with every try. */
export const failed = (q: Asked<unknown>) => q.data === undefined && q.errorUpdateCount > 0

export interface PeopleTotals {
    all: number
    /** Still in, but not for long. */
    near: number
    ended: number
    usedUp: number
    paused: number
    cancelled: number
    everybodyIn: boolean
}

export function peopleTotals(people: ServerOverview["people"], counts: SubscriptionCounts): PeopleTotals {
    // the two answers can be some seconds apart
    const all = Math.max(counts.all, people.total)
    return {
        all,
        near: nearLimit(people.attention).length,
        ended: counts.expired,
        usedUp: counts.traffic_exhausted,
        paused: counts.paused,
        cancelled: counts.cancelled,
        everybodyIn: all === people.total,
    }
}

export const nearLimit = (people: ServerOverview["people"]["attention"]) => people.filter((p) => p.kind === "ending" || p.kind === "data")

// Below this it is only connections being kept alive.
const HARDLY = 100_000

/** What all servers carry now, and the one with the most of it. */
export function busiest(servers: OverviewServer[]): { bps: number; name?: string } {
    const running = servers.filter((s) => isRunning(condition(s)))
    const now = (s: OverviewServer) => s.rx_bps + s.tx_bps
    const bps = running.reduce((a, s) => a + now(s), 0)
    if (bps < HARDLY) return { bps }
    return { bps, name: running.reduce((a, s) => (now(s) > now(a) ? s : a)).name }
}

/** Those in trouble and those with the most traffic this month. By the month, or rows would come and go every few seconds. */
export function shownServers(servers: OverviewServer[], most: number): OverviewServer[] {
    if (servers.length <= most) return servers
    const trouble = (s: OverviewServer) => ["offline", "problem"].includes(condition(s) ?? "")
    const first = [...servers].sort((a, b) => Number(trouble(b)) - Number(trouble(a)) || b.month - a.month).slice(0, most)
    return servers.filter((s) => first.includes(s))
}

export type BlockedState = "loading" | "error" | "list" | "off" | "none"

/** An empty list means nothing was blocked only if somebody was counting. */
export function blockedState(blocked: Asked<BlockedDomainSummary>, nodes: Asked<Node[]>): BlockedState {
    if (blocked.data?.domains.length) return "list"
    if (failed(blocked) || failed(nodes)) return "error"
    if (!blocked.data || !nodes.data) return "loading"
    return nodes.data.some((n) => n.enable_access_log) ? "none" : "off"
}
