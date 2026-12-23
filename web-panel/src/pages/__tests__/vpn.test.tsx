import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { act, screen, waitFor, within } from "@testing-library/react"
import { ApiError } from "@/lib/api"
import { toast } from "@/lib/toast"
import type { VPNProfile } from "@/lib/types/network"
import type { NetworkOverview, OverviewVPN } from "@/lib/types/setup"
import { applied, frankfurt, nasnetReady, nasnetVPN, networkState, tunnel, vpnStatus } from "@/test/fixtures/network"
import { overviewWorking, routerAdvanced, routerEasy } from "@/test/fixtures/setup"
import { openRouterPage } from "@/test/router-page"

const PROFILES = "GET /network/vpn/profiles"
const OVERVIEW = "GET /network/overview"
const NASNET = "GET /network/vpn/nasnet"
const STATUS = "GET /network/vpn/status"
const dialog = () => screen.getByRole("dialog")
// a plain yes or no: printing the whole dialog on every try is slow
const closed = () => waitFor(() => expect(!!screen.queryByRole("dialog")).toBe(false))

const seen = (id: number, name: string, state: OverviewVPN["state"], over: Partial<OverviewVPN> = {}): OverviewVPN => ({ ...overviewWorking.vpns[0], id, name, state, ...over })
const overview = (vpns: OverviewVPN[], over: Partial<NetworkOverview> = {}): NetworkOverview => ({ ...overviewWorking, vpns, ...over })
const off = (p: VPNProfile): VPNProfile => ({ ...p, enabled: false })
const on = (p: VPNProfile): VPNProfile => ({ ...p, enabled: true })
const working = { [OVERVIEW]: overview([seen(1, "NasNet VPN", "in_use")]) }
const both = {
    [PROFILES]: [nasnetVPN, on(frankfurt)],
    [STATUS]: vpnStatus([tunnel(), tunnel({ profile_id: 2, name: "Frankfurt", if_name: "nasnet-wg1", position: 1, in_pool: false })]),
    [OVERVIEW]: overview([seen(1, "NasNet VPN", "in_use"), seen(2, "Frankfurt", "spare")]),
}
let plan = 10
const flips = Object.fromEntries([1, 2].flatMap((id) => ["enable", "disable", "use"].map((what) => [`POST /network/vpn/profiles/${id}/${what}`, () => applied(plan++)])))
const flipped = (calls: { key: string }[]) => calls.map((c) => c.key).filter((k) => /\/((en|dis)able|use)$/.test(k)).map((k) => k.replace("POST /network/vpn/profiles/", ""))

beforeEach(() => {
    localStorage.clear()
    plan = 10
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} })
    vi.spyOn(toast, "success")
    vi.spyOn(toast, "error")
})
afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
})

