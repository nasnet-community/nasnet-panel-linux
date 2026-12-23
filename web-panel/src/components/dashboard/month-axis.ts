import type { AxisMark } from "./columns"
import { day } from "./format"

const DAY = 86_400_000

/** The last days up to now, as the server counts them: in UTC. */
export function monthDates(now: number, days: number): string[] {
    return Array.from({ length: days }, (_, i) => new Date(now - (days - 1 - i) * DAY).toISOString().slice(0, 10))
}

/** When that day began for the server. */
export const serverDayStart = (date: string) => Date.parse(`${date.slice(0, 10)}T00:00:00Z`)

/** The same date here, to write it down. */
export const dayStart = (date: string) => new Date(`${date.slice(0, 10)}T00:00:00`).getTime()

/** The first day, one mark a week, and today. */
export function monthAxis(dates: string[], today: string): AxisMark[] {
    const last = dates.length - 1
    const marks: AxisMark[] = [{ at: 0, label: day(dayStart(dates[0])), short: day(dayStart(dates[0]), "short"), align: "start" }]
    for (let back = 21; back > 0; back -= 7) {
        const at = last - back
        if (at > 3) marks.push({ at: at + 0.5, label: day(dayStart(dates[at])), short: day(dayStart(dates[at]), "short"), align: "middle", only: back === 14 ? undefined : "wide" })
    }
    return [...marks, { at: dates.length, label: today, align: "end" }]
}
