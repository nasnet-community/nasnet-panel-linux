import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { act, screen, waitFor, within } from "@testing-library/react"
import { fakeMotion, ghosts, lessMotion } from "@/components/motion/__tests__/fake"
import { dish, fiber, forward, frankfurt, home, iface, nasnetVPN, routerHealth, uplink, wifiCard } from "@/test/fixtures/network"
import { routerAdvanced } from "@/test/fixtures/setup"
import { openRouterPage } from "@/test/router-page"

let motion: ReturnType<typeof fakeMotion>
beforeEach(() => {
    localStorage.clear()
    motion = fakeMotion()
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} })
})
afterEach(() => {
    motion.stop()
    vi.restoreAllMocks()
})

/** Opens a page. What it returns makes the router say something else, and the page ask again. */
async function openOn(path: string, key: string, first: unknown) {
    let now = first
    const { client } = await openRouterPage(path, routerAdvanced, { [key]: () => now })
    return async (next: unknown) => { now = next; await act(() => client.refetchQueries()) }
}
const nobodyReaches = () => {
    expect(ghosts().length).toBeGreaterThan(0)
    for (const g of ghosts()) {
        expect(g).toHaveAttribute("aria-hidden", "true")
        expect(g).toHaveAttribute("inert")
    }
}

// jsdom has no layout: every row is 40 high and stands under the ones before it
const stack = () => vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    const top = this.matches("li") ? [...this.parentElement!.children].indexOf(this) * 40 : 0
    return { left: 0, top, width: 100, height: 40, right: 100, bottom: top + 40, x: 0, y: top, toJSON: () => "" }
})

describe("the lists of the router's pages", () => {
    it("moves the VPNs that trade places, and keeps what was in focus", async () => {
        stack()
        const on = (p: typeof nasnetVPN, priority: number) => ({ ...p, enabled: true, priority })
        const tell = await openOn("/vpn", "GET /network/vpn/profiles", [on(nasnetVPN, 0), on(frankfurt, 1)])
        const row = (name: string) => within(screen.getByRole("region", { name: "Starlink Masking VPN Client" })).getByRole("switch", { name }).closest("li")!
        await screen.findByRole("switch", { name: "Frankfurt" })
        const [first, second] = [row("NasNet VPN"), row("Frankfurt")]
        within(second).getByRole("switch").focus()

        await tell([on(nasnetVPN, 1), on(frankfurt, 0)])
        await waitFor(() => expect(first.previousElementSibling).toBe(second))
        expect([row("NasNet VPN"), row("Frankfurt")]).toEqual([first, second])
        expect(within(second).getByRole("switch")).toHaveFocus()
        expect(motion.of(first).at(-1)!.frames[0].translate).toBe("0px -40px")
        expect(motion.of(second).at(-1)!.frames[0].translate).toBe("0px 40px")
        expect(first.parentElement!.querySelectorAll(":scope > [data-ghost]")).toHaveLength(0)
    })

    it("lets a port forward go at once for anyone who can't see it leave", async () => {
        const tell = await openOn("/lan", "GET /network/port-forwards", [forward(), forward({ id: 2, dport: 25565, comment: "Game server" })])
        await screen.findByText(/Port 25565/)
        const left = screen.getByText(/Port 8080/).closest("li")!

        await tell([forward({ id: 2, dport: 25565, comment: "Game server" })])
        await waitFor(() => expect(left).not.toBeInTheDocument())
        expect(screen.queryByRole("switch", { name: /8080/ })).not.toBeInTheDocument()
        nobodyReaches()
        act(motion.end)
        expect(ghosts()).toHaveLength(0)
        expect(screen.queryByText(/Port 8080/)).not.toBeInTheDocument()
    })

    it("opens a new line in its place and leaves the others alone", async () => {
        const backup = iface({ id: 4, if_name: "enp4s0", key: "k4", role: "wan", slot: "domestic2", label: "Mobile internet" })
        const tell = await openOn("/wan", "GET /network/interfaces", [fiber, dish, home, wifiCard])
        const lines = await screen.findByRole("region", { name: "Internet lines" })
        const row = (name: string) => within(lines).getByRole("button", { name: `Change ${name}` }).closest("li")!
        const old = row("Home fiber")

        await tell([fiber, dish, home, backup, wifiCard])
        await within(lines).findByRole("button", { name: "Change Mobile internet" })
        expect(motion.of(row("Mobile internet")).some((p) => p.frames[0].height === "0px")).toBe(true)
        expect(row("Home fiber")).toBe(old)
        expect(motion.of(old)).toHaveLength(0)
    })
})

describe("words that change by themselves", () => {
    const down = { ...routerHealth, uplinks: [uplink({ verdict: "no-internet", internet: "down", via: "pool" }), routerHealth.uplinks[1]] }

    it("says a line's new state once, with the old one only as a picture", async () => {
        const tell = await openOn("/wan", "GET /network/health", routerHealth)
        const lines = await screen.findByRole("region", { name: "Internet lines" })
        await waitFor(() => expect(within(lines).getAllByText(/^Working/)).toHaveLength(2))

        await tell(down)
        await within(lines).findAllByText(/^No internet/)
        expect(within(lines).getAllByText(/^Working/).filter((el) => !el.closest("[data-ghost]"))).toHaveLength(1)
        nobodyReaches()
        act(motion.end)
        expect(within(lines).getAllByText(/^Working/)).toHaveLength(1)
    })

    it("is simply there with less motion", async () => {
        lessMotion()
        const tell = await openOn("/wan", "GET /network/health", routerHealth)
        const lines = await screen.findByRole("region", { name: "Internet lines" })
        await tell(down)
        await within(lines).findAllByText(/^No internet/)
        expect(motion.played).toHaveLength(0)
        expect(ghosts()).toHaveLength(0)
    })
})