describe("what the page says first", () => {
    it("names the VPN that works, its server and what went through it", async () => {
        await openRouterPage("/vpn", routerEasy, { [OVERVIEW]: overview([seen(1, "NasNet VPN", "in_use", { place: "", server: "192.0.2.77:443", today_rx: 2 * 1024 ** 3, today_tx: 1024 ** 3 })]) })
        expect(await screen.findByRole("heading", { name: "NasNet VPN is working" })).toBeVisible()
        expect(screen.getByText("192.0.2.77")).toBeVisible()
        expect(screen.getByText("2.0 GB down, 1.0 GB up")).toBeVisible()
    })

    it("says when it tries again after a drop, and tries now when asked", async () => {
        const { user, sent } = await openRouterPage("/vpn", routerEasy, {
            [OVERVIEW]: overview([seen(1, "NasNet VPN", "down")], { state: "vpn_down", vpn_retry: { next_try_unix: new Date(2026, 11, 22, 21, 42).getTime() / 1000, every_seconds: 120 } }),
            "POST /network/vpn/retry": { next_try_unix: 1, every_seconds: 120 },
        })
        expect(await screen.findByRole("heading", { name: "NasNet VPN isn't working" })).toBeVisible()
        expect(screen.getByText("Foreign sites are blocked until it is back.")).toBeVisible()
        expect(screen.getByText("At 21:42")).toBeVisible()
        await user.click(screen.getByRole("button", { name: "Reconnect" }))
        await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Connecting again"))
        expect(sent("POST /network/vpn/retry")).toHaveLength(1)
    })

    it("says so when it can't try again", async () => {
        const { user } = await openRouterPage("/vpn", routerEasy, { ...working, "POST /network/vpn/retry": new ApiError("no VPN is on", undefined, 409) })
        await user.click(await screen.findByRole("button", { name: "Reconnect" }))
        await waitFor(() => expect(toast.error).toHaveBeenCalledWith("That didn't save", { description: "no VPN is on" }))
    })

    it("blames the line when that is what dropped", async () => {
        await openRouterPage("/vpn", routerEasy, { [OVERVIEW]: overview([seen(1, "NasNet VPN", "down")]), [STATUS]: vpnStatus([tunnel({ connected: false })], { uplinks: [{ slot: "secondary", if_name: "enp2s0", label: "Starlink", key: "k2", up: false }] }) })
        expect(await screen.findByText(/The line under it is down/)).toBeVisible()
    })

    it("never says a drop is an open way out", async () => {
        await openRouterPage("/vpn", routerEasy, working)
        const card = await screen.findByRole("region", { name: "If the VPN drops" })
        expect(within(card).getByText("Foreign sites are blocked")).toBeVisible()
        expect(within(card).getByText("Domestic sites keep working")).toBeVisible()
    })

    it("doesn't promise domestic sites without a domestic line", async () => {
        await openRouterPage("/vpn", routerEasy, { ...working, "GET /network/state": { ...networkState, uplinks: networkState.uplinks.slice(1) } })
        expect(await screen.findByText("Domestic sites stop too")).toBeVisible()
    })
})

describe("an own VPN in Easy", () => {
    it("goes on in place of NasNet VPN, in one change", async () => {
        const { user, calls } = await openRouterPage("/vpn", routerEasy, { ...working, ...flips })
        await user.click(await screen.findByRole("switch", { name: "Frankfurt" }))
        expect(within(dialog()).getByText(/Foreign sites go through it instead of NasNet VPN/)).toBeVisible()
        expect(flipped(calls)).toEqual([])
        await user.click(within(dialog()).getByRole("button", { name: "Use it" }))
        await user.click(await within(dialog()).findByRole("button", { name: "Keep it" }))
        await closed()
        expect(flipped(calls)).toEqual(["2/use"])
        expect(calls.filter((c) => c.key === "POST /network/confirm").map((c) => c.body)).toEqual([{ plan_id: 10 }])
        expect(toast.success).toHaveBeenCalledWith("Foreign sites go through Frankfurt")
    })

    it("goes on before the other goes off on a panel without that one change", async () => {
        const { user, calls } = await openRouterPage("/vpn", routerEasy, { ...working, ...flips, "POST /network/vpn/profiles/2/use": new ApiError("not found", undefined, 404) })
        await user.click(await screen.findByRole("switch", { name: "Frankfurt" }))
        await user.click(within(dialog()).getByRole("button", { name: "Use it" }))
        await user.click(await within(dialog()).findByRole("button", { name: "Keep it" }))
        await closed()
        expect(flipped(calls)).toEqual(["2/use", "2/enable", "1/disable"])
    })

    it("gives NasNet VPN its place back when it goes off", async () => {
        const { user, calls } = await openRouterPage("/vpn", routerEasy, { [PROFILES]: [off(nasnetVPN), on(frankfurt)], [OVERVIEW]: overview([seen(2, "Frankfurt", "in_use")]), ...flips })
        await user.click(await screen.findByRole("switch", { name: "Frankfurt" }))
        await user.click(within(dialog()).getByRole("button", { name: "Turn off" }))
        await within(dialog()).findByRole("timer")
        expect(flipped(calls)).toEqual(["1/use"])
    })

    it("warns that nothing is left when there is no NasNet VPN", async () => {
        const { user, calls } = await openRouterPage("/vpn", routerEasy, { [PROFILES]: [on(frankfurt)], [NASNET]: { ...nasnetReady, status: "none", profile_id: undefined }, [OVERVIEW]: overview([seen(2, "Frankfurt", "in_use")]), ...flips })
        await user.click(await screen.findByRole("switch", { name: "Frankfurt" }))
        expect(within(dialog()).getByText(/foreign sites are blocked until you turn one on/)).toBeVisible()
        await user.click(within(dialog()).getByRole("button", { name: "Turn off" }))
        await within(dialog()).findByRole("timer")
        expect(flipped(calls)).toEqual(["2/disable"])
    })
})

