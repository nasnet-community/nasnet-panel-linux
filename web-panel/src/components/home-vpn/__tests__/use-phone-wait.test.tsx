import { expect, it, vi } from "vitest"
import { act, renderHook } from "@testing-library/react"
import type { FirstConnection } from "@/lib/types/setup"
import { firstWaiting } from "@/test/fixtures/setup"
import { usePhoneWait, type PhoneStep } from "../use-phone-wait"

const after = (seconds_waiting: number): FirstConnection => ({ ...firstWaiting, connected: false, seconds_waiting })
const inside: FirstConnection = { ...firstWaiting, connected: true, at: "2026-12-22T21:39:00Z", bytes: 2048 }

function wait(data: FirstConnection | undefined, step: PhoneStep = "scan") {
    const go = vi.fn(), onArrive = vi.fn()
    const hook = renderHook((props: { data: FirstConnection | undefined; step: PhoneStep }) => usePhoneWait({ ...props, go, onArrive }), { initialProps: { data, step } })
    return { ...hook, go, onArrive }
}

it("turns to what may be wrong after 2 minutes, counted from when the code was put up again", () => {
    const { rerender, result, go } = wait(after(119))
    expect(go).not.toHaveBeenCalled()
    rerender({ data: after(120), step: "scan" })
    expect(go).toHaveBeenLastCalledWith("no-connection")

    rerender({ data: after(130), step: "no-connection" })
    act(() => result.current.waitAgain())
    go.mockClear()
    rerender({ data: after(249), step: "scan" })
    expect(go).not.toHaveBeenCalled()
    rerender({ data: after(250), step: "scan" })
    expect(go).toHaveBeenLastCalledWith("no-connection")
})

it("celebrates only for somebody who waited", () => {
    const waited = wait(after(5))
    waited.rerender({ data: inside, step: "scan" })
    expect(waited.go).toHaveBeenLastCalledWith("connected")
    expect(waited.onArrive).toHaveBeenCalledOnce()
    // The page before stays as it was until it leaves.
    expect(waited.result.current.before).toEqual(after(5))

    const late = wait(inside)
    expect(late.go).toHaveBeenLastCalledWith("connected")
    expect(late.onArrive).not.toHaveBeenCalled()
})

it("goes back to the code when nobody is in after all", () => {
    expect(wait(after(3), "connected").go).toHaveBeenLastCalledWith("scan")
    expect(wait(undefined, "connected").go).not.toHaveBeenCalled()
})
