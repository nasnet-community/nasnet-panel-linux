import i18n from "@/i18n"
import { intlLocale, isFarsi } from "@/i18n/format"
import { ltr } from "@/lib/net-format"

type At = string | number

const MINUTE = 60
const HOUR = 3600
const DAY = 86_400

const say = (key: string, values: Record<string, unknown> = {}) => i18n.t(`router:when.${key}`, values)

/** "21:02", in this browser's time. */
export function clock(at: At): string {
    return new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(at))
}

const midnight = (at: At) => new Date(at).setHours(0, 0, 0, 0)

function dayWord(at: At, now: number): string {
    const days = Math.round((midnight(at) - midnight(now)) / (DAY * 1000))
    if (days === 0) return say("today")
    if (days === -1) return say("yesterday")
    return new Date(at).toLocaleDateString(isFarsi() ? intlLocale() : "en-GB", { day: "numeric", month: "long" })
}

/** "today, 03:14" */
export const dayAndTime = (at: At, now = Date.now()) => say("dayAndTime", { day: dayWord(at, now), time: ltr(clock(at)) })
/** "today at 03:12", inside a sentence. */
export const dayAtTime = (at: At, now = Date.now()) => say("dayAtTime", { day: dayWord(at, now), time: ltr(clock(at)) })

/** "2 minutes" */
export function howLong(seconds: number): string {
    const s = Math.max(1, Math.round(seconds))
    if (s < MINUTE) return say("seconds", { count: s })
    if (s < HOUR) return say("minutes", { count: Math.round(s / MINUTE) })
    if (s < 2 * DAY) return say("hours", { count: Math.round(s / HOUR) })
    return say("days", { count: Math.floor(s / DAY) })
}

/** "48 s ago", for a table. */
export function ago(seconds: number): string {
    const s = Math.max(0, Math.round(seconds))
    if (s < MINUTE) return say("sAgo", { n: s })
    if (s < HOUR) return say("minAgo", { n: Math.floor(s / MINUTE) })
    if (s < DAY) return say("hAgo", { n: Math.floor(s / HOUR) })
    return say("dAgo", { n: Math.floor(s / DAY) })
}
