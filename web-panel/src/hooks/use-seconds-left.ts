import { useLayoutEffect, useState, useSyncExternalStore } from "react"

export interface SecondsLeft {
    /** What the router says is left. 0 means the time is up. */
    seconds?: number | null
    /** For an older router that sends no seconds. */
    deadlineUnix?: number | null
    /** dataUpdatedAt of the query, because an answer from the cache is older than it looks. */
    answeredAt?: number
    /** The longest it can be, for an old deadline that makes no sense. */
    window?: number
}

/** Numbers are whole seconds and answers take a moment, so a little more than before is no news. */
const NO_NEWS_MS = 2000

/** An older answer than this is asked for again anyway, so the clock was changed. */
const OLDEST_MS = 60_000

/** Runs on performance.now, which goes on evenly when somebody sets the clock. */
function countdown(first: SecondsLeft) {
    let end: number | null = null
    let changed = () => {}
    let timer: ReturnType<typeof setTimeout> | undefined

    const tick = () => {
        clearTimeout(timer)
        const left = end === null ? 0 : end - performance.now()
        if (left > 0) timer = setTimeout(tick, Math.ceil(left % 1000) || 1000)
        changed()
    }
    const endOf = ({ seconds, deadlineUnix, answeredAt, window }: SecondsLeft): number | null => {
        const now = performance.now()
        if (typeof seconds === "number") {
            const age = answeredAt ? Date.now() - answeredAt : 0
            return now + seconds * 1000 - (age > 0 && age < OLDEST_MS ? age : 0)
        }
        if (!deadlineUnix) return null
        const left = deadlineUnix - Date.now() / 1000
        if (window && !(left > 0 && left <= window + 5)) return end ?? now + window * 1000
        return now + left * 1000
    }
    const hear = (answer: SecondsLeft) => {
        const next = endOf(answer)
        if (next !== null && end !== null && next >= end && next - end < NO_NEWS_MS) return
        end = next
        tick()
    }
    hear(first)
    return {
        hear,
        subscribe: (fn: () => void) => {
            changed = fn
            tick()
            return () => {
                changed = () => {}
                clearTimeout(timer)
            }
        },
        left: () => (end === null ? null : Math.max(0, Math.ceil((end - performance.now()) / 1000))),
    }
}

/** Whole seconds until a change goes back by itself, or null when nothing waits. */
export function useSecondsLeft({ seconds, deadlineUnix, answeredAt, window }: SecondsLeft): number | null {
    const [clock] = useState(() => countdown({ seconds, deadlineUnix, answeredAt, window }))
    useLayoutEffect(() => clock.hear({ seconds, deadlineUnix, answeredAt, window }), [clock, seconds, deadlineUnix, answeredAt, window])
    return useSyncExternalStore(clock.subscribe, clock.left)
}
