import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { keepTries, nextTry } from "../certificate"

const MINUTE = 60_000
const DOMAIN = "vpn.example.com"
const start = Date.parse("2026-12-23T10:00:00Z")

function failAt(now: number) {
    vi.setSystemTime(now)
    keepTries(DOMAIN, (tries) => [...tries, now])
}

beforeEach(() => {
    localStorage.clear()
    vi.useFakeTimers()
})
afterEach(() => vi.useRealTimers())

it("allows two failures at once, then one every 20 minutes", () => {
    failAt(start)
    expect(nextTry(DOMAIN, start)).toBe(0)
    failAt(start + MINUTE)
    expect(nextTry(DOMAIN, start + MINUTE)).toBe(start + 21 * MINUTE)
    expect(nextTry(DOMAIN, start + 21 * MINUTE)).toBe(0)
    expect(nextTry("other.example.com", start + MINUTE)).toBe(0)
})

it("never lets five fail within an hour", () => {
    const failed: number[] = []
    for (let now = start; now < start + 300 * MINUTE; now += MINUTE / 2) {
        if (nextTry(DOMAIN, now)) continue
        failAt(now)
        failed.push(now)
    }
    const most = Math.max(...failed.map((from) => failed.filter((at) => at >= from && at <= from + 60 * MINUTE).length))
    expect(most).toBeLessThan(5)
})

it("doesn't mind what else is stored", () => {
    localStorage.setItem("nasnet-panel.server.certificate-tries", '{"vpn.example.com":"no","x":[null]}')
    expect(nextTry(DOMAIN, start)).toBe(0)
})
