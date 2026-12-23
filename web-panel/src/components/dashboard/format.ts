import i18n from "@/i18n"
import { intlLocale, isFarsi } from "@/i18n/format"

interface Unit { name: string; of: number }

const KB: Unit = { name: "KB", of: 1024 }
const MB: Unit = { name: "MB", of: 1024 ** 2 }
const GB: Unit = { name: "GB", of: 1024 ** 3 }
const TB: Unit = { name: "TB", of: 1024 ** 4 }
const KBIT: Unit = { name: "kb/s", of: 1e3 }
const MBIT: Unit = { name: "Mb/s", of: 1e6 }
const GBIT: Unit = { name: "Gb/s", of: 1e9 }

const MINUTE = 60
const HOUR = 3600
const DAY = 86_400

/** Keeps "2.9 GB" the right way round inside Persian text. */
export const ltr = (text: string) => (i18n.dir() === "rtl" ? `\u2066${text}\u2069` : text)
/** A name somebody typed, in whichever direction it is written. */
export const named = (text: string) => (i18n.dir() === "rtl" ? `\u2068${text}\u2069` : text)

function sizeUnit(bytes: number): Unit {
    if (bytes >= 10_000 * GB.of) return TB
    if (bytes >= 0.1 * GB.of || bytes <= 0) return GB
    return bytes >= MB.of ? MB : KB
}

function rateUnit(bps: number): Unit {
    if (bps >= GBIT.of) return GBIT
    return bps >= 0.1 * MBIT.of || bps <= 0 ? MBIT : KBIT
}

// A tenth says something about 2.9 GB and nothing about 212 GB or 40 MB.
function inUnit(n: number, unit: Unit): string {
    // next to nothing is still something
    const v = n > 0 && (unit === KB || unit === KBIT) ? Math.max(1, n / unit.of) : n / unit.of
    const tenths = v < 99.95 && v >= 0.05 && unit !== KB && unit !== MB && unit !== KBIT
    const text = Math.max(0, v).toLocaleString("en-US", { minimumFractionDigits: tenths ? 1 : 0, maximumFractionDigits: tenths ? 1 : 0 })
    // "61 GB" is a round amount, "33.0 Mb/s" is a reading that moves.
    return v >= 10 && !unit.name.endsWith("/s") ? text.replace(/\.0$/, "") : text
}

const say = (n: number, unit: Unit) => ltr(`${inUnit(n, unit)} ${unit.name}`)

/** An amount of traffic: "28.4 GB". */
export const size = (bytes: number) => say(bytes, sizeUnit(bytes))
/** A limit somebody chose: "50 GB", not "50.0 GB". */
export const limit = (bytes: number) => ltr(`${inUnit(bytes, sizeUnit(bytes)).replace(/\.0$/, "")} ${sizeUnit(bytes).name}`)
/** Bits per second: "25.1 Mb/s". */
export const rate = (bps: number) => say(bps, rateUnit(bps))

const downUp = (down: string, up: string) => i18n.t("dashboard:downUp", { down: ltr(down), up: ltr(up) })
function parts(rx: number, tx: number, unit: Unit, alone: (n: number) => string): string {
    // a little next to a lot would read as 0, so then each has its own unit
    if ([rx, tx].some((n) => n > 0 && inUnit(n, unit) === "0")) return downUp(alone(rx), alone(tx))
    return downUp(inUnit(rx, unit), inUnit(tx, unit))
}
/** "8.3 down, 0.9 up", in the unit of the total above it. */
export const sizeParts = (rx: number, tx: number) => parts(rx, tx, sizeUnit(rx + tx), size)
export const rateParts = (rx: number, tx: number) => parts(rx, tx, rateUnit(rx + tx), rate)
export const sizeDownUp = (rx: number, tx: number) => downUp(size(rx), size(tx))

export const pct = (n: number) => ltr(`${Math.round(n)}%`)
export const loss = (n: number) => ltr(`${+n.toFixed(1)}%`)

type At = string | number | Date

/** "21:02", in this browser's time. */
export function clock(at: At): string {
    return new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(at))
}

/** "24 December", or "24 Dec" where there is little room. */
export function day(at: At, month: "long" | "short" = "long"): string {
    return new Date(at).toLocaleDateString(isFarsi() ? intlLocale() : "en-GB", { day: "numeric", month: isFarsi() ? "long" : month })
}

export function midnight(at: At): number {
    return new Date(at).setHours(0, 0, 0, 0)
}

/** Whole days from now to then, by the calendar: 0 is today, 1 tomorrow. */
export function daysUntil(at: At, now: number): number {
    return Math.round((midnight(at) - midnight(now)) / (DAY * 1000))
}

/** The time today, then "Yesterday", then the date. */
export function moment(at: At, now: number): string {
    const days = daysUntil(at, now)
    if (days === 0) return clock(at)
    return days === -1 ? i18n.t("dashboard:yesterday") : day(at, "short")
}

const count = (key: string, n: number) => i18n.t(`dashboard:${key}`, { count: n, n: String(n) })

/** "2 minutes", "12 days". */
export function duration(seconds: number): string {
    const s = Math.max(0, seconds)
    if (s < 59.5) return count("duration.seconds", Math.max(1, Math.round(s)))
    if (s < HOUR - 30) return count("duration.minutes", Math.round(s / MINUTE))
    if (s < 2 * DAY) return count("duration.hours", Math.round(s / HOUR))
    return count("duration.days", Math.floor(s / DAY))
}

/** "1 min 12 s", for a count that runs down. */
export function countdown(seconds: number): string {
    const s = Math.max(0, Math.ceil(seconds))
    if (s < MINUTE) return i18n.t("dashboard:countdown.s", { s: String(s) })
    return i18n.t("dashboard:countdown.ms", { m: String(Math.floor(s / MINUTE)), s: String(s % MINUTE) })
}

/** "48 s ago", for a table. */
export function ago(seconds: number): string {
    const s = Math.max(0, Math.round(seconds))
    if (s < MINUTE) return i18n.t("dashboard:ago.s", { n: String(s) })
    if (s < HOUR) return i18n.t("dashboard:ago.m", { n: String(Math.floor(s / MINUTE)) })
    if (s < DAY) return i18n.t("dashboard:ago.h", { n: String(Math.floor(s / HOUR)) })
    return i18n.t("dashboard:ago.d", { n: String(Math.floor(s / DAY)) })
}

/** Two round lines for a scale, the higher one at the top value or a little under it. */
export function ticks(max: number): number[] {
    if (max <= 0) return []
    const most = (max * 1.03) / 2
    const ten = 10 ** Math.floor(Math.log10(most))
    const step = [5, 4, 3, 2.5, 2, 1.5, 1].map((n) => n * ten).find((n) => n <= most) ?? ten
    return [step, step * 2]
}

/** The same for traffic, on round numbers of the unit it is written in. */
export function sizeTicks(max: number): { value: number; label: string }[] {
    const unit = sizeUnit(max)
    return ticks(max / unit.of).map((n) => ({ value: n * unit.of, label: `${+n.toFixed(2)} ${unit.name}` }))
}
