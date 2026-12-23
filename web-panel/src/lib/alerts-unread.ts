import type { AlertEvent } from "@/lib/api/alerts"

/** Each alert's newest event, keyed by rule and the thing it watches. */
function latestByAlert(events: AlertEvent[]): Map<string, AlertEvent> {
    const latest = new Map<string, AlertEvent>()
    for (const e of events) {
        const key = `${e.rule_id}:${e.entity_key}`
        const seen = latest.get(key)
        if (!seen || e.created_at > seen.created_at) latest.set(key, e)
    }
    return latest
}

/** Ids of the newest event of each alert still firing, unless already marked as read. */
export function unreadIds(events: AlertEvent[], read: Iterable<number>): Set<number> {
    const seen = new Set(read)
    return new Set(
        [...latestByAlert(events).values()]
            .filter((e) => e.status === "fired" && !seen.has(e.id))
            .map((e) => e.id),
    )
}
