import { afterEach, describe, expect, it } from "vitest"
import i18n from "@/i18n"
import { ago, dayAndTime, dayAtTime, howLong } from "@/lib/when"

const now = new Date(2026, 11, 22, 21, 0).getTime()
const at = (day: number, hour: number, minute: number) => new Date(2026, 11, day, hour, minute).getTime()

afterEach(() => i18n.changeLanguage("en"))

describe("when something happened", () => {
    it("says today and yesterday, and the date before that", () => {
        expect(dayAndTime(at(22, 3, 14), now)).toBe("today, 03:14")
        expect(dayAtTime(at(21, 23, 59), now)).toBe("yesterday at 23:59")
        expect(dayAndTime(at(14, 18, 20), now)).toBe("14 December, 18:20")
    })

    it("uses the Persian calendar with Latin digits in Persian", async () => {
        await i18n.changeLanguage("fa")
        const text = dayAndTime(at(14, 18, 20), now)
        expect(text).toContain("آذر")
        expect(text).toContain("23")
        expect(text).not.toMatch(/[۰-۹]/)
    })
})

describe("how long", () => {
    it("picks a unit people use", () => {
        expect([0.2, 45, 60, 5400, 100_000, 200_000].map(howLong)).toEqual(["1 second", "45 seconds", "1 minute", "2 hours", "28 hours", "2 days"])
        expect([-1, 48, 125, 7300, 180_000].map(ago)).toEqual(["0 s ago", "48 s ago", "2 min ago", "2 h ago", "2 days ago"])
    })
})
