import type { Node, NodeDigest, NodeStats } from "@/lib/types"
import { formatBytes, formatSpeed } from "@/lib/utils"
import { isLiveReading } from "@/components/node/overview/overview-helpers"
import { isLocalNode } from "@/lib/node-kind"
import i18n from "@/i18n"
import { intlLocale, isFarsi } from "@/i18n/format"

// What the Nodes list knows about one node, merged from the node row, its
// live (or last known) stats and the panel's digest. Pure: no hooks, no JSX.

export type NodeStatus = "online" | "down" | "maintenance" | "pending"

export type IssueTone = "crit" | "warn" | "info"
export type IssueKind = "xray" | "memory" | "disk" | "cpu" | "drift" | "agent"

export interface NodeIssue {
    kind: IssueKind
    tone: IssueTone
    text: string
    hint?: string
}

export interface NodeView {
    node: Node
    status: NodeStatus
    /** Live readings for an online node, the last known ones otherwise. */
    stats?: NodeStats
    digest?: NodeDigest
    /** The built-in node: this router, no agent. */
    local: boolean
    /** Online, but the newest reading is older than the live window. */
    stale: boolean
    issues: NodeIssue[]
    /** 0 down, 1 never connected, 2 needs a look, 3 healthy, 4 maintenance. */
    group: number
    agentDue: boolean
}

/** The node Overview tab's warning and critical levels. */
export const THRESHOLDS = {
    cpu: [85, 95],
    memory: [90, 97],
    disk: [85, 95],
} as const

export type Tone = "" | "warn" | "crit"

export function usageTone(kind: keyof typeof THRESHOLDS, pct: number | undefined): Tone {
    if (pct === undefined) return ""
    const [warn, crit] = THRESHOLDS[kind]
    return pct >= crit ? "crit" : pct >= warn ? "warn" : ""
}

/** CPU must stay past its warning level this long before it counts. */
const CPU_HOT_MINUTES = 5

export function isPending(node: Node): boolean {
    return !node.is_online && new Date(node.last_check).getFullYear() < 2000
}

export function statusOf(node: Node): NodeStatus {
    if (node.maintenance_mode) return "maintenance"
    if (isPending(node)) return "pending"
    return node.is_online ? "online" : "down"
}

function issuesOf(node: Node, stats: NodeStats | undefined, digest: NodeDigest | undefined, agentDue: boolean): NodeIssue[] {
    const out: NodeIssue[] = []
    if (!node.is_online || node.maintenance_mode) return out
    if (node.xray_stopped || stats?.xray_status === "stopped") {
        out.push({ kind: "xray", tone: "crit", text: i18n.t("nodes:facts.xrayDown"), hint: i18n.t("nodes:facts.xrayDownHint") })
    }
    const mem = usageTone("memory", stats?.memory_percent)
    if (mem) out.push({ kind: "memory", tone: mem, text: i18n.t("nodes:facts.memory", { pct: Math.round(stats!.memory_percent) }) })
    const disk = usageTone("disk", stats?.disk_percent)
    if (disk) out.push({ kind: "disk", tone: disk, text: i18n.t("nodes:facts.disk", { pct: Math.round(stats!.disk_percent) }) })
    // The run is up to a couple of minutes old; the live reading must agree.
    const hot = hotMinutes(digest?.cpu_recent)
    const cpuNow = stats?.cpu_percent ?? digest?.cpu_recent[digest.cpu_recent.length - 1] ?? 0
    if (hot >= CPU_HOT_MINUTES && cpuNow >= THRESHOLDS.cpu[0]) {
        const now = cpuNow
        out.push({ kind: "cpu", tone: "warn", text: i18n.t(hot >= 10 ? "nodes:facts.cpuLong" : "nodes:facts.cpu", { pct: Math.round(now), minutes: hot }) })
    }
    if (digest?.config_state === "drifted") {
        out.push({ kind: "drift", tone: "warn", text: i18n.t("nodes:facts.drift"), hint: i18n.t("nodes:facts.driftHint") })
    }
    if (agentDue) out.push({ kind: "agent", tone: "info", text: i18n.t("nodes:facts.agentDue") })
    return out
}

/** Minutes, counted back from the newest, that CPU stayed past its warning level. */
function hotMinutes(recent: number[] | undefined): number {
    if (!recent?.length) return 0
    let n = 0
    for (let i = recent.length - 1; i >= 0 && recent[i] >= THRESHOLDS.cpu[0]; i--) n++
    return n
}

export const problemsOf = (v: NodeView) => v.issues.filter((i) => i.tone !== "info")

export function worstTone(v: NodeView): Tone {
    const p = problemsOf(v)
    return p.some((i) => i.tone === "crit") ? "crit" : p.length ? "warn" : ""
}

export function buildView(node: Node, live: NodeStats | undefined, digest: NodeDigest | undefined, agentDue: boolean, now: number): NodeView {
    const status = statusOf(node)
    const stats = node.is_online ? live : (digest?.last ?? live)
    const issues = issuesOf(node, stats, digest, agentDue)
    const problems = issues.some((i) => i.tone !== "info")
    const group = status === "down" ? 0 : status === "pending" ? 1 : status === "maintenance" ? 4 : problems ? 2 : 3
    return {
        node,
        status,
        stats,
        digest,
        local: isLocalNode(node),
        stale: status === "online" && !!stats && !isLiveReading(stats, now),
        issues,
        group,
        agentDue,
    }
}

