import { renderHook } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { ApiError } from "@/lib/api"
import { getNetworkState } from "@/lib/api/network"
import { useAuthStore } from "@/store/auth-store"
import { hasUnsavedInput, isLoadError, recoverPage, reloadPage, useHoldReload, type LoadState } from "../page-load"

vi.mock("@/lib/api/network", () => ({ getNetworkState: vi.fn() }))

const html = () => new Response("<html>", { headers: { "Content-Type": "text/html; charset=utf-8" } })
const reload = vi.fn()
const answer = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>()
let said: LoadState[]
let stop = () => {}
const start = (saving = () => false) => { stop = recoverPage((s) => { said.push(s) }, saving) }
const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms)
const at = (pathname: string) => vi.stubGlobal("location", { pathname, search: "", reload })
const pending = (id: number) => vi.mocked(getNetworkState).mockResolvedValue({ success: true, data: { pending_plan_id: id } } as never)

beforeEach(() => {
    vi.useFakeTimers()
    said = []
    reload.mockReset()
    answer.mockReset().mockImplementation(async () => html())
    vi.stubGlobal("fetch", answer)
    at("/nodes")
    sessionStorage.clear()
    useAuthStore.setState({ isAuthenticated: true })
    pending(0)
})
afterEach(() => {
    stop()
    document.body.innerHTML = ""
    vi.unstubAllGlobals()
    vi.useRealTimers()
})

describe("isLoadError", () => {
    it("knows what Vite reports, whatever the browser calls it", () => {
        const error = new TypeError("some words")
        expect(isLoadError(error)).toBe(false)
        window.dispatchEvent(Object.assign(new Event("vite:preloadError"), { payload: error }))
        expect(isLoadError(error)).toBe(true)
    })

    it.each([
        "Failed to fetch dynamically imported module: https://192.0.2.1/assets/nodes-a.js",
        "error loading dynamically imported module: https://192.0.2.1/assets/nodes-a.js",
        "Importing a module script failed.",
    ])("knows %s", (text) => expect(isLoadError(new TypeError(text))).toBe(true))

    it("leaves a page's own errors alone", () => {
        expect(isLoadError(new TypeError("x is undefined"))).toBe(false)
        expect(isLoadError(null)).toBe(false)
    })
})