describe("NasNet VPN", () => {
    it("is offered on a router that never got it", async () => {
        const { user, sent } = await openRouterPage("/vpn", routerEasy, { [PROFILES]: [], [NASNET]: { status: "none", supported: true, enabled: false }, [OVERVIEW]: overview([]), "POST /network/vpn/nasnet/claim": { status: "getting", supported: true, enabled: false } })
        expect(await screen.findByRole("heading", { name: "No VPN is on" })).toBeVisible()
        await user.click(await screen.findByRole("button", { name: "Get NasNet VPN" }))
        await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Asking for NasNet VPN"))
        expect(sent("POST /network/vpn/nasnet/claim")).toHaveLength(1)
    })

    it("says why it didn't come, and can be given up", async () => {
        const { user, sent } = await openRouterPage("/vpn", routerEasy, { [PROFILES]: [], [NASNET]: { status: "failed", supported: true, enabled: false, reason: "The service is busy." }, [OVERVIEW]: overview([]), "DELETE /network/vpn/nasnet": null })
        expect(await screen.findByText("The service is busy.")).toBeVisible()
        expect(screen.getByRole("button", { name: "Try now" })).toBeVisible()
        await user.click(screen.getByRole("button", { name: "Stop trying" }))
        await waitFor(() => expect(sent("DELETE /network/vpn/nasnet")).toHaveLength(1))
    })

    it("can be turned off, and has no delete button in either state", async () => {
        const { user, calls } = await openRouterPage("/vpn", routerAdvanced, { ...both, ...flips })
        await user.click(await screen.findByRole("button", { name: "Change NasNet VPN" }))
        expect(within(dialog()).getByText("The router renews its keys and servers by itself.")).toBeVisible()
        expect(within(dialog()).queryByRole("button", { name: "Delete" })).not.toBeInTheDocument()
        await user.click(within(dialog()).getByRole("button", { name: "Turn off" }))
        expect(await screen.findByText("Foreign sites go through Frankfurt then.")).toBeVisible()
        await user.click(within(dialog()).getByRole("button", { name: "Turn off" }))
        await within(dialog()).findByRole("timer")
        expect(flipped(calls)).toEqual(["1/disable"])
    })

    it("keeps its config when somebody renames it while it is off", async () => {
        const { user, sent } = await openRouterPage("/vpn", routerAdvanced, { [PROFILES]: [off(nasnetVPN), on(frankfurt)], [OVERVIEW]: overview([]), "PUT /network/vpn/profiles/1": nasnetVPN })
        await user.click(await screen.findByRole("button", { name: "Change NasNet VPN" }))
        expect(within(dialog()).queryByRole("button", { name: "Delete" })).not.toBeInTheDocument()
        expect(within(dialog()).queryByLabelText("WireGuard config or link")).not.toBeInTheDocument()
        await user.type(within(dialog()).getByLabelText("Name"), " 2")
        await user.click(within(dialog()).getByRole("button", { name: "Save" }))
        await closed()
        expect(sent("PUT /network/vpn/profiles/1")).toEqual([{ name: "NasNet VPN 2" }])
    })
})

