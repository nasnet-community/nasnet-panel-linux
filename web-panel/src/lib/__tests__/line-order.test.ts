import { describe, expect, it } from "vitest"
import { moved, orderMoves, type SlotMove } from "@/lib/line-order"

/** Plays the moves back, the way the router carries them out. */
function play(places: (number | null)[], moves: SlotMove[]) {
    const now = [...places]
    for (const { id, to, evict } of moves) {
        if (evict !== undefined) now[now.indexOf(evict)] = null
        expect(now[to]).toBeNull()
        const from = now.indexOf(id)
        if (from >= 0) now[from] = null
        now[to] = id
    }
    return now.filter((x) => x !== null)
}

describe("putting lines in another order", () => {
    it("does nothing when they are in it already", () => {
        expect(orderMoves([1, null, 2, null], [1, 2])).toEqual([])
    })

    it("needs one move for two lines, over a free place", () => {
        const moves = orderMoves([1, 2, null, null], [2, 1])
        expect(moves).toHaveLength(1)
        expect(play([1, 2, null, null], moves)).toEqual([2, 1])
    })

    it.each([
        [[1, 2, 3, null], [3, 2, 1]],
        [[1, 2, 3, null], [2, 3, 1]],
        [[1, 2, 3, 4], [1, 2, 4, 3]],
        [[1, 2, 3, 4], [4, 1, 2, 3]],
        [[1, 2, 3, 4], [2, 1, 4, 3]],
    ])("turns %j into %j", (places, wanted) => {
        const moves = orderMoves(places, wanted)
        expect(play(places, moves)).toEqual(wanted)
        // a line only loses its place when there is no free one
        if (places.includes(null)) expect(moves.every((m) => m.evict === undefined)).toBe(true)
    })
})

describe("one place up or down", () => {
    it("swaps with the neighbour and stops at the ends", () => {
        expect(moved(["a", "b", "c"], 1, -1)).toEqual(["b", "a", "c"])
        expect(moved(["a", "b"], 0, -1)).toEqual(["a", "b"])
        expect(moved(["a", "b"], 1, 1)).toEqual(["a", "b"])
    })
})
