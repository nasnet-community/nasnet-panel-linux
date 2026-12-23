import { beforeEach, describe, expect, it, vi } from "vitest"
import { act, renderHook, waitFor } from "@testing-library/react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import type { ReactNode } from "react"
import { api, ApiError } from "@/lib/api"
import { queryKeys } from "@/lib/queries/keys"
import {
    detectTwoLines,
    firstConnected,
    firstWaiting,
    routerAdvanced,
    routerEasy,
    routerSkipped,
    runApplying,
    runFailed,
    runIdle,
    runKept,
    runKeptNoVPN,
    runRolledBack,
    runWaiting,
    serverEasy,
    setupAnswers,
    setupRequest,
} from "@/test/fixtures/setup"
import {
    setupRunInterval,
    useApplySetup,
    useDetect,
    useFirstConnection,
    useMode,
    useNetworkHistory,
    useSetMode,
    useSetWizard,
    useSetup,
    useStartDetect,
} from "../use-setup"

const ok = (data: unknown) => ({ success: true, data }) as never

let client: QueryClient
function wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>
}

beforeEach(() => {
    vi.restoreAllMocks()
    localStorage.clear()
    client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
})

describe("useMode", () => {
    it("follows the server and remembers its answer", async () => {
        vi.spyOn(api, "get").mockResolvedValue(ok(serverEasy))
        const { result } = renderHook(() => useMode(), { wrapper })
        expect(result.current.known).toBe(false)
        await waitFor(() => expect(result.current).toEqual({ role: "server", mode: "easy", known: true }))
        expect(api.get).toHaveBeenCalledWith("/api/v1/setup", expect.any(Number))

        // The next load has it before the server answers.
        client = new QueryClient()
        vi.mocked(api.get).mockReturnValue(new Promise(() => {}))
        const next = renderHook(() => useMode(), { wrapper })
        expect(next.result.current).toEqual({ role: "server", mode: "easy", known: true })
    })

    it("lets the server win over what it remembers", async () => {
        localStorage.setItem("nasnet-panel.mode", JSON.stringify({ role: "router", mode: "advanced" }))
        vi.spyOn(api, "get").mockResolvedValue(ok(routerEasy))
        const { result } = renderHook(() => useMode(), { wrapper })
        expect(result.current.mode).toBe("advanced")
        await waitFor(() => expect(result.current.mode).toBe("easy"))
    })

    it("is Advanced on a backend without /setup, whatever it remembers", async () => {
        localStorage.setItem("nasnet-panel.mode", JSON.stringify({ role: "router", mode: "easy" }))
        vi.spyOn(api, "get").mockRejectedValue(new ApiError("not found", undefined, 404))
        const { result } = renderHook(() => useMode(), { wrapper })
        await waitFor(() => expect(result.current.mode).toBe("advanced"))
        expect(result.current.known).toBe(true)
    })

    it("keeps the last known mode when the panel is only out of reach", async () => {
        localStorage.setItem("nasnet-panel.mode", JSON.stringify({ role: "router", mode: "easy" }))
        vi.spyOn(api, "get").mockRejectedValue(new Error("Failed to fetch"))
        const { result } = renderHook(() => ({ mode: useMode(), query: useSetup() }), { wrapper })
        await waitFor(() => expect(result.current.query.isError).toBe(true))
        expect(result.current.mode.mode).toBe("easy")
    })

    it("is Advanced when the first answer fails and nothing is remembered", async () => {
        localStorage.setItem("nasnet-panel.mode", "{broken")
        vi.spyOn(api, "get").mockRejectedValue(new Error("Failed to fetch"))
        const { result } = renderHook(() => useMode(), { wrapper })
        await waitFor(() => expect(result.current).toEqual({ role: "router", mode: "advanced", known: true }))
    })

    it("changes at once after a switch, without asking again", async () => {
        const get = vi.spyOn(api, "get").mockResolvedValue(ok(routerEasy))
        const put = vi.spyOn(api, "put").mockResolvedValue(ok(routerAdvanced))
        const { result } = renderHook(() => ({ mode: useMode(), set: useSetMode() }), { wrapper })
        await waitFor(() => expect(result.current.mode.mode).toBe("easy"))
        await act(() => result.current.set.mutateAsync("advanced"))
        expect(put).toHaveBeenCalledWith("/api/v1/setup/mode", { mode: "advanced" })
        await waitFor(() => expect(result.current.mode.mode).toBe("advanced"))
        expect(get).toHaveBeenCalledTimes(1)
        expect(localStorage.getItem("nasnet-panel.mode")).toContain("advanced")
    })
})

it("saves the wizard's step and keeps the answer", async () => {
    const put = vi.spyOn(api, "put").mockResolvedValue(ok(routerSkipped))
    const { result } = renderHook(() => useSetWizard(), { wrapper })
    await act(() => result.current.mutateAsync({ wizard: "skipped" }))
    expect(put).toHaveBeenCalledWith("/api/v1/setup/wizard", { wizard: "skipped" })
    expect(client.getQueryData(queryKeys.setupView())).toEqual(routerSkipped)
})