describe("recoverPage", () => {
    it("reloads at once when the panel answers, as after an update", async () => {
        start()
        await wait(0)
        expect(reload).toHaveBeenCalledTimes(1)
        await wait(60_000)
        expect(reload).toHaveBeenCalledTimes(1)
    })

    it("waits for the panel to come back, and says so when it takes long", async () => {
        answer.mockRejectedValue(new TypeError("Failed to fetch"))
        start()
        await wait(4000)
        expect(said.at(-1)).toBe("wait")
        await wait(14_000)
        expect(said.at(-1)).toBe("away")
        expect(reload).not.toHaveBeenCalled()
        answer.mockImplementation(async () => html())
        await wait(2000)
        expect(reload).toHaveBeenCalledTimes(1)
    })

    it.each([
        ["an error", () => new Response("", { status: 502, headers: { "Content-Type": "text/html" } })],
        ["the restore's JSON", () => Response.json({ success: false }, { status: 503 })],
        ["something else", () => Response.json({})],
    ])("doesn't reload into %s", async (_, res) => {
        answer.mockImplementation(async () => res())
        start()
        await wait(6000)
        expect(reload).not.toHaveBeenCalled()
    })

    it("reloads a page once, and asks when it fails again", async () => {
        start()
        await wait(0)
        stop()
        start() // the page after the reload
        await wait(60_000)
        expect(reload).toHaveBeenCalledTimes(1)
        expect(said).toEqual(["again"])
    })

    it("may reload another page, and the same one much later", async () => {
        start()
        await wait(0)
        at("/hosts")
        start()
        await wait(0)
        expect(reload).toHaveBeenCalledTimes(2)
        at("/nodes")
        await wait(11 * 60_000)
        start()
        await wait(0)
        expect(reload).toHaveBeenCalledTimes(3)
    })

    it("never reloads by itself where it can't remember that it did", async () => {
        vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new Error("off") })
        start()
        await wait(10_000)
        vi.restoreAllMocks()
        expect(reload).not.toHaveBeenCalled()
        expect(said).toEqual(["again"])
    })

    it("asks while something typed is on the page, and leaves it to the person from there", async () => {
        document.body.innerHTML = "<input>"
        const input = document.querySelector("input")!
        input.dispatchEvent(new Event("input", { bubbles: true }))
        start()
        await wait(0)
        expect(said).toEqual(["unsaved"])
        input.remove() // saved, perhaps still on its way
        await wait(30_000)
        expect(reload).not.toHaveBeenCalled()
        expect(hasUnsavedInput()).toBe(false)
    })

    it("asks while a page holds it", async () => {
        const { rerender } = renderHook(({ on }) => useHoldReload(on), { initialProps: { on: true } })
        start()
        await wait(0)
        expect(said).toEqual(["unsaved"])
        expect(reload).not.toHaveBeenCalled()
        rerender({ on: false })
        expect(hasUnsavedInput()).toBe(false)
    })

    it("asks while a network change waits, and goes on once that is settled", async () => {
        pending(7)
        start()
        await wait(6000)
        expect(said.at(-1)).toBe("change")
        expect(reload).not.toHaveBeenCalled()
        pending(0)
        await wait(2000)
        expect(reload).toHaveBeenCalledTimes(1)
    })

    it("reloads the wizard while its change waits, because that is where it gets kept", async () => {
        pending(7)
        at("/setup/keep")
        start()
        await wait(0)
        expect(reload).toHaveBeenCalledTimes(1)
    })

    it("asks nothing about the network where there is none to change", async () => {
        vi.mocked(getNetworkState).mockRejectedValue(new ApiError("not found", undefined, 404))
        start()
        await wait(0)
        expect(reload).toHaveBeenCalledTimes(1)

        vi.mocked(getNetworkState).mockClear()
        useAuthStore.setState({ isAuthenticated: false })
        at("/login")
        start()
        await wait(0)
        expect(reload).toHaveBeenCalledTimes(2)
        expect(getNetworkState).not.toHaveBeenCalled()
    })

    it("waits when the panel goes away between two questions", async () => {
        vi.mocked(getNetworkState).mockRejectedValueOnce(new Error("Failed to fetch"))
        start()
        await wait(0)
        expect(said).toEqual(["wait"])
        await wait(2000)
        expect(reload).toHaveBeenCalledTimes(1)
    })

    it("lets a save finish first", async () => {
        let saving = true
        start(() => saving)
        await wait(4000)
        expect(reload).not.toHaveBeenCalled()
        saving = false
        await wait(2000)
        expect(reload).toHaveBeenCalledTimes(1)
    })

    it("stops when the person goes to another page", async () => {
        answer.mockRejectedValue(new TypeError("Failed to fetch"))
        start()
        await wait(0)
        stop()
        answer.mockImplementation(async () => html())
        await wait(60_000)
        expect(reload).not.toHaveBeenCalled()
    })
})

it("fetches files again that the browser remembers as missing", async () => {
    const entry = (name: string, responseStatus: number) => ({ name, responseStatus })
    vi.stubGlobal("performance", { getEntriesByType: () => [entry("https://192.0.2.1/x/assets/nodes-a.js", 404), entry("https://192.0.2.1/x/assets/b.js", 200), entry("https://192.0.2.1/x/api/v1/network", 404)] })
    await reloadPage()
    expect(answer.mock.calls.map(([url, init]) => [url, init?.cache])).toEqual([["https://192.0.2.1/x/assets/nodes-a.js", "reload"]])
    expect(reload).toHaveBeenCalledTimes(1)
})
