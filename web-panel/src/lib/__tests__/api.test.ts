import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { api } from "@/lib/api"
import { useAuthStore } from "@/store/auth-store"

const page = { pathname: "/setup", origin: "http://localhost", href: "http://localhost/setup" }
const refused = () => Response.json({ success: false, error: "expired" }, { status: 401 })

/** Everything says the token is over, and the refresh ends like this. */
function refreshing(answer: () => Promise<Response>) {
    vi.stubGlobal("fetch", vi.fn(async (url: string) => (url.endsWith("/auth/refresh") ? answer() : refused())))
}
const lost: [string, () => Promise<Response>][] = [
    ["the network is gone", async () => { throw new TypeError("Failed to fetch") }],
    ["the router restarts", async () => new Response("Bad gateway", { status: 502 })],
]

beforeEach(() => {
    vi.stubGlobal("location", { ...page })
    vi.spyOn(console, "error").mockImplementation(() => {})
})
afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
})

const ways: [string, () => Promise<unknown>][] = [
    ["get", () => api.get("/api/v1/setup")],
    ["getRaw", () => api.getRaw("/api/v1/settings")],
    ["postForm", () => api.postForm("/api/v1/backup", new FormData())],
    ["putRaw", () => api.putRaw("/api/v1/updates", "x")],
]
const ends = (p: Promise<unknown>) => Promise.race([p.then(() => "ok", () => "failed"), new Promise((r) => setTimeout(r, 20, "leaves"))])

it.each(ways)("%s stays on the page when the refresh gets lost", async (_, ask) => {
    for (const [, answer] of lost) {
        refreshing(answer)
        expect(await ends(ask())).toBe("failed")
        expect(window.location.href).toBe(page.href)
    }
})

it.each(ways)("%s leads to the login page when the refresh is refused", async (_, ask) => {
    refreshing(async () => refused())
    expect(await ends(ask())).toBe("leaves")
    expect(window.location.href).toMatch(/\/login$/)
})

it.each(lost)("keeps somebody signed in when the page opens and %s", async (_, answer) => {
    useAuthStore.setState({ user: { id: 1 } as never, isAuthenticated: true, isLoading: true })
    refreshing(answer)
    await useAuthStore.getState().checkAuth()
    expect(useAuthStore.getState()).toMatchObject({ isAuthenticated: true, isLoading: false, user: { id: 1 } })
})

it("signs out on a real no", async () => {
    // the login page doesn't lead anywhere, so the answer comes through
    vi.stubGlobal("location", { ...page, pathname: "/login" })
    useAuthStore.setState({ user: { id: 1 } as never, isAuthenticated: true, isLoading: true })
    refreshing(async () => refused())
    await useAuthStore.getState().checkAuth()
    expect(useAuthStore.getState()).toMatchObject({ isAuthenticated: false, isLoading: false, user: null })
})