/** Users online now. */
export function usersOnline(v: NodeView): number | undefined {
    return v.stats ? v.stats.online_users ?? 0 : undefined
}

/** Out of how many active accounts. */
export function usersOf(v: NodeView): number | undefined {
    return v.stats?.active_accounts
}

/** The current down and up rate, bytes/s. */
export function speedOf(v: NodeView): { down: number; up: number } | undefined {
    return v.stats ? { down: v.stats.down_speed ?? 0, up: v.stats.up_speed ?? 0 } : undefined
}

export function agentVersionOf(v: NodeView): string {
    return v.stats?.agent_version || v.node.agent_version || ""
}

// ─── Order ──────────────────────────────────────────────────────────

export type SortKey = "status" | "name" | "users" | "today" | "now" | "cpu" | "memory" | "disk" | "uptime" | "agent"
export type SortDir = "asc" | "desc"
export interface Sort { key: SortKey; dir: SortDir }

export const DEFAULT_SORT: Sort = { key: "status", dir: "asc" }

/** Names sort up; numbers start with the biggest. */
export const firstDir = (key: SortKey): SortDir => (key === "status" || key === "name" || key === "agent" ? "asc" : "desc")

const byName = (a: NodeView, b: NodeView) => a.node.name.localeCompare(b.node.name)

function sortValue(v: NodeView, key: SortKey): number | string {
    switch (key) {
        case "users": return usersOnline(v) ?? -1
        case "today": return v.digest ? v.digest.today.uplink + v.digest.today.downlink : -1
        case "now": {
            const sp = v.status === "online" ? speedOf(v) : undefined
            return sp ? sp.up + sp.down : -1
        }
        case "cpu": return v.stats?.cpu_percent ?? -1
        case "memory": return v.stats?.memory_percent ?? -1
        case "disk": return v.stats?.disk_percent ?? -1
        case "uptime": return v.digest?.uptime.days.length ? v.digest.uptime.pct : -1
        case "agent": return agentVersionOf(v)
        default: return v.node.name.toLowerCase()
    }
}

/** Problems first, then this router, then by name: a card moves only when its group changes. */
export function orderViews(views: NodeView[], sort: Sort = DEFAULT_SORT): NodeView[] {
    const out = [...views]
    if (sort.key === "status") {
        out.sort((a, b) => (a.group - b.group) * (sort.dir === "asc" ? 1 : -1) || Number(b.local) - Number(a.local) || byName(a, b))
        return out
    }
    const sign = sort.dir === "asc" ? 1 : -1
    out.sort((a, b) => {
        const x = sortValue(a, sort.key), y = sortValue(b, sort.key)
        const c = typeof x === "string" ? x.localeCompare(String(y), undefined, { numeric: true }) : x - (y as number)
        return c * sign || byName(a, b)
    })
    return out
}

// ─── Formatting ─────────────────────────────────────────────────────

/** "2d 19h", "4h", "33m". */
export function shortDuration(ms: number): string {
    const m = Math.max(0, Math.floor(ms / 60000))
    if (m < 60) return i18n.t("nodes:duration.m", { m })
    const h = Math.floor(m / 60)
    if (h < 24) return m % 60 ? i18n.t("nodes:duration.hm", { h, m: m % 60 }) : i18n.t("nodes:duration.h", { h })
    const d = Math.floor(h / 24)
    return h % 24 ? i18n.t("nodes:duration.dh", { d, h: h % 24 }) : i18n.t("nodes:duration.d", { d })
}

export function clockTime(t: number | string): string {
    return new Date(t).toLocaleTimeString(isFarsi() ? intlLocale() : "en-GB", { hour: "2-digit", minute: "2-digit" })
}

/** "47.7 GB" → ["47.7", "GB"]; three digits at most, so "534 KB/s", not "534.4". */
export function splitBytes(bytes: number, rate = false): [string, string] {
    const s = rate ? formatSpeed(bytes) : formatBytes(bytes, 1)
    const i = s.indexOf(" ")
    if (i < 0) return [s, ""]
    const n = parseFloat(s)
    return [n >= 100 ? String(Math.round(n)) : s.slice(0, i), s.slice(i + 1)]
}

/** "↓41.4 ↑6.4 GB", or "↓1 GB ↑287 MB" when the units differ. */
export function downUp(down: number, up: number, rate = false): string {
    const [dv, du] = splitBytes(down, rate)
    const [uv, uu] = splitBytes(up, rate)
    return du === uu ? `↓${dv} ↑${uv} ${du}` : `↓${dv} ${du} ↑${uv} ${uu}`
}

export function uptimeText(pct: number): string {
    if (pct >= 99.995) return "100%"
    return pct >= 99.9 ? `${pct.toFixed(2)}%` : `${pct.toFixed(1)}%`
}

export const outagesText = (n: number) => i18n.t("nodes:facts.outages", { count: n })
