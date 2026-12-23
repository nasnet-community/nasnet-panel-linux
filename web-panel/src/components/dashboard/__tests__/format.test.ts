import { afterEach, describe, expect, it } from "vitest"
import i18n from "@/i18n"
import { clock, countdown, day, daysUntil, duration, limit, moment, rate, rateParts, size, sizeParts, sizeTicks, ticks } from "../format"

const GB = 1024 ** 3

afterEach(async () => { await i18n.changeLanguage("en") })

describe("amounts", () => {
    it("shows a tenth only where it says something", () => {
        expect(size(28.4 * GB)).toBe("28.4 GB")
        expect(size(3 * GB)).toBe("3.0 GB")
        expect(size(61 * GB)).toBe("61 GB")
        expect(size(212.4 * GB)).toBe("212 GB")
        expect(size(1840 * GB)).toBe("1,840 GB")
        expect(size(12_000 * GB)).toBe("11.7 TB")
        expect(size(40 * 1024 ** 2)).toBe("40 MB")
        expect(size(0)).toBe("0 GB")
    })

    it("writes a limit the way it was chosen", () => {
        expect(limit(5 * GB)).toBe("5 GB")
        expect(limit(2.5 * GB)).toBe("2.5 GB")
    })

    it("counts rates in bits and thousands", () => {
        expect(rate(25.1e6)).toBe("25.1 Mb/s")
        expect(rate(33e6)).toBe("33.0 Mb/s")
        expect(rate(40_000)).toBe("40 kb/s")
        expect(rate(1.2e9)).toBe("1.2 Gb/s")
        expect(rate(0)).toBe("0 Mb/s")
    })

    it("keeps both directions in the unit of their total", () => {
        expect(sizeParts(8.3 * GB, 0.9 * GB)).toBe("8.3 down, 0.9 up")
        expect(sizeParts(8.3 * GB, 0)).toBe("8.3 down, 0 up")
        expect(rateParts(0, 0)).toBe("0 down, 0 up")
    })

    it("never says 0 for something that isn't", () => {
        expect(rate(300)).toBe("1 kb/s")
        expect(size(300)).toBe("1 KB")
        expect(rateParts(0.8e6, 0.04e6)).toBe("0.8 Mb/s down, 40 kb/s up")
        expect(sizeParts(8.3 * GB, 2 * 1024 ** 2)).toBe("8.3 GB down, 2 MB up")
        for (let n = 1; n < 1e15; n *= 1.07) {
            for (const text of [size(n), rate(n), sizeParts(n, 7e8), rateParts(3e7, n)]) expect(text).not.toMatch(/(^|, )0(\.0)? /)
        }
    })

    it("holds a number and its unit together in Persian", async () => {
        await i18n.changeLanguage("fa")
        expect(size(28.4 * GB)).toBe("\u206628.4 GB\u2069")
    })
})

describe("times", () => {
    const now = new Date(2026, 11, 22, 21, 40).getTime()

    it("gets less exact with distance", () => {
        expect(moment(new Date(2026, 11, 22, 3, 12), now)).toBe("03:12")
        expect(moment(new Date(2026, 11, 21, 23, 59), now)).toBe("Yesterday")
        expect(moment(new Date(2026, 11, 3, 4, 0), now)).toBe("3 Dec")
    })

    it("counts days by the calendar, not by 24 hours", () => {
        expect(daysUntil(new Date(2026, 11, 23, 0, 5), now)).toBe(1)
        expect(daysUntil(new Date(2026, 11, 24, 23, 0), now)).toBe(2)
    })

    it("writes midnight as 00:00", () => {
        expect(clock(new Date(2026, 11, 22, 0, 0))).toBe("00:00")
        expect(day(new Date(2026, 11, 24))).toBe("24 December")
    })

    it("says how long in one unit", () => {
        expect(duration(1)).toBe("1 second")
        expect(duration(120)).toBe("2 minutes")
        expect(duration(3600)).toBe("1 hour")
        expect(duration(19 * 86_400 + 5000)).toBe("19 days")
    })

    it("counts down in minutes and seconds", () => {
        expect(countdown(72)).toBe("1 min 12 s")
        expect(countdown(11.2)).toBe("12 s")
        expect(countdown(-3)).toBe("0 s")
    })
})

describe("scales", () => {
    it("puts two round lines at or under the top", () => {
        expect(ticks(3.9)).toEqual([2, 4])
        expect(ticks(84)).toEqual([40, 80])
        expect(ticks(14)).toEqual([5, 10])
        expect(ticks(0)).toEqual([])
    })

    it("names them in the unit of the chart", () => {
        expect(sizeTicks(3.3 * GB).map((x) => x.label)).toEqual(["1.5 GB", "3 GB"])
        expect(sizeTicks(300 * 1024 ** 2)[1].label).toBe("0.3 GB")
    })
})
