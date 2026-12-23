import i18n from "@/i18n"
import type { HistoryHour, HistorySpan, OverviewPath, PathId } from "@/lib/types/setup"
import type { NodeOutage } from "@/lib/types"
import { clock, day, daysUntil, duration, midnight } from "./format"

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

/** A stretch of a lane, in shares of its width. */
export type Stretch = [from: number, to: number]

export interface Cut {
    from: number
    to: number
    /** Still going on. */
    open?: boolean
    /** On purpose, so no alarm. */
    planned?: boolean
    label: string
    /** For phones. */
    short: string
}

export interface LaneData {
    runs: Stretch[]
    cuts: Cut[]
    /** Which of them have room for their words. */
    labelled: Cut[]
    /** In place of those words, or when there was nothing. */
    say?: string
    /** All of it for screen readers. */
    spoken: string
}

const t = (key: string, options: Record<string, unknown> = {}) => i18n.t(`dashboard:lane.${key}`, options)

function brief(ms: number): string {
    if (ms < HOUR) return t("brief.m", { n: String(Math.max(1, Math.round(ms / MINUTE))) })
    return ms < 2 * DAY ? t("brief.h", { n: String(Math.round(ms / HOUR)) }) : t("brief.d", { n: String(Math.floor(ms / DAY)) })
}

/** What the lane says under itself. Words that would run into each other become one sentence. */
function withWords(runs: Stretch[], cuts: Cut[], total: (bad: Cut[]) => string, times: (planned: number) => string): LaneData {
    const bad = cuts.filter((c) => !c.planned)
    const apart = cuts.length < 2 || (cuts.length === 2 && cuts[1].from - cuts[0].from >= 0.45)
    const labelled = apart ? cuts : bad.length === 1 ? bad : []
    let say: string | undefined
    if (!cuts.length) say = t(runs.length ? "none" : "nothing")
    else if (!labelled.length) say = bad.length ? total(bad) : times(cuts.length)
    return { runs, cuts, labelled, say, spoken: cuts.length ? cuts.map((c) => c.label).join(". ") : say! }
}

// ── Today, by path ───────────────────────────────────────────────────────

/** Bytes by hour of the day for both paths. */
export function byHour(hours: HistoryHour[], now: number): Record<PathId, number[]> {
    const start = midnight(now)
    const out = { domestic: Array<number>(24).fill(0), foreign: Array<number>(24).fill(0) }
    for (const h of hours) {
        // The panel's hours start at half past where the clocks are half an hour apart.
        const slot = Math.floor((Date.parse(h.at) + HOUR / 2 - start) / HOUR)
        if (slot < 0 || slot > 23) continue
        out.domestic[slot] += h.domestic_rx + h.domestic_tx
        out.foreign[slot] += h.foreign_rx + h.foreign_tx
    }
    return out
}

const BROKEN = ["blocked", "down"]

/** Neighbours of the same kind as one: a path that went from down to blocked had one break. */
function joined(spans: HistorySpan[]): { from: number; to: number; ok: boolean; word: "blocked" | "down" }[] {
    const out: ReturnType<typeof joined> = []
    for (const s of spans) {
        const ok = s.state === "working"
        if (!ok && !BROKEN.includes(s.state)) continue
        const from = Date.parse(s.from), to = Date.parse(s.to), last = out.at(-1)
        if (last && last.ok === ok && from - last.to <= MINUTE) last.to = Math.max(last.to, to)
        else out.push({ from, to, ok, word: s.state === "down" ? "down" : "blocked" })
    }
    return out
}

/** The history is a minute behind the state, so a break of right now may not be in it. */
function cutAt(spans: HistorySpan[], at: number): HistorySpan[] {
    return spans.filter((s) => Date.parse(s.from) < at).map((s) => (Date.parse(s.to) > at ? { ...s, to: new Date(at).toISOString() } : s))
}