describe("adding an own VPN", () => {
    const LINK = "wireguard://key@198.51.100.24:51820?publickey=abc&address=10.66.0.2/32#Berlin"
    const read = { config: { private_key: "", address: "10.66.0.2/32", peer: { public_key: "abc", endpoint: "198.51.100.24:51820", allowed_ips: ["0.0.0.0/0"] }, suggested_name: "Berlin" }, verdicts: [] }
    const parse = { "POST /network/vpn/parse": () => Response.json({ success: true, data: read.config, verdicts: [] }) }

    it.each([["Easy", routerEasy], ["Advanced", routerAdvanced]])("opens once from /vpn?add=1 in %s, and leaves a clean address", async (_, view) => {
        const { user, router } = await openRouterPage("/vpn?add=1", view, working)
        expect(await screen.findByRole("heading", { name: "Add a VPN" })).toBeVisible()
        await waitFor(() => expect(router.state.location.search).toBe(""))
        await user.click(within(dialog()).getByRole("button", { name: "Cancel" }))
        await closed()
        // and again when somebody asks again
        await act(() => router.navigate("/vpn?add=1"))
        expect(await screen.findByRole("heading", { name: "Add a VPN" })).toBeVisible()
        await waitFor(() => expect(router.state.location.search).toBe(""))
    })

    it("takes a wireguard:// link in the same box, and its name with it", async () => {
        const { user, sent } = await openRouterPage("/vpn", routerEasy, { ...working, ...parse, "POST /network/vpn/profiles": frankfurt })
        await user.click(await screen.findByRole("button", { name: "Add a VPN" }))
        await user.click(within(dialog()).getByLabelText("WireGuard config or link"))
        await user.paste(LINK)
        expect(await within(dialog()).findByText("198.51.100.24:51820")).toBeVisible()
        expect(within(dialog()).getByLabelText("Name")).toHaveValue("Berlin")
        await user.click(within(dialog()).getByRole("button", { name: "Add" }))
        await closed()
        expect(sent("POST /network/vpn/parse")).toEqual([{ raw: LINK }])
        expect(sent("POST /network/vpn/profiles")).toEqual([{ name: "Berlin", raw: LINK }])
        expect(toast.success).toHaveBeenCalledWith("Berlin is added. Turn it on to use it.")
    })

    it("says what is wrong with a text it can't read", async () => {
        const { user } = await openRouterPage("/vpn", routerEasy, { ...working, "POST /network/vpn/parse": new ApiError("no [Peer] section", undefined, 400) })
        await user.click(await screen.findByRole("button", { name: "Add a VPN" }))
        await user.click(within(dialog()).getByLabelText("WireGuard config or link"))
        await user.paste("hello")
        expect(await within(dialog()).findByText("no [Peer] section")).toBeVisible()
    })

    it("can be filled in by hand in Advanced", async () => {
        const { user, sent } = await openRouterPage("/vpn", routerAdvanced, { ...working, "POST /network/vpn/keypair": { private_key: "made-private", public_key: "made-public" }, "POST /network/vpn/profiles": frankfurt })
        await user.click(await screen.findByRole("button", { name: "Add a VPN" }))
        await user.type(within(dialog()).getByLabelText("Name"), "Berlin")
        await user.click(within(dialog()).getByRole("radio", { name: "By hand" }))
        await user.click(within(dialog()).getByRole("button", { name: "Add" }))
        expect(within(dialog()).getByText(/Fill in the key/)).toBeVisible()
        await user.click(within(dialog()).getByRole("button", { name: "Make a new key" }))
        expect(await within(dialog()).findByText("made-public")).toBeVisible()
        await user.type(within(dialog()).getByLabelText("Server"), "198.51.100.24:51820")
        await user.type(within(dialog()).getByLabelText("Address in the VPN"), "10.66.0.2/32")
        await user.type(within(dialog()).getByLabelText("Server's public key"), "abc")
        await user.click(within(dialog()).getByRole("button", { name: "Add" }))
        await closed()
        expect(sent("POST /network/vpn/profiles")[0]).toMatchObject({ name: "Berlin", config: { private_key: "made-private", address: "10.66.0.2/32", peer: { endpoint: "198.51.100.24:51820", public_key: "abc" } } })
    })
})

