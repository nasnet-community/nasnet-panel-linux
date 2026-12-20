import i18n from "@/i18n"
import { intlLocale, isFarsi } from "@/i18n/format"
import type { OutboundPool, PoolRun } from "@/lib/api/outbound-pools"

const tr = (key: string, opts?: Record<string, unknown>) => i18n.t(`cores:pools.${key}`, opts ?? {}) as string

/** A count with thousands separators, in Persian digits under Farsi. */
export const num = (n: number) => n.toLocaleString(isFarsi() ? intlLocale() : undefined)

export type PoolTone = "live" | "good" | "error" | "muted"

export function poolStatus(pool: OutboundPool): { label: string, tone: PoolTone } {
    if (pool.active_run_id) return { label: pool.last_run?.state === "applying" ? tr("status.publishing") : pool.last_run?.state === "fetching" ? tr("status.fetching") : pool.last_run?.state === "cancelling" ? tr("status.cancelling") : tr("status.scanning"), tone: "live" }
    if (pool.last_run?.state === "cancelled") return { label: tr("status.cancelled"), tone: "muted" }
    if (pool.last_run?.error) return { label: tr("status.needsAttention"), tone: "error" }
    if (!pool.enabled) return { label: tr("status.paused"), tone: "muted" }
    if (pool.active_count) return { label: tr("status.ready"), tone: "good" }
    if (pool.last_run) return { label: tr("status.onFallback"), tone: "error" }
    return { label: tr("status.awaiting"), tone: "muted" }
}
export function intervalLabel(seconds: number) {
    if (seconds % 86400 === 0) return tr("unit.d", { n: seconds / 86400 })
    if (seconds % 3600 === 0) return tr("unit.h", { n: seconds / 3600 })
    return tr("unit.m", { n: Math.round(seconds / 60) })
}
export function relativeTime(value?: string | null, now = Date.now()) {
    if (!value) return tr("time.notYet")
    const delta = new Date(value).getTime() - now
    const minutes = Math.max(1, Math.round(Math.abs(delta) / 60000))
    const text = minutes >= 1440 ? tr("unit.d", { n: Math.floor(minutes / 1440) }) : minutes >= 60 ? tr("unit.h", { n: Math.floor(minutes / 60) }) : tr("unit.m", { n: minutes })
    if (Math.abs(delta) < 60000) return delta > 0 ? tr("time.soon") : tr("time.justNow")
    return delta > 0 ? tr("time.in", { text }) : tr("time.ago", { text })
}
export function sourceHost(url?: string) {
    try { return url ? new URL(url).hostname : tr("pastedConfigList") } catch { return tr("subscription") }
}
export const fullDate = (value?: string | null) => value ? new Date(value).toLocaleString(isFarsi() ? intlLocale() : undefined) : tr("never")

/** Wall time of a run: "42s", "6m 34s", "1h 3m". Empty while it has no end. */
export function runDuration(run: Pick<PoolRun, "started_at" | "finished_at">) {
    if (!run.finished_at) return ""
    const seconds = Math.max(0, Math.round((new Date(run.finished_at).getTime() - new Date(run.started_at).getTime()) / 1000))
    if (seconds < 60) return tr("unit.s", { n: seconds })
    if (seconds < 3600) return tr("unit.ms", { m: Math.floor(seconds / 60), s: seconds % 60 })
    return tr("unit.hm", { h: Math.floor(seconds / 3600), m: Math.floor((seconds % 3600) / 60) })
}

/** One line for a run error; the full text stays behind a disclosure. */
export function errorHeadline(error: string) {
    if (error.includes("updated agent")) return tr("errors.agentUpdate")
    if (error.includes("config validation failed")) return tr("errors.xrayRejected")
    const head = error.split(": ")[0].trim()
    const line = head.length > 80 ? `${head.slice(0, 77)}…` : head
    return line.charAt(0).toUpperCase() + line.slice(1)
}

export type RunOutcome = "running" | "failed" | "cancelled" | "empty" | "healthy"
export function runOutcome(run: PoolRun): RunOutcome {
    if (["fetching", "scanning", "applying", "cancelling", "queued"].includes(run.state)) return "running"
    if (run.state === "cancelled") return "cancelled"
    if (run.error) return "failed"
    return run.healthy > 0 ? "healthy" : "empty"
}

/**
 * Members the last scan did not pass but the pool kept, because they have not
 * yet failed failure_threshold scans in a row. Zero when every member passed.
 */
export function retainedMembers(pool: OutboundPool) {
    const run = pool.last_run
    if (!run || pool.active_run_id || run.error || run.state === "cancelled") return 0
    return Math.max(0, pool.active_count - run.healthy)
}
