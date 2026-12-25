import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { fireEvent, render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import i18n from "@/i18n"
import { DayCalendar } from "../day-calendar"

beforeEach(() => { vi.useFakeTimers({ now: new Date(2026, 11, 22, 12), toFake: ["Date"] }) })
afterEach(async () => {
    vi.useRealTimers()
    await i18n.changeLanguage("en")
})

const day = (d: string) => document.querySelector<HTMLButtonElement>(`[data-day="${d}"]`)!
const here = () => (document.activeElement as HTMLElement).dataset.day
function open(value = "2027-01-31") {
    const onPick = vi.fn()
    render(<DayCalendar value={value} onPick={onPick} />)
    if (value) day(value).focus()
    return { onPick, user: userEvent.setup() }
}

describe("the calendar", () => {
    it.each([
        ["en", { ArrowRight: "2027-02-01", ArrowLeft: "2027-01-31", ArrowDown: "2027-02-07", ArrowUp: "2027-01-31", Home: "2027-01-25", End: "2027-01-31", PageDown: "2027-02-28", PageUp: "2027-01-28" }],
        // To the left is ahead, the week starts on Saturday, and a month on from 7 Bahman is 7 Esfand.
        ["fa", { ArrowRight: "2027-01-30", ArrowLeft: "2027-01-31", ArrowDown: "2027-02-07", ArrowUp: "2027-01-31", Home: "2027-01-30", End: "2027-02-05", PageDown: "2027-03-07", PageUp: "2027-02-05" }],
    ])("is walked through with the keys in %s", async (language, steps) => {
        await i18n.changeLanguage(language)
        open()
        for (const [key, to] of Object.entries(steps)) {
            fireEvent.keyDown(document.activeElement!, { key })
            expect(here(), key).toBe(to)
        }
    })

    it("picks a day, but none that has passed", async () => {
        const { user, onPick } = open("2026-12-24")
        await user.click(day("2026-12-21"))
        expect(onPick).not.toHaveBeenCalled()
        await user.keyboard("{ArrowUp}")
        // Not further back than today.
        expect(here()).toBe("2026-12-22")
        await user.keyboard("{Enter}")
        expect(onPick).toHaveBeenCalledExactlyOnceWith("2026-12-22")
    })

    it("keeps the focus on the arrows, until there is no month to go back to", async () => {
        const { user } = open("2026-12-24")
        const back = screen.getByRole("button", { name: "Previous month" })
        expect(back).toBeDisabled()
        await user.click(screen.getByRole("button", { name: "Next month" }))
        expect(screen.getByRole("grid", { name: "January 2027" })).toBeVisible()
        expect(screen.getByRole("button", { name: "Next month" })).toHaveFocus()
        await user.click(back)
        expect(back).toBeDisabled()
        expect(here()).toBe("2026-12-24")
    })
})