export function todayLane(spans: HistorySpan[], path: OverviewPath | undefined, id: PathId, now: number): LaneData {
    const start = midnight(now)
    const at = (ms: number) => Math.min(1, Math.max(0, (ms - start) / DAY))
    const mine = spans.filter((s) => s.path === id && Date.parse(s.to) > start).sort((a, b) => Date.parse(a.from) - Date.parse(b.from))
    const broken = !!path && BROKEN.includes(path.state)
    const ours = joined(broken && path.since ? [...cutAt(mine, Date.parse(path.since)), { path: id, from: path.since, to: new Date(now).toISOString(), state: path.state as "blocked" | "down" }] : mine)
    const cuts = ours.filter((s) => !s.ok).map((s): Cut => {
        const open = broken && s === ours.at(-1)
        const since = open && path?.since ? Math.min(Date.parse(path.since), s.from) : s.from
        const early = since < start
        const time = s.to - s.from
        const words = () => {
            if (open) return t(`${s.word}.since`, { at: early ? (daysUntil(since, now) === -1 ? t("sinceYesterday") : day(since)) : clock(since) })
            if (early || s.from <= start) return t(`${s.word}.until`, { to: clock(s.to) })
            if (time < HOUR) return t(`${s.word}.for`, { time: duration(time / 1000), at: clock(s.from) })
            return t(`${s.word}.from`, { from: clock(s.from), to: clock(s.to) })
        }
        const label = words()
        const small = open || early ? label : time < HOUR ? t("short", { time: brief(time), at: clock(s.from) }) : t("fromTo", { from: clock(s.from), to: clock(s.to) })
        return { from: at(s.from), to: open ? at(now) : at(s.to), open, label, short: small }
    })
    const lost = (bad: Cut[]) => t(`${id === "foreign" ? "blocked" : "down"}.times`, {
        count: bad.length, n: String(bad.length), time: duration((bad.reduce((sum, c) => sum + c.to - c.from, 0) * DAY) / 1000),
    })
    return withWords(ours.filter((s) => s.ok).map((s) => [at(s.from), at(s.to)]), cuts, lost, () => "")
}

// ── A month of a server ──────────────────────────────────────────────────

export interface MonthWindow {
    /** When the first day shown began. */
    start: number
    days: number
    now: number
    /** The first day with anything on it: before that there was no server. */
    began: number
}

// The panel and its server stop together, for an update or a restart.
const RESTARTS = ["panel_down", "hub_shutdown"]
const RESTART_AT_MOST = 15 * MINUTE

function onDay(key: string, at: number, now: number, rest: Record<string, unknown> = {}): string {
    const days = daysUntil(at, now)
    if (days === 0 || days === -1) return t(`${key}.${days ? "yesterday" : "today"}`, rest)
    return t(`${key}.on`, { ...rest, day: day(at) })
}

export function monthLane(outages: NodeOutage[], w: MonthWindow, bootedAt?: number): LaneData {
    const at = (ms: number) => Math.min(1, Math.max(0, (ms - w.start) / (w.days * DAY)))
    const cuts: Cut[] = []
    const add = (from: number, to: number, o: Pick<Cut, "open" | "planned" | "label" | "short">) => cuts.push({ from: at(from), to: at(to), ...o })
    const restarted = (from: number, to: number) =>
        add(from, to, { planned: true, label: onDay("restarted", from, w.now), short: t("restarted.short", { day: day(from) }) })

    for (const o of outages) {
        const from = Date.parse(o.started_at)
        const to = o.ongoing || !o.ended_at ? w.now : Date.parse(o.ended_at)
        if (to <= w.began) continue
        const open = o.ongoing
        const planned = o.planned || RESTARTS.includes(o.reason ?? "")
        if (planned && !open && to - from <= RESTART_AT_MOST) {
            restarted(from, to)
            continue
        }
        const key = planned ? "off" : "offline"
        const label = open
            ? t(`${key}.since`, { at: daysUntil(from, w.now) === 0 ? clock(from) : day(from) })
            : onDay(key, from, w.now, { time: duration((to - from) / 1000) })
        add(from, to, { open, planned, label, short: open ? label : t("short", { time: brief(to - from), at: day(from, "short") }) })
    }
    // A restart of the machine shows as an outage too, unless the panel wasn't there yet to notice.
    // Only the day it came is known, so nothing on that day counts.
    if (bootedAt && bootedAt > w.began + DAY && !cuts.some((c) => Math.abs(c.to - at(bootedAt)) < at(w.start + HOUR))) restarted(bootedAt, bootedAt)
    cuts.sort((a, b) => a.from - b.from)

    const runs: Stretch[] = []
    let from = at(w.began)
    for (const c of cuts) {
        if (c.from > from) runs.push([from, c.from])
        from = Math.max(from, c.to)
    }
    if (from < at(w.now) && !cuts.at(-1)?.open) runs.push([from, at(w.now)])
    const total = (bad: Cut[]) => t("offline.times", {
        count: bad.length, n: String(bad.length), time: duration((bad.reduce((sum, c) => sum + c.to - c.from, 0) * w.days * DAY) / 1000),
    })
    return withWords(runs, cuts, total, (n) => t("restarted.times", { count: n, n: String(n) }))
}
