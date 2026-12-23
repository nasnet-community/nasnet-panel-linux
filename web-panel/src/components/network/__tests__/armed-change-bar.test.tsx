import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { ComponentProps } from "react"
import { act, fireEvent, render, screen } from "@testing-library/react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { ApiError } from "@/lib/api"
import { toast } from "@/lib/toast"
import { answerApi } from "@/test/answers"
import { routerEasy } from "@/test/fixtures/setup"
import { networkState } from "@/test/fixtures/network"
import { ArmedChangeBar } from "../armed-change-bar"

const NOW = 1_798_000_000
const onSettled = vi.fn()

function mount(answers = {}, props: Partial<ComponentProps<typeof ArmedChangeBar>> = { seconds: 40 }) {
    const api = answerApi(routerEasy, { "POST /network/confirm": null, "POST /network/rollback": null, "GET /network/state": networkState, ...answers })
    render(<QueryClientProvider client={new QueryClient()}><ArmedChangeBar planId={8} altOrigin="" onSettled={onSettled} {...props} /></QueryClientProvider>)
    return api
}
const press = async (name: string) => {
    await act(async () => { fireEvent.click(screen.getByRole("button", { name })) })
    await act(() => vi.advanceTimersByTimeAsync(0))
}

beforeEach(() => {
    vi.useFakeTimers({ now: NOW * 1000 })
    onSettled.mockReset()
    vi.spyOn(toast, "success")
    vi.spyOn(toast, "error")
    vi.spyOn(toast, "info")
})
afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
})

describe("a change that waits after a reload", () => {
    it("says what goes back and when", async () => {
        mount()
        expect(screen.getByRole("alert")).toHaveTextContent("the old settings come back by themselves in 40 seconds")
        await act(() => vi.advanceTimersByTimeAsync(39_000))
        expect(screen.getByRole("alert")).toHaveTextContent("in 1 second.")
        await act(() => vi.advanceTimersByTimeAsync(1000))
        expect(screen.getByRole("alert")).toHaveTextContent("The time is over")
        expect(screen.getByRole("button", { name: "Keep it" })).toBeDisabled()
        await act(() => vi.advanceTimersByTimeAsync(2000))
        expect(onSettled).toHaveBeenCalled()
    })

    // Routers often start in 1970.
    it.each([["years behind", 86_400], ["a day ahead", NOW + 86_400]])("counts what the router says is left with its clock %s", (_, deadlineUnix) => {
        mount({}, { seconds: 40, deadlineUnix })
        expect(screen.getByRole("alert")).toHaveTextContent("in 40 seconds")
        expect(screen.getByRole("button", { name: "Keep it" })).toBeEnabled()
    })

    it("uses the deadline of an older router that sends no seconds", () => {
        mount({}, { deadlineUnix: NOW + 25 })
        expect(screen.getByRole("alert")).toHaveTextContent("in 25 seconds")
    })

    it("empties its bar with the seconds it says", async () => {
        mount()
        const bar = () => Number(document.querySelector<HTMLElement>(".mo-drain")!.style.transform.match(/scaleX\((.+)\)/)![1])
        const full = bar()
        await act(() => vi.advanceTimersByTimeAsync(10_000))
        expect(screen.getByRole("alert")).toHaveTextContent("in 30 seconds")
        expect(bar() / full).toBeCloseTo(30 / 40, 5)
    })

    it("keeps it", async () => {
        const { sent } = mount()
        await press("Keep it")
        expect(sent("POST /network/confirm")).toEqual([{ plan_id: 8 }])
        expect(toast.success).toHaveBeenCalledWith("The change is kept")
    })

    it("asks again while the router is still working on it, for as long as that takes", async () => {
        let ready = false
        const { sent } = mount({ "POST /network/confirm": () => (ready ? null : new ApiError("still working on it", undefined, 409)) }, { seconds: 5, working: true })
        expect(screen.getByRole("alert")).toHaveTextContent("The router is still working on it.")
        await press("Keep it")
        // longer than what was left: the time only starts when the work is done
        for (let i = 0; i < 8; i++) await act(() => vi.advanceTimersByTimeAsync(2000))
        expect(sent("POST /network/confirm").length).toBeGreaterThan(5)
        expect(toast.error).not.toHaveBeenCalled()
        ready = true
        await act(() => vi.advanceTimersByTimeAsync(2000))
        expect(toast.success).toHaveBeenCalledWith("The change is kept")
        expect(toast.error).not.toHaveBeenCalled()
    })

    it("doesn't call a change lost when only the answer to the yes was", async () => {
        mount({
            "POST /network/confirm": new ApiError("nothing to confirm", undefined, 400),
            "GET /network/state": { ...networkState, last_apply_id: 8, last_apply_phase: "confirmed" },
        }, { seconds: 3 })
        await press("Keep it")
        await act(() => vi.advanceTimersByTimeAsync(4000))
        expect(toast.success).toHaveBeenCalledWith("The change is kept")
        expect(toast.error).not.toHaveBeenCalled()
    })

    it("says at once when it was put back in another tab", async () => {
        const { sent } = mount({
            "POST /network/confirm": new ApiError("nothing to confirm", undefined, 400),
            "GET /network/state": { ...networkState, last_apply_id: 8, last_apply_phase: "rolled_back" },
        })
        await press("Keep it")
        expect(toast.info).toHaveBeenCalledWith("It wasn't kept. The old settings are back.")
        expect(toast.error).not.toHaveBeenCalled()
        expect(sent("POST /network/confirm")).toHaveLength(1)
        expect(onSettled).toHaveBeenCalled()
    })

    it.each([
        ["kept", "confirmed", "info", "It was already kept, so nothing went back"],
        ["put back", "rolled_back", "success", "The old settings are back"],
    ] as const)("says what happened when it was %s in another tab before the undo", async (_, phase, kind, words) => {
        mount({
            "POST /network/rollback": new ApiError("plan 8 is no longer pending", undefined, 400),
            "GET /network/state": { ...networkState, last_apply_id: 8, last_apply_phase: phase },
        })
        await press("Put it back now")
        expect(toast[kind]).toHaveBeenCalledWith(words)
        expect(toast.error).not.toHaveBeenCalled()
        expect(onSettled).toHaveBeenCalled()
    })

    it("says so when it really couldn't be kept", async () => {
        mount({ "POST /network/confirm": new ApiError("the window is over", undefined, 400) }, { seconds: 3 })
        await press("Keep it")
        await act(() => vi.advanceTimersByTimeAsync(4000))
        expect(toast.error).toHaveBeenCalledWith("It couldn't be kept, so the old settings come back")
    })

    it("puts it back, and says so when that fails", async () => {
        const { sent } = mount({ "POST /network/rollback": new ApiError("nothing to undo", undefined, 409) })
        await press("Put it back now")
        expect(sent("POST /network/rollback")).toEqual([{ plan_id: 8 }])
        expect(toast.error).toHaveBeenCalledWith("It couldn't be put back now", { description: "nothing to undo" })
    })
})
