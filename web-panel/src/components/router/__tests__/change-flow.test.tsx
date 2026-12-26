import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { act, fireEvent, render, screen, within } from "@testing-library/react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import i18n from "@/i18n"
import { ApiError } from "@/lib/api"
import { toast } from "@/lib/toast"
import type { NetworkApply, NetworkState, Verdict } from "@/lib/types/network"
import { answerApi } from "@/test/answers"
import { networkState } from "@/test/fixtures/network"
import { routerEasy } from "@/test/fixtures/setup"
import { ChangeDialog } from "../change-flow"
import { FrameContext } from "../frame-context"
import type { Change } from "../use-armed-change"

const NOW = 1_798_000_000
const applied = (plan_id: number): NetworkApply => ({ plan_id, confirm_deadline_unix: NOW + 90, ops: [] })
const verdict = (rule: string, level: Verdict["level"]): Verdict => ({ rule, level, message: `${rule} as the router says it` })

const first = vi.fn<Change["steps"][number]>()
const second = vi.fn<Change["steps"][number]>()
const after = vi.fn(async () => {})
const onClose = vi.fn()
let state: Partial<NetworkState> = {}

function open(over: Partial<Change> = {}, { armed = false, answers = {} } = {}) {
    const change: Change = { title: "Save the changes?", what: "The internet can stop.", back: "Otherwise the old settings come back.", go: "Save", steps: [first], done: "It is saved", after, ...over }
    const api = answerApi(routerEasy, {
        "GET /network/state": () => ({ ...networkState, last_apply_id: 4, ...state }),
        "POST /network/confirm": null,
        "POST /network/rollback": null,
        ...answers,
    })
    render(
        <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
            <FrameContext value={{ altOrigin: "", armed, hold: () => () => {} }}><ChangeDialog change={change} onClose={onClose} /></FrameContext>
        </QueryClientProvider>,
    )
    return api
}
const button = (name: string) => screen.getByRole("button", { name })
const press = async (name: string) => { await act(async () => { fireEvent.click(button(name)) }) }
const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))

beforeEach(() => {
    vi.useFakeTimers({ now: NOW * 1000 })
    vi.spyOn(toast, "success")
    vi.spyOn(toast, "error")
    vi.spyOn(toast, "info")
    first.mockReset().mockResolvedValue(applied(5))
    second.mockReset().mockResolvedValue(applied(6))
    after.mockReset().mockResolvedValue(undefined)
    onClose.mockReset()
    state = {}
})
afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
})

describe("before a change", () => {
    it("says what comes back and how long there is to keep it", () => {
        open()
        expect(screen.getByText(/You then have 90 seconds to keep it\. Otherwise the old settings come back\./)).toBeVisible()
        expect(first).not.toHaveBeenCalled()
    })

    it("can't start what the router refuses, and says why in our words", async () => {
        open({ check: async () => ({ ops: [], verdicts: [verdict("V16", "reject")] }) })
        await pass(0)
        expect(screen.getByRole("alert")).toHaveTextContent("This is your last internet line. Add another one first.")
        expect(button("Save")).toBeDisabled()
        expect(screen.queryByText(/90 seconds/)).not.toBeInTheDocument()
    })

    it("falls back to the router's own words for a rule we don't know", async () => {
        open({ check: async () => ({ ops: [], verdicts: [verdict("V99", "warn")] }) })
        await pass(0)
        expect(screen.getByText("V99 as the router says it")).toBeVisible()
        expect(button("Save")).toBeEnabled()
    })

    // The port that serves this page: the router asks for a clear yes.
    it("asks to type CONFIRM when this page may be lost, and passes that on", async () => {
        open({ check: async () => ({ ops: [], verdicts: [verdict("V18", "reject")] }) })
        await pass(0)
        expect(button("Save")).toBeDisabled()
        const word = screen.getByLabelText("Type CONFIRM to go on")
        fireEvent.change(word, { target: { value: "confirm" } })
        expect(button("Save")).toBeDisabled()
        fireEvent.change(word, { target: { value: "CONFIRM" } })
        await press("Save")
        expect(first).toHaveBeenCalledWith(expect.objectContaining({ confirmed: true }))
    })

    it("waits while another change isn't kept yet", () => {
        open({}, { armed: true })
        expect(screen.getByText("Keep or undo the last change first.")).toBeVisible()
        expect(button("Save")).toBeDisabled()
    })
})

describe("in Persian", () => {
    afterEach(async () => { await i18n.changeLanguage("en") })

    it("says in Persian why the router refused", async () => {
        await i18n.changeLanguage("fa")
        first.mockRejectedValue(new ApiError("the home Wi-Fi is off already", undefined, 400))
        open()
        await press("Save")
        expect(screen.getByRole("alert")).toHaveTextContent("وای فای خانه از قبل خاموش است")
    })
})