describe("changing an own VPN", () => {
    it("asks to turn it off first when it is on", async () => {
        const { user } = await openRouterPage("/vpn", routerAdvanced, both)
        await user.click(await screen.findByRole("button", { name: "Change Frankfurt" }))
        expect(within(dialog()).getByText("Turn it off first to change it.")).toBeVisible()
        expect(within(dialog()).getByLabelText("Name")).toBeDisabled()
        expect(within(dialog()).queryByRole("button", { name: "Delete" })).not.toBeInTheDocument()
    })

    it("is deleted only while it is off, and only after asking", async () => {
        const { user, sent } = await openRouterPage("/vpn", routerEasy, { ...working, "DELETE /network/vpn/profiles/2": null })
        await user.click(await screen.findByRole("button", { name: "Change Frankfurt" }))
        await user.click(within(dialog()).getByRole("button", { name: "Delete" }))
        const question = await screen.findByRole("dialog", { name: "Delete Frankfurt?" })
        expect(sent("DELETE /network/vpn/profiles/2")).toHaveLength(0)
        await user.click(within(question).getByRole("button", { name: "Delete" }))
        await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Frankfurt is deleted"))
    })

    it("leaves one it can't read nothing but delete", async () => {
        const { user } = await openRouterPage("/vpn", routerAdvanced, { ...working, [PROFILES]: [nasnetVPN, { ...frankfurt, unreadable: "the key is damaged" }] })
        expect(await screen.findByRole("switch", { name: "Frankfurt" })).toBeDisabled()
        await user.click(screen.getByRole("button", { name: "Change Frankfurt" }))
        expect(within(dialog()).getByRole("button", { name: "Delete" })).toBeVisible()
        expect(within(dialog()).queryByRole("button", { name: "Save" })).not.toBeInTheDocument()
    })
})

