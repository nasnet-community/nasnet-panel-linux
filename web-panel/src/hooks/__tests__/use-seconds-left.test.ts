import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { act, renderHook } from "@testing-library/react"
import { useSecondsLeft, type SecondsLeft } from "@/hooks/use-seconds-left"

const HOUR = 3_600_000
const later = (seconds: number) => act(() => vi.advanceTimersByTime(seconds * 1000))
const count = (first: SecondsLeft) => {
    const seen: (number | null)[] = []
    const hook = renderHook((answer: SecondsLeft) => {
        const left = useSecondsLeft(answer)
        seen.push(left)
        return left
    }, { initialProps: first })
    return { seen, left: () => hook.result.current, hear: hook.rerender, unmount: hook.unmount }
}

beforeEach(() => vi.useFakeTimers({ now: new Date("2026-12-22T21:41:00Z") }))
afterEach(() => vi.useRealTimers())

describe("useSecondsLeft", () => {
    it("counts every second down to 0 and stops there", () => {
        const c = count({ seconds: 3 })
        expect(c.left()).toBe(3)
        for (let i = 0; i < 6; i++) later(1)
        expect([...new Set(c.seen)]).toEqual([3, 2, 1, 0])
        expect(vi.getTimerCount()).toBe(0)
    })

    it.each([["forward", HOUR], ["back", -HOUR]])("goes on evenly when the computer's clock jumps %s", (_, jump) => {
        const c = count({ seconds: 120, answeredAt: Date.now() })
        later(10)
        vi.setSystemTime(Date.now() + jump)
        later(10)
        expect(c.left()).toBe(100)
        c.hear({ seconds: 100, answeredAt: Date.now() })
        expect(c.left()).toBe(100)
    })

    it("doesn't look at the router's clock when there are seconds", () => {
        expect(count({ seconds: 120, deadlineUnix: 86_400 }).left()).toBe(120)
    })

    it("never goes up for a second of difference", () => {
        const c = count({ seconds: 120, answeredAt: Date.now() })
        for (const seconds of [120, 119, 117, 117]) {
            later(1)
            c.hear({ seconds, answeredAt: Date.now() })
        }
        expect(c.left()).toBe(116)
        const numbers = c.seen.map(Number)
        expect(numbers).toEqual([...numbers].sort((a, b) => b - a))
    })

    it("takes the router's number when it really changed", () => {
        const c = count({ seconds: 120, answeredAt: Date.now() })
        later(1)
        c.hear({ seconds: 60, answeredAt: Date.now() })
        expect(c.left()).toBe(60)
        // The window starts again after a restart.
        later(1)
        c.hear({ seconds: 180, answeredAt: Date.now() })
        expect(c.left()).toBe(180)
    })

    it("counts the time an answer lay in the cache, unless the clock was changed since", () => {
        const answeredAt = Date.now()
        later(12)
        expect(count({ seconds: 90, answeredAt }).left()).toBe(78)
        vi.setSystemTime(Date.now() + HOUR)
        expect(count({ seconds: 90, answeredAt }).left()).toBe(90)
    })

    it("has nothing to count when nothing waits, and starts when something does", () => {
        const c = count({ seconds: null, deadlineUnix: null })
        expect(c.left()).toBeNull()
        c.hear({ seconds: 180 })
        expect(c.left()).toBe(180)
        c.hear({ seconds: null })
        expect(c.left()).toBeNull()
        expect(count({ seconds: 0 }).left()).toBe(0)
    })

    it("uses the old deadline when the seconds are missing", () => {
        const c = count({ deadlineUnix: Date.now() / 1000 + 80, window: 180 })
        expect(c.left()).toBe(80)
        later(5)
        expect(c.left()).toBe(75)
        expect(count({ deadlineUnix: Date.now() / 1000 - 5 }).left()).toBe(0)
    })

    it("counts the whole window once when the old deadline makes no sense", () => {
        const c = count({ deadlineUnix: 86_400, answeredAt: Date.now(), window: 180 })
        expect(c.left()).toBe(180)
        for (let i = 0; i < 5; i++) {
            later(1)
            c.hear({ deadlineUnix: 86_400, answeredAt: Date.now(), window: 180 })
        }
        expect(c.left()).toBe(175)
    })

    it("leaves no timer behind", () => {
        const c = count({ seconds: 120 })
        c.unmount()
        expect(vi.getTimerCount()).toBe(0)
    })
})