describe("keeping a change", () => {
    it("counts down, keeps it on request, and only then calls it done", async () => {
        const { sent } = open()
        await press("Save")
        expect(screen.getByRole("timer")).toHaveTextContent("90 seconds left")
        await pass(3000)
        expect(screen.getByRole("timer")).toHaveTextContent("87 seconds left")
        expect(toast.success).not.toHaveBeenCalled()
        await press("Keep it")
        expect(sent("POST /network/confirm")).toEqual([{ plan_id: 5 }])
        expect(after).toHaveBeenCalledTimes(1)
        expect(toast.success).toHaveBeenCalledWith("It is saved")
        expect(onClose).toHaveBeenCalledTimes(1)
    })

    it("counts by the router's seconds when its clock is wrong", async () => {
        first.mockResolvedValue({ plan_id: 5, confirm_deadline_unix: 86_400, confirm_seconds_left: 90, ops: [] })
        const { sent } = open()
        await press("Save")
        expect(screen.getByRole("timer")).toHaveTextContent("90 seconds left")
        // the clock gets set right in the middle
        vi.setSystemTime(Date.now() + 3_600_000)
        await pass(10_000)
        expect(screen.getByRole("timer")).toHaveTextContent("80 seconds left")
        await press("Keep it")
        expect(sent("POST /network/confirm")).toEqual([{ plan_id: 5 }])
        expect(toast.success).toHaveBeenCalledWith("It is saved")
    })

    it("waits and asks again when the router is still working on it", async () => {
        let ready = false
        const { sent } = open({}, { answers: { "POST /network/confirm": () => (ready ? null : new ApiError("still working on it", undefined, 409)) } })
        await press("Save")
        await press("Keep it")
        await pass(4000)
        expect(screen.getByRole("heading", { name: "Keeping it" })).toBeVisible()
        expect(sent("POST /network/confirm").length).toBeGreaterThan(1)
        expect(screen.queryByRole("alert")).not.toBeInTheDocument()
        ready = true
        await pass(2000)
        expect(toast.success).toHaveBeenCalledWith("It is saved")
    })

    it("puts it back at once when asked", async () => {
        const { sent } = open()
        await press("Save")
        await press("Put it back now")
        expect(sent("POST /network/rollback")).toEqual([{ plan_id: 5 }])
        expect(toast.success).toHaveBeenCalledWith("The old settings are back")
        expect(after).not.toHaveBeenCalled()
        expect(onClose).toHaveBeenCalled()
    })

    // Another tab was faster.
    it("says so when it was put back somewhere else before the yes", async () => {
        const { sent } = open({}, { answers: { "POST /network/confirm": new ApiError("nothing to confirm", undefined, 400) } })
        await press("Save")
        state = { last_apply_id: 5, last_apply_phase: "rolled_back" }
        await press("Keep it")
        await pass(0)
        expect(screen.getByRole("heading", { name: "It went back" })).toBeVisible()
        expect(sent("POST /network/confirm")).toHaveLength(1)
        expect(toast.success).not.toHaveBeenCalled()
    })

    it("closes as kept when it was already kept somewhere else", async () => {
        open({}, { answers: { "POST /network/rollback": new ApiError("plan 5 is no longer pending", undefined, 400) } })
        await press("Save")
        state = { last_apply_id: 5, last_apply_phase: "confirmed" }
        await press("Put it back now")
        await pass(0)
        expect(toast.info).toHaveBeenCalledWith("It was already kept, so nothing went back")
        expect(toast.success).toHaveBeenCalledTimes(1)
        expect(toast.success).toHaveBeenCalledWith("It is saved")
        expect(onClose).toHaveBeenCalled()
    })

    it("is done at once when there was nothing to change", async () => {
        first.mockResolvedValue(null)
        const { sent } = open()
        await press("Save")
        expect(sent("POST /network/confirm")).toEqual([])
        expect(toast.success).toHaveBeenCalledWith("It is saved")
        expect(onClose).toHaveBeenCalled()
    })

    it("says so when nobody kept it", async () => {
        open()
        await press("Save")
        await pass(90_000)
        state = { last_apply_id: 5, last_apply_phase: "rolled_back" }
        await pass(2100)
        expect(within(screen.getByRole("dialog")).getByRole("status")).toHaveTextContent("The change wasn't kept")
        expect(after).not.toHaveBeenCalled()
        expect(toast.success).not.toHaveBeenCalled()
    })

    it("closes even when the last step after it fails", async () => {
        after.mockRejectedValue(new Error("no such port"))
        open()
        await press("Save")
        await press("Keep it")
        expect(toast.error).toHaveBeenCalledWith("The change is kept, but its last step failed", { description: "no such port" })
        expect(onClose).toHaveBeenCalled()
    })
})