describe("finding the lines", () => {
    it("reads once a second while polling, and not at all without it", async () => {
        vi.useFakeTimers({ shouldAdvanceTime: true })
        try {
            const get = vi.spyOn(api, "get").mockResolvedValue(ok(detectTwoLines))
            const { rerender } = renderHook(({ poll }) => useDetect({ poll }), { wrapper, initialProps: { poll: false } })
            await waitFor(() => expect(get).toHaveBeenCalledTimes(1))
            await act(() => vi.advanceTimersByTimeAsync(3000))
            expect(get).toHaveBeenCalledTimes(1)
            rerender({ poll: true })
            await act(() => vi.advanceTimersByTimeAsync(3000))
            expect(get.mock.calls.length).toBeGreaterThanOrEqual(3)
        } finally {
            vi.useRealTimers()
        }
    })

    it("shows the started check without waiting for the next read", async () => {
        const post = vi.spyOn(api, "post").mockResolvedValue(ok(setupAnswers["POST /network/setup/detect"]))
        const { result } = renderHook(() => useStartDetect(), { wrapper })
        await act(() => result.current.mutateAsync(true))
        expect(post).toHaveBeenCalledWith("/api/v1/network/setup/detect", { force: true })
        expect(client.getQueryData(queryKeys.networkSetupDetect())).toEqual(setupAnswers["POST /network/setup/detect"])
    })
})

describe("the setup run", () => {
    it("is followed until it ends, and longer while the VPN is missing", () => {
        expect(setupRunInterval(undefined)).toBe(1000)
        expect(setupRunInterval(runIdle)).toBe(1000)
        expect(setupRunInterval(runApplying)).toBe(1000)
        expect(setupRunInterval(runWaiting)).toBe(1000)
        expect(setupRunInterval(runKeptNoVPN)).toBe(3000)
        expect(setupRunInterval(runKept)).toBe(false)
        expect(setupRunInterval(runRolledBack)).toBe(false)
        expect(setupRunInterval(runFailed)).toBe(false)
        // Nothing had begun, or not everything is back yet.
        expect(setupRunInterval({ ...runFailed, undo_reason: "", plan_id: 0 })).toBe(false)
        expect(setupRunInterval({ ...runFailed, undo_reason: "" })).toBe(3000)
    })

    it("starts from the answer to apply", async () => {
        const post = vi.spyOn(api, "post").mockResolvedValue(ok(runApplying))
        const { result } = renderHook(() => useApplySetup(), { wrapper })
        await act(() => result.current.mutateAsync(setupRequest))
        expect(post).toHaveBeenCalledWith("/api/v1/network/setup/apply", setupRequest)
        expect(client.getQueryData(queryKeys.networkSetupRun())).toEqual(runApplying)
    })

    it("passes a refusal on with its status", async () => {
        const refused = new ApiError("refused", undefined, 400, { verdicts: [{ rule: "V1", level: "reject", message: "no", field: "wifi.ssid" }] })
        vi.spyOn(api, "post").mockRejectedValue(refused)
        const { result } = renderHook(() => useApplySetup(), { wrapper })
        await act(async () => {
            await expect(result.current.mutateAsync(setupRequest)).rejects.toBe(refused)
        })
    })
})

it("asks for the hours it was given", async () => {
    const get = vi.spyOn(api, "get").mockResolvedValue(ok(setupAnswers["GET /network/history"]))
    renderHook(() => useNetworkHistory(72), { wrapper })
    await waitFor(() => expect(get).toHaveBeenCalledWith("/api/v1/network/history?hours=72"))
})

describe("the first phone", () => {
    it("isn't looked for without a person", () => {
        const get = vi.spyOn(api, "get")
        renderHook(() => useFirstConnection(null), { wrapper })
        expect(get).not.toHaveBeenCalled()
    })

    it("is looked for until it connects", async () => {
        vi.useFakeTimers({ shouldAdvanceTime: true })
        try {
            const get = vi.spyOn(api, "get").mockResolvedValueOnce(ok(firstWaiting)).mockResolvedValue(ok(firstConnected))
            const { result } = renderHook(() => useFirstConnection(1), { wrapper })
            await waitFor(() => expect(result.current.data?.connected).toBe(false))
            expect(get).toHaveBeenCalledWith("/api/v1/setup/server/first?subscription_id=1", expect.any(Number))
            await act(() => vi.advanceTimersByTimeAsync(2100))
            await waitFor(() => expect(result.current.data?.connected).toBe(true))
            await act(() => vi.advanceTimersByTimeAsync(6000))
            expect(get).toHaveBeenCalledTimes(2)
        } finally {
            vi.useRealTimers()
        }
    })
})
