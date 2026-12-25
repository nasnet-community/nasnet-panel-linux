import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { connectWifi } from "../network"
import { joinSetupWifi } from "../setup"

beforeEach(() => {
    vi.useFakeTimers()
    // Only the time limit ends it.
    vi.stubGlobal("fetch", vi.fn((_: string, { signal }: { signal: AbortSignal }) => new Promise((_, reject) => {
        signal.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")))
    })))
})
afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
})

it.each<[string, () => Promise<unknown>]>([
    ["a line", () => connectWifi("k8", "Library", "quiet-please")],
    ["the setup", () => joinSetupWifi({ interface_id: 5, ssid: "Library", psk: "quiet-please" })],
])("waits until %s has looked for a hidden network", async (_, join) => {
    let ended = false
    join().catch(() => { ended = true })
    await vi.advanceTimersByTimeAsync(45_000)
    expect(ended).toBe(false)
    await vi.advanceTimersByTimeAsync(20_000)
    expect(ended).toBe(true)
})