describe("when the answer is a problem", () => {
    it("goes back to the question when the router refuses", async () => {
        first.mockRejectedValue(new ApiError("not now", undefined, 409, { verdicts: [verdict("V13", "reject")] }))
        open()
        await press("Save")
        expect(screen.getByRole("alert")).toHaveTextContent("The same Wi-Fi card already does the other job")
        expect(button("Save")).toBeDisabled()
    })

    // The change itself can cut the answer off.
    it("asks the router what happened when the answer gets lost", async () => {
        first.mockRejectedValue(new TypeError("Failed to fetch"))
        open()
        await press("Save")
        expect(screen.getByText(/It doesn't answer yet/)).toBeVisible()
        const { request_id } = first.mock.calls[0][0]
        state = { pending_plan_id: 5, confirm_deadline_unix: NOW + 60, confirm_seconds_left: 60, pending_request_id: request_id, last_apply_phase: "applied", last_apply_id: 5 }
        await pass(2100)
        expect(screen.getByRole("timer")).toBeVisible()
        await press("Keep it")
        expect(onClose).toHaveBeenCalled()
    })

    it("doesn't take somebody else's change for its own", async () => {
        first.mockRejectedValue(new TypeError("Failed to fetch"))
        open()
        await press("Save")
        state = { pending_plan_id: 9, confirm_deadline_unix: NOW + 60, confirm_seconds_left: 60, pending_request_id: "another tab", last_apply_request_id: "another tab", last_apply_phase: "applied", last_apply_id: 9 }
        await pass(2100)
        expect(screen.queryByRole("timer")).not.toBeInTheDocument()
    })
})

describe("a change that moves the panel", () => {
    it("soon offers the new address, on the same page, while the answer can't arrive", async () => {
        window.history.replaceState(null, "", "/secret/lan")
        first.mockReturnValue(new Promise(() => {}))
        open({ newOrigin: "https://10.88.0.1:9761" })
        await press("Save")
        expect(screen.queryByRole("link")).not.toBeInTheDocument()
        await pass(3000)
        expect(screen.getByRole("link", { name: "Open the panel at its new address" })).toHaveAttribute("href", "https://10.88.0.1:9761/secret/lan")
        window.history.replaceState(null, "", "/")
    })
})

describe("a change an older panel can't make in one step", () => {
    it.each([
        ["404", new ApiError("not found", undefined, 404)],
        ["its own page", new ApiError("Server returned invalid response", "INVALID_RESPONSE", 200)],
    ])("goes the old way when the answer is %s", async (_, answer) => {
        const { sent } = open({ steps: [vi.fn().mockRejectedValue(answer)], older: [first, second] })
        await press("Save")
        expect(sent("POST /network/confirm")).toEqual([{ plan_id: 5 }])
        await press("Keep it")
        expect(sent("POST /network/confirm")).toEqual([{ plan_id: 5 }, { plan_id: 6 }])
        expect(toast.success).toHaveBeenCalledWith("It is saved")
    })

    it("takes a no for a no", async () => {
        open({ steps: [vi.fn().mockRejectedValue(new ApiError("validation failed", undefined, 400, { verdicts: [verdict("V13", "reject")] }))], older: [first, second] })
        await press("Save")
        expect(first).not.toHaveBeenCalled()
        expect(screen.getByRole("alert")).toHaveTextContent("The same Wi-Fi card already does the other job")
    })
})

describe("a change in two steps", () => {
    it("keeps the first by itself and asks about the last", async () => {
        const { sent } = open({ steps: [first, second] })
        await press("Save")
        expect(sent("POST /network/confirm")).toEqual([{ plan_id: 5 }])
        expect(screen.getByRole("timer")).toBeVisible()
        await press("Keep it")
        expect(sent("POST /network/confirm")).toEqual([{ plan_id: 5 }, { plan_id: 6 }])
    })

    it("says what stayed when the second one fails", async () => {
        second.mockRejectedValue(new Error("busy"))
        open({ steps: [first, second], halfway: "The port has no job now." })
        await press("Save")
        expect(screen.getByText("The port has no job now. busy")).toBeVisible()
        expect(screen.getByRole("heading", { name: "It didn't work" })).toBeVisible()
        expect(toast.success).not.toHaveBeenCalled()
    })
})
