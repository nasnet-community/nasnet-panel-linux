/** One step: this line goes to that place. `evict` loses its place on the way. */
export interface SlotMove {
    id: number
    to: number
    evict?: number
}

type Places = readonly (number | null)[]

const orderOf = (places: Places) => places.filter((id): id is number => id !== null)
const same = (a: number[], b: number[]) => a.length === b.length && a.every((id, i) => id === b[i])

/**
 * The fewest moves that put the lines in this order. The place of a line is its
 * rank, and gaps are fine, so a line is only taken out when every place is full.
 */
export function orderMoves(places: Places, wanted: number[]): SlotMove[] {
    if (same(orderOf(places), wanted)) return []
    if (!places.includes(null)) {
        // full: the first one that is wrong takes its place, and who was there gets the one it left
        const at = places.findIndex((id, i) => id !== wanted[i])
        const id = wanted[at]
        const from = places.indexOf(id)
        const out = places[at]!
        const next = places.map((p, i) => (i === at ? id : i === from ? out : p))
        return [{ id, to: at, evict: out }, { id: out, to: from }, ...orderMoves(next, wanted)]
    }
    const seen = new Set([places.join()])
    let edge: { places: Places; moves: SlotMove[] }[] = [{ places, moves: [] }]
    while (edge.length > 0) {
        const next: typeof edge = []
        for (const { places: now, moves } of edge) {
            for (const [from, id] of now.entries()) {
                if (id === null) continue
                for (const [to, there] of now.entries()) {
                    if (there !== null) continue
                    const after = now.map((p, i) => (i === to ? id : i === from ? null : p))
                    if (seen.has(after.join())) continue
                    seen.add(after.join())
                    const path = [...moves, { id, to }]
                    if (same(orderOf(after), wanted)) return path
                    next.push({ places: after, moves: path })
                }
            }
        }
        edge = next
    }
    return []
}

/** The same list with one of them a place up or down. */
export function moved<T>(list: T[], at: number, by: -1 | 1): T[] {
    const to = at + by
    if (to < 0 || to >= list.length) return list
    const next = [...list]
    ;[next[at], next[to]] = [next[to], next[at]]
    return next
}
