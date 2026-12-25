import { afterEach, describe, expect, it } from "vitest"
import i18n from "@/i18n"
import { addDays, calendar, dayOf, daysBetween, endOfDay, extendDay, isDay, weekday } from "../calendar"

afterEach(async () => { await i18n.changeLanguage("en") })
const persian = async () => { await i18n.changeLanguage("fa"); return calendar() }

describe("days", () => {
    it("step across months and years, and know which exist", () => {
        expect(addDays("2026-12-31", 1)).toBe("2027-01-01")
        expect(addDays("2028-03-01", -1)).toBe("2028-02-29")
        expect(isDay("2026-02-28")).toBe(true)
        for (const bad of ["2026-02-30", "2026-13-01", "26-01-01", "", "today"]) expect(isDay(bad), bad).toBe(false)
        expect(daysBetween("2028-02-28", "2028-03-01")).toBe(2)
        expect(daysBetween("2026-12-03", "2026-12-01")).toBe(-2)
    })

    it("end with their last second here", () => {
        expect(dayOf(endOfDay("2027-01-31")!)).toBe("2027-01-31")
        expect(new Date(endOfDay("2027-01-31")!).getHours()).toBe(23)
        expect(endOfDay("2026-02-30")).toBeNull()
    })

    it("are counted on from the one set, and from today once it has passed", () => {
        const now = new Date(2026, 11, 24, 12).getTime()
        expect(extendDay("", { days: 30 }, now)).toBe("2027-01-23")
        expect(extendDay("2027-01-23", { days: 30 }, now)).toBe("2027-02-22")
        expect(extendDay("2026-11-01", { days: 7 }, now)).toBe("2026-12-31")
        expect(extendDay("2028-02-29", { years: 1 }, now)).toBe("2029-02-28")
    })
})

describe("the Persian calendar", () => {
    it("starts each year at Nowruz and knows its leap years", async () => {
        const fa = await persian()
        expect(fa.parts("2024-03-20")).toEqual({ y: 1403, m: 1, d: 1 })
        expect(fa.parts("2025-03-20")).toEqual({ y: 1403, m: 12, d: 30 })
        expect(fa.monthDays("2024-04-01")).toHaveLength(31)
        expect(fa.monthDays("2026-03-01")).toHaveLength(29)
    })

    it("starts its weeks on Saturday, with Latin digits as everywhere", async () => {
        const fa = await persian()
        expect(fa.weekdays()[0].long).toBe("شنبه")
        expect(fa.title("2026-12-15")).toBe("آذر 1405")
        expect(fa.label("2026-12-15")).toBe("سه شنبه 24 آذر 1405")
        expect(fa.dayNumber("2026-12-15")).toBe("24")
        const weeks = fa.grid("2026-12-15")
        const first = weeks.flat().find((d) => d !== null)!
        expect(fa.parts(first)).toEqual({ y: 1405, m: 9, d: 1 })
        expect(weeks[0].indexOf(first)).toBe((weekday(first) + 1) % 7)
    })

    it("keeps the day of the month where the next one has it", async () => {
        const fa = await persian()
        const last = fa.monthDays("2026-09-01").at(-1)!
        expect(fa.parts(last).d).toBe(31)
        expect(fa.parts(fa.shiftMonth(last, 1))).toEqual({ y: 1405, m: 7, d: 30 })
        expect(fa.parts(fa.shiftMonth("2026-12-15", -9))).toEqual({ y: 1404, m: 12, d: 24 })
    })
})

it("lays the Gregorian months out from Monday", () => {
    const en = calendar()
    expect(en.weekdays()[0].short).toBe("Mon")
    expect(en.grid("2026-12-10")[0]).toEqual([null, "2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04", "2026-12-05", "2026-12-06"])
    expect(en.title("2026-12-10")).toBe("December 2026")
    expect(en.shiftMonth("2026-01-31", 1)).toBe("2026-02-28")
})
