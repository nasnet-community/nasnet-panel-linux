import { intlLocale, isFarsi } from "@/i18n/format"

/** Gregorian, "2026-12-15", whatever calendar is on the screen. */
export type Day = string

const pad = (n: number) => String(n).padStart(2, "0")
// Whole days in UTC, so daylight saving can't shift one.
const toUTC = (day: Day) => {
    const [y, m, d] = day.split("-").map(Number)
    return new Date(Date.UTC(y, m - 1, d))
}
const fromUTC = (d: Date): Day => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`
const ofLocal = (d: Date): Day => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`

export const isDay = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s) && fromUTC(toUTC(s)) === s

export function addDays(day: Day, n: number): Day {
    const d = toUTC(day)
    d.setUTCDate(d.getUTCDate() + n)
    return fromUTC(d)
}

/** 1 from today to tomorrow, -1 back to yesterday. */
export const daysBetween = (from: Day, to: Day) => Math.round((toUTC(to).getTime() - toUTC(from).getTime()) / 864e5)

/** 0 for Sunday to 6 for Saturday. */
export const weekday = (day: Day) => toUTC(day).getUTCDay()

/** The day a moment falls on where this browser is. */
export const dayOf = (at: string | number): Day => ofLocal(new Date(at))

/** The last second of a day where this browser is, or null for a day that doesn't exist. */
export function endOfDay(day: Day): string | null {
    if (!isDay(day)) return null
    const [y, m, d] = day.split("-").map(Number)
    return new Date(y, m - 1, d, 23, 59, 59).toISOString()
}

export interface Term { days?: number; years?: number }

/** Counts on from a day that is still to come, and from today otherwise. */
export function extendDay(day: Day | "", { days = 0, years = 0 }: Term, now = Date.now()): Day {
    const today = dayOf(now)
    const [y, m, d] = (day > today ? day : today).split("-").map(Number)
    const next = new Date(Date.UTC(y + years, m - 1, d + days))
    // A year on from the 29th of February is the 28th, not the 1st of March.
    if (years && next.getUTCDate() !== d) next.setUTCDate(0)
    return fromUTC(next)
}

const locale = () => (isFarsi() ? intlLocale() : "en-GB")

/** "31 January 2027" */
export const dayText = (at: string | number, month: "long" | "short" = "long") =>
    new Date(at).toLocaleDateString(locale(), { day: "numeric", month: isFarsi() ? "long" : month, year: "numeric" })

/** How months are laid out and named. Intl knows the leap years of the Persian one. */
export interface Calendar {
    parts(day: Day): { y: number; m: number; d: number }
    monthStart(day: Day): Day
    monthDays(day: Day): Day[]
    /** The same day n months on, or that month's last one if it is shorter. */
    shiftMonth(day: Day, n: number): Day
    title(day: Day): string
    dayNumber(day: Day): string
    /** The whole day, for a screen reader. */
    label(day: Day): string
    /** From the first day of the week. */
    weekdays(): { short: string; long: string }[]
    firstDay: number
    /** Weeks of seven, with null before the month's first day and after its last. */
    grid(day: Day): (Day | null)[][]
}

const calendars = new Map<string, Calendar>()

/** The Persian calendar in Persian, the Gregorian one in English. */
export function calendar(): Calendar {
    const tag = locale()
    const known = calendars.get(tag)
    if (known) return known

    const farsi = isFarsi()
    const firstDay = farsi ? 6 : 1
    const form = (options: Intl.DateTimeFormatOptions, at = tag) => new Intl.DateTimeFormat(at, { timeZone: "UTC", ...options })
    const numeric = form({ year: "numeric", month: "numeric", day: "numeric" }, farsi ? "en-u-ca-persian-nu-latn" : "en-u-nu-latn")
    const titled = form({ month: "long", year: "numeric" })
    const dayOnly = form({ day: "numeric" })
    const whole = form({ weekday: "long", day: "numeric", month: "long", year: "numeric" })
    const date = form({ day: "numeric", month: "long", year: "numeric" })
    const month = form({ month: "long" })
    const shortDay = form({ weekday: farsi ? "narrow" : "short" })
    const longDay = form({ weekday: "long" })
    const weekdayName = (d: Date) => longDay.format(d).replace("\u200c", " ")

    const parts = (day: Day) => {
        const read = Object.fromEntries(numeric.formatToParts(toUTC(day)).map((p) => [p.type, Number(p.value)]))
        return { y: read.year, m: read.month, d: read.day }
    }
    const monthStart = (day: Day) => addDays(day, 1 - parts(day).d)
    const monthDays = (day: Day) => {
        const out: Day[] = []
        const start = monthStart(day)
        const { m } = parts(start)
        for (let d = start; parts(d).m === m; d = addDays(d, 1)) out.push(d)
        return out
    }
    const made: Calendar = {
        parts, monthStart, monthDays, firstDay,
        shiftMonth(day, n) {
            let start = monthStart(day)
            for (let i = 0; i < Math.abs(n); i++) start = n > 0 ? addDays(start, monthDays(start).length) : monthStart(addDays(start, -1))
            const days = monthDays(start)
            return days[Math.min(parts(day).d, days.length) - 1]
        },
        // Intl puts a Persian year before its month.
        title: (day) => (farsi ? `${month.format(toUTC(day))} ${parts(day).y}` : titled.format(toUTC(day))),
        dayNumber: (day) => dayOnly.format(toUTC(day)),
        label: (day) => (farsi ? `${weekdayName(toUTC(day))} ${date.format(toUTC(day))}` : whole.format(toUTC(day))),
        weekdays: () => Array.from({ length: 7 }, (_, i) => {
            const d = toUTC(addDays("2023-01-01", (firstDay + i) % 7)) // that was a Sunday
            return { short: shortDay.format(d), long: weekdayName(d) }
        }),
        grid(day) {
            const days = monthDays(day)
            const cells: (Day | null)[] = [...Array<null>((weekday(days[0]) - firstDay + 7) % 7).fill(null), ...days]
            while (cells.length % 7) cells.push(null)
            return Array.from({ length: cells.length / 7 }, (_, i) => cells.slice(i * 7, i * 7 + 7))
        },
    }
    calendars.set(tag, made)
    return made
}
