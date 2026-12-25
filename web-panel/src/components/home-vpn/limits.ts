import { dayOf, endOfDay, type Day } from "@/lib/calendar"
import { latin } from "@/lib/net-format"
import type { HomeVPNPerson } from "@/lib/types/home-vpn"

const GB = 1024 ** 3
/** The panel takes no more than this. */
const MAX_GB = 1_000_000

/** A limit as its field shows it: "50", "0.5". */
export const limitText = (bytes: number) => (bytes > 0 ? String(Number((bytes / GB).toPrecision(6))) : "")

/** In bytes. 0 is no limit, undefined a text that is no number of gigabytes. */
export function readLimit(text: string): number | undefined {
    const raw = latin(text.trim()).replace(/[,٫]/, ".")
    if (!raw) return 0
    const gb = /^\d*\.?\d+$|^\d+\.$/.test(raw) ? Number(raw) : 0
    return gb > 0 && gb <= MAX_GB ? Math.max(1, Math.round(gb * GB)) : undefined
}

/** Adds to the number in the field, or to the old limit when it holds none. */
export const addGigabytes = (text: string, gb: number, old = 0) => limitText((readLimit(text) ?? old) + gb * GB)

/** Rounded down, so 100 means that it is reached. */
export const usedPercent = (used: number, limit: number) => (limit > 0 ? Math.min(100, Math.floor((used / limit) * 100)) : 0)

export type Tone = "ok" | "warn" | "bad"
export const usedTone = (percent: number): Tone => (percent >= 100 ? "bad" : percent >= 80 ? "warn" : "ok")

/** What the fields of the edit dialog hold. */
export interface Draft { name: string; gb: string; day: Day | ""; reset: boolean }

export const draftOf = (p: HomeVPNPerson): Draft => ({ name: p.name, gb: limitText(p.limit_bytes), day: p.ends_at ? dayOf(p.ends_at) : "", reset: false })

/** What saving would do, field by field. */
export function readDraft(p: HomeVPNPerson, draft: Draft, now: number, on = p.on) {
    const start = draftOf(p)
    const typed = readLimit(draft.gb)
    // Rounded for its field, so an untouched one may not count as a change.
    const limitChanged = typed !== undefined && draft.gb.trim() !== start.gb && typed !== p.limit_bytes
    const limit = limitChanged ? typed : p.limit_bytes
    const dayChanged = draft.day !== start.day
    const endsAt = dayChanged ? endOfDay(draft.day) : p.ends_at
    const ended = endsAt !== null && Date.parse(endsAt) <= now
    const used = draft.reset ? 0 : p.used_bytes
    const full = limit > 0 && used >= limit
    return {
        limit, limitChanged, badLimit: typed === undefined,
        endsAt, dayChanged, ended, badDay: dayChanged && ended,
        used, full,
        nameChanged: draft.name.trim() !== "" && draft.name.trim() !== p.name,
        /** Saving lets them in again. */
        lets: on && p.stopped !== "" && !full && !ended && typed !== undefined,
        /** Saving throws them out. */
        stops: on && !p.stopped && limitChanged && full,
    }
}
