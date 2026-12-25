import { describe, expect, it } from "vitest"
import { endOfDay } from "@/lib/calendar"
import { limited } from "@/test/fixtures/home-vpn"
import { addGigabytes, draftOf, limitText, readDraft, readLimit, usedPercent, usedTone } from "../limits"

const GB = 1024 ** 3
const [sara, reza, mina, omid] = limited
const now = Date.parse("2026-12-22T21:40:00Z")

describe("a limit", () => {
    it("is read in gigabytes, from any keyboard", () => {
        expect(["50", " 0.5 ", ".5", "1,5", "۲۰", "۱٫۵", "1000000"].map(readLimit)).toEqual([50, 0.5, 0.5, 1.5, 20, 1.5, 1_000_000].map((n) => n * GB))
        expect(readLimit("")).toBe(0)
        for (const bad of ["0", "-5", "abc", "1.2.3", "1,000,000", "1e3", "1000001"]) expect(readLimit(bad), bad).toBeUndefined()
        expect(limitText(readLimit("0.3")!)).toBe("0.3")
    })

    it("grows from what is typed, or from the old one when that is no number", () => {
        expect(addGigabytes("50", 20)).toBe("70")
        expect(addGigabytes("", 10)).toBe("10")
        expect(addGigabytes("abc", 10, 50 * GB)).toBe("60")
    })

    it("is only full when it is full", () => {
        expect(usedPercent(10 * GB - 1, 10 * GB)).toBe(99)
        expect([79, 80, 99, 100].map(usedTone)).toEqual(["ok", "warn", "warn", "bad"])
    })
})

describe("what saving would do", () => {
    const read = (p: typeof sara, change: Partial<ReturnType<typeof draftOf>>, on?: boolean) => readDraft(p, { ...draftOf(p), ...change }, now, on)

    it("is nothing for untouched fields, also when the limit isn't round", () => {
        const p = { ...sara, limit_bytes: 12_345_678_901 }
        expect(read(p, {})).toMatchObject({ nameChanged: false, limitChanged: false, dayChanged: false, limit: p.limit_bytes, endsAt: p.ends_at })
        expect(read(sara, { name: " Sara ", gb: "50.0" })).toMatchObject({ nameChanged: false, limitChanged: false })
    })

    it("lets somebody in again once nothing stops them", () => {
        expect(read(reza, { gb: "20" })).toMatchObject({ lets: true, limitChanged: true, limit: 20 * GB })
        expect(read(reza, { reset: true })).toMatchObject({ lets: true, used: 0 })
        expect(read(reza, { gb: "" }).lets).toBe(true)
        expect(read(reza, { gb: "10" })).toMatchObject({ lets: false, full: true })
        expect(read(mina, { day: "2027-01-10" })).toMatchObject({ lets: true, endsAt: endOfDay("2027-01-10") })
        expect(read(mina, { gb: "5" }).lets).toBe(false)
        // Switched off: only when saving turns them on too.
        const both = { ...omid, stopped: "limit" as const, used_bytes: 20 * GB }
        expect([read(both, { gb: "40" }).lets, read(both, { gb: "40" }, true).lets]).toEqual([false, true])
    })

    it("throws somebody out below what they used, and refuses a day that has passed", () => {
        expect(read(sara, { gb: "20" }).stops).toBe(true)
        expect(read(sara, { gb: "22" }).stops).toBe(false)
        expect(read(sara, { day: "2026-12-01" })).toMatchObject({ badDay: true })
        // An old end that nobody touched is no mistake.
        expect(read(mina, {})).toMatchObject({ badDay: false, ended: true })
        expect(read(sara, { gb: "abc" })).toMatchObject({ badLimit: true, limitChanged: false })
    })
})