describe("the pool in Advanced", () => {
    const list = () => screen.findByRole("region", { name: "VPNs" })

    it("adds a second one next to the first, without a swap", async () => {
        const { user, calls } = await openRouterPage("/vpn", routerAdvanced, { ...working, ...flips })
        await user.click(within(await list()).getByRole("switch", { name: "Frankfurt" }))
        expect(within(dialog()).getByText("It goes to the end of the list and waits as a spare.")).toBeVisible()
        await user.click(within(dialog()).getByRole("button", { name: "Turn on" }))
        await within(dialog()).findByRole("timer")
        expect(flipped(calls)).toEqual(["2/enable"])
    })

    it("changes how they share the work, and explains the way in use", async () => {
        const { user, sent } = await openRouterPage("/vpn", routerAdvanced, { ...both, "PATCH /network/vpn/pool/strategy": null })
        expect(within(await list()).getByText(/The first that works is used/)).toBeVisible()
        await user.click(screen.getByRole("radio", { name: "Share evenly" }))
        await waitFor(() => expect(toast.success).toHaveBeenCalledWith("The VPNs share the traffic"))
        expect(sent("PATCH /network/vpn/pool/strategy")).toEqual([{ strategy: "spread" }])
    })

    it("offers no choice between VPNs when only one is on", async () => {
        await openRouterPage("/vpn", routerAdvanced, working)
        await list()
        expect(screen.queryByRole("radio", { name: "Share evenly" })).not.toBeInTheDocument()
        expect(screen.queryByRole("button", { name: /earlier/ })).not.toBeInTheDocument()
    })

    it("sends the whole new order, and stops at the ends", async () => {
        const { user, sent } = await openRouterPage("/vpn", routerAdvanced, { ...both, "PATCH /network/vpn/pool/order": null })
        await list()
        for (const b of screen.getAllByRole("button", { name: "Use NasNet VPN earlier" })) expect(b).toBeDisabled()
        await user.click(screen.getAllByRole("button", { name: "Use Frankfurt earlier" })[0])
        await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Frankfurt is number 1 now"))
        expect(sent("PATCH /network/vpn/pool/order")).toEqual([{ ids: [2, 1] }])
    })

    it("has no order when they share or race", async () => {
        await openRouterPage("/vpn", routerAdvanced, { ...both, [STATUS]: vpnStatus([tunnel()], { strategy: "spread" }) })
        await list()
        expect(screen.queryByRole("button", { name: /earlier/ })).not.toBeInTheDocument()
    })

    it("pins a VPN to a line, and says when that is refused", async () => {
        let refuse = false
        const { user, sent } = await openRouterPage("/vpn", routerAdvanced, { ...both, "PATCH /network/vpn/profiles/1/transport": () => (refuse ? new ApiError("line is gone", undefined, 409) : null) })
        const line = within(await list()).getByRole("combobox", { name: "Line for NasNet VPN" })
        expect(line).toHaveTextContent("Automatic, Starlink")
        await user.click(line)
        await user.click(await screen.findByRole("option", { name: "Starlink" }))
        await waitFor(() => expect(toast.success).toHaveBeenCalledWith("NasNet VPN stays on Starlink"))
        expect(sent("PATCH /network/vpn/profiles/1/transport")).toEqual([{ uplink_key: "k2" }])
        refuse = true
        await user.click(line)
        await user.click(await screen.findByRole("option", { name: "Starlink" }))
        await waitFor(() => expect(toast.error).toHaveBeenCalledWith("That didn't save", { description: "line is gone" }))
    })

    it("lets the router pick the line again", async () => {
        const { user, sent } = await openRouterPage("/vpn", routerAdvanced, { ...both, [PROFILES]: [{ ...nasnetVPN, transport_uplink: "k2" }, on(frankfurt)], "PATCH /network/vpn/profiles/1/transport": null })
        await user.click(within(await list()).getByRole("combobox", { name: "Line for NasNet VPN" }))
        await user.click(await screen.findByRole("option", { name: "Automatic" }))
        await waitFor(() => expect(sent("PATCH /network/vpn/profiles/1/transport")).toEqual([{ uplink_key: "" }]))
    })

    it("holds still while a change waits to be kept", async () => {
        await openRouterPage("/vpn", routerAdvanced, { ...both, "GET /network/state": { ...networkState, pending_plan_id: 4, confirm_deadline_unix: 86_400, confirm_seconds_left: 60 } })
        await list()
        for (const b of screen.getAllByRole("button", { name: "Use Frankfurt earlier" })) expect(b).toBeDisabled()
        expect(screen.getByRole("combobox", { name: "Line for NasNet VPN" })).toBeDisabled()
    })

    it("shows the checks and saves when a VPN counts as slow", async () => {
        const { user, calls } = await openRouterPage("/vpn", routerAdvanced, { ...working, "PUT /settings/bulk": null })
        const checks = await screen.findByRole("region", { name: "Connection checks" })
        expect(await within(checks).findByText("73 ms")).toBeVisible()
        const limit = within(checks).getByLabelText(/Call a VPN slow/)
        await waitFor(() => expect(limit).toBeEnabled())
        await user.clear(limit)
        await user.type(limit, "40{Enter}")
        await waitFor(() => expect(toast.success).toHaveBeenCalledWith("A VPN counts as slow above 40%"))
        expect(JSON.stringify(calls.filter((c) => c.key.startsWith("PUT")))).toContain('"router_degraded_loss_pct_foreign","value":"40"')
    })
})

it("says so when the VPNs can't be read", async () => {
    await openRouterPage("/vpn", routerEasy, { [PROFILES]: new ApiError("boom", undefined, 500) })
    expect(await screen.findByText(/The VPNs can't be read/)).toBeVisible()
})
