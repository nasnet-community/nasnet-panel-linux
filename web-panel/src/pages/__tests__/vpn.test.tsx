import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { act, screen, waitFor, within } from "@testing-library/react"
import { ApiError } from "@/lib/api"
import { toast } from "@/lib/toast"
import type { VPNProfile, VPNRole } from "@/lib/types/network"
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
const on = (p: VPNProfile, role?: VPNRole): VPNProfile => ({ ...p, enabled: true, role })
type User = Awaited<ReturnType<typeof openRouterPage>>["user"]
/** Picks something from the menu of one VPN. */
const pick = async (user: User, vpn: string, item: string) => {
    await user.click(await screen.findByRole("button", { name: `More for ${vpn}` }))
    await user.click(await screen.findByRole("menuitem", { name: item }))
}
const working = { [OVERVIEW]: overview([seen(1, "NasNet VPN", "in_use")]) }
const both = {
    [PROFILES]: [on(nasnetVPN, "primary"), on(frankfurt, "backup1")],
    [STATUS]: vpnStatus([tunnel(), tunnel({ profile_id: 2, name: "Frankfurt", if_name: "nasnet-wg1", position: 1, in_pool: false })]),
    [OVERVIEW]: overview([seen(1, "NasNet VPN", "in_use"), seen(2, "Frankfurt", "spare")]),
}
const sharing = { [STATUS]: vpnStatus([tunnel()], { strategy: "spread" }) }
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
    it("joins NasNet VPN as a backup, or in the role somebody picks", async () => {
        const { user, calls } = await openRouterPage("/vpn", routerEasy, { ...working, ...flips, [PROFILES]: [on(nasnetVPN, "primary"), { ...frankfurt, next_role: "backup1" }] })
        await user.click(await screen.findByRole("switch", { name: "Frankfurt" }))
        expect(within(dialog()).getByRole("radio", { name: "Backup 1" })).toBeChecked()
        expect(within(dialog()).queryByRole("radio", { name: "Backup 2" })).not.toBeInTheDocument()
        expect(within(dialog()).getByText("It waits, and takes over when the primary is down.")).toBeVisible()
        await user.click(within(dialog()).getByRole("radio", { name: "Primary" }))
        expect(within(dialog()).getByText("Foreign sites go through it. The others move one place down.")).toBeVisible()
        await user.click(within(dialog()).getByRole("button", { name: "Turn on" }))
        await user.click(await within(dialog()).findByRole("button", { name: "Keep it" }))
        await closed()
        expect(calls.filter((c) => c.key.endsWith("/enable"))).toEqual([expect.objectContaining({ key: "POST /network/vpn/profiles/2/enable", body: { role: "primary" } })])
        expect(toast.success).toHaveBeenCalledWith("Frankfurt is on")
    })

    it("shows roles once there are two, and none for a single one", async () => {
        await openRouterPage("/vpn", routerEasy, both)
        expect(await screen.findByRole("button", { name: "Failover role of Frankfurt: Backup 1" })).toBeVisible()
        expect(screen.queryByRole("radio", { name: "Share evenly" })).not.toBeInTheDocument()
    })

    it("goes on in place of NasNet VPN in a home whose VPNs share the traffic", async () => {
        const { user, calls } = await openRouterPage("/vpn", routerEasy, { ...working, ...sharing, ...flips })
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
        const { user, calls } = await openRouterPage("/vpn", routerEasy, { ...working, ...sharing, ...flips, "POST /network/vpn/profiles/2/use": new ApiError("not found", undefined, 404) })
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

    it("can be turned off while another one is on", async () => {
        const { user, calls } = await openRouterPage("/vpn", routerAdvanced, { ...both, ...flips })
        await user.click(await screen.findByRole("switch", { name: "NasNet VPN" }))
        expect(await screen.findByText("Foreign sites go through Frankfurt then.")).toBeVisible()
        await user.click(within(dialog()).getByRole("button", { name: "Turn off" }))
        await within(dialog()).findByRole("timer")
        expect(flipped(calls)).toEqual(["1/disable"])
    })

    it.each([["on", on], ["off", off]])("keeps its config when somebody renames it while it is %s", async (_, is) => {
        const { user, sent } = await openRouterPage("/vpn", routerAdvanced, { [PROFILES]: [is(nasnetVPN), on(frankfurt)], [OVERVIEW]: overview([]), "PUT /network/vpn/profiles/1": nasnetVPN })
        await pick(user, "NasNet VPN", "Edit")
        expect(within(dialog()).getByText("The router renews its keys and servers by itself.")).toBeVisible()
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
        expect(router.state.location.hash).toBe("#vpn")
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
    it("saves only what is on the screen, not what was typed in the other tab", async () => {
        const { user, sent } = await openRouterPage("/vpn", routerAdvanced, { ...working, [PROFILES]: [on(nasnetVPN, "primary"), frankfurt], "PUT /network/vpn/profiles/2": frankfurt })
        await pick(user, "Frankfurt", "Edit")
        await user.click(within(dialog()).getByRole("radio", { name: "By hand" }))
        await user.clear(within(dialog()).getByLabelText("Server"))
        await user.type(within(dialog()).getByLabelText("Server"), "198.51.100.99:51820")
        await user.click(within(dialog()).getByRole("radio", { name: "Config or link" }))
        await user.click(within(dialog()).getByRole("button", { name: "Save" }))
        await closed()
        expect(sent("PUT /network/vpn/profiles/2")).toEqual([expect.objectContaining({ config: frankfurt.config })])
    })

    it("sends a new config of one that is on as a change to keep", async () => {
        const mine = on({ ...frankfurt, config: { ...frankfurt.config, private_key: "p", address: "10.66.0.2/32", peer: { ...frankfurt.config.peer, public_key: "abc" } } }, "backup1")
        const { user, sent } = await openRouterPage("/vpn", routerAdvanced, { ...both, [PROFILES]: [on(nasnetVPN, "primary"), mine], "PUT /network/vpn/profiles/2": () => Response.json({ success: true, data: frankfurt, apply: applied(31) }) })
        await pick(user, "Frankfurt", "Edit")
        expect(within(dialog()).getByText("It is on. A new config makes it connect again.")).toBeVisible()
        await user.click(within(dialog()).getByRole("radio", { name: "By hand" }))
        await user.clear(within(dialog()).getByLabelText("Server"))
        await user.type(within(dialog()).getByLabelText("Server"), "198.51.100.99:51820")
        await user.click(within(dialog()).getByRole("button", { name: "Save" }))
        expect(await within(dialog()).findByText(/It connects again with the new config/)).toBeVisible()
        expect(sent("PUT /network/vpn/profiles/2")).toHaveLength(0)
        // back to the form with everything still in it
        await user.click(within(dialog()).getByRole("button", { name: "Back" }))
        expect(within(dialog()).getByLabelText("Server")).toHaveValue("198.51.100.99:51820")
        await user.click(within(dialog()).getByRole("button", { name: "Save" }))
        await user.click(within(dialog()).getByRole("button", { name: "Save" }))
        await user.click(await within(dialog()).findByRole("button", { name: "Keep it" }))
        await closed()
        expect(sent("PUT /network/vpn/profiles/2")).toEqual([expect.objectContaining({ name: "Frankfurt", config: expect.objectContaining({ peer: expect.objectContaining({ endpoint: "198.51.100.99:51820" }) }) })])
        expect(sent("POST /network/confirm")).toEqual([{ plan_id: 31 }])
        expect(toast.success).toHaveBeenCalledWith("Frankfurt is saved")
    })

    it("only renames one that is on without stopping it", async () => {
        const { user, sent } = await openRouterPage("/vpn", routerEasy, { ...both, "PUT /network/vpn/profiles/2": { ...frankfurt, name: "Berlin" } })
        await pick(user, "Frankfurt", "Edit")
        await user.clear(within(dialog()).getByLabelText("Name"))
        await user.type(within(dialog()).getByLabelText("Name"), "Berlin")
        await user.click(within(dialog()).getByRole("button", { name: "Save" }))
        await closed()
        expect(sent("PUT /network/vpn/profiles/2")).toHaveLength(1)
        expect(sent("POST /network/confirm")).toHaveLength(0)
    })

    it("is deleted only after asking", async () => {
        const { user, sent } = await openRouterPage("/vpn", routerEasy, { ...working, "DELETE /network/vpn/profiles/2": null })
        await pick(user, "Frankfurt", "Delete")
        const question = await screen.findByRole("dialog", { name: "Delete Frankfurt?" })
        expect(sent("DELETE /network/vpn/profiles/2")).toHaveLength(0)
        await user.click(within(question).getByRole("button", { name: "Delete" }))
        await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Frankfurt is deleted"))
    })

    it("is deleted while it is on in a change that can be undone", async () => {
        const { user, sent } = await openRouterPage("/vpn", routerAdvanced, { ...both, "DELETE /network/vpn/profiles/1": applied(41) })
        await pick(user, "NasNet VPN", "Delete")
        expect(within(dialog()).getByText(/Foreign sites go through Frankfurt then.*You can get it again later/)).toBeVisible()
        await user.click(within(dialog()).getByRole("button", { name: "Delete" }))
        await user.click(await within(dialog()).findByRole("button", { name: "Put it back now" }))
        await closed()
        expect(sent("DELETE /network/vpn/profiles/1")).toHaveLength(1)
        expect(sent("POST /network/rollback")).toHaveLength(1)
    })

    it("warns that nothing is left when the last one goes", async () => {
        const { user } = await openRouterPage("/vpn", routerEasy, working)
        await pick(user, "NasNet VPN", "Delete")
        expect(within(dialog()).getByText(/foreign sites are blocked until you turn one on/)).toBeVisible()
    })

    it("leaves one it can't read nothing but delete", async () => {
        const { user } = await openRouterPage("/vpn", routerAdvanced, { ...working, [PROFILES]: [nasnetVPN, { ...frankfurt, unreadable: "the key is damaged" }] })
        expect(await screen.findByRole("switch", { name: "Frankfurt" })).toBeDisabled()
        await user.click(screen.getByRole("button", { name: "More for Frankfurt" }))
        expect(await screen.findByRole("menuitem", { name: "Delete" })).toBeVisible()
        expect(screen.queryByRole("menuitem", { name: "Edit" })).not.toBeInTheDocument()
    })
})

describe("the traffic of a VPN", () => {
    const counted = { ...both, [OVERVIEW]: overview([seen(1, "NasNet VPN", "in_use", { total_rx: 10 * 1024 ** 3, total_tx: 2 * 1024 ** 3, total_since: "2026-12-03T18:20:00Z", today_rx: 1024 ** 3, today_tx: 0 }), seen(2, "Frankfurt", "spare", { total_rx: 0, total_tx: 0 })]) }

    it("is the total, with today next to it in Advanced", async () => {
        await openRouterPage("/vpn", routerAdvanced, counted)
        expect(await screen.findByText("12.0 GB")).toBeVisible()
        expect(screen.getByText("1.0 GB today")).toBeVisible()
    })

    it.each([["Easy", routerEasy], ["Advanced", routerAdvanced]])("goes back to zero only after asking, in %s", async (_, view) => {
        const { user, sent } = await openRouterPage("/vpn", view, { ...counted, "POST /network/vpn/profiles/1/traffic/reset": null })
        await pick(user, "NasNet VPN", "Reset traffic counter")
        const question = await screen.findByRole("dialog", { name: "Reset traffic counter" })
        expect(within(question).getByText(/10\.0 GB down, 2\.0 GB up since/)).toBeVisible()
        expect(sent("POST /network/vpn/profiles/1/traffic/reset")).toHaveLength(0)
        await user.click(within(question).getByRole("button", { name: "Reset" }))
        await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Traffic of "NasNet VPN" reset'))
    })

    it("says so when the reset didn't work", async () => {
        const { user } = await openRouterPage("/vpn", routerEasy, { ...counted, "POST /network/vpn/profiles/1/traffic/reset": new ApiError("disk full", undefined, 500) })
        await pick(user, "NasNet VPN", "Reset traffic counter")
        await user.click(await screen.findByRole("button", { name: "Reset" }))
        await waitFor(() => expect(toast.error).toHaveBeenCalledWith("That didn't save", { description: "disk full" }))
    })
})

describe("roles", () => {
    const three = { ...both, [PROFILES]: [on(nasnetVPN, "primary"), on(frankfurt, "backup1"), { ...on(frankfurt, "backup2"), id: 3, name: "Oslo" }] }

    it.each([["Easy", routerEasy], ["Advanced", routerAdvanced]])("trade places in %s, and both new ones are named", async (_, view) => {
        const { user, sent } = await openRouterPage("/vpn", view, { ...three, "PATCH /network/vpn/profiles/3/role": null })
        await user.click(await screen.findByRole("button", { name: "Failover role of Oslo: Backup 2" }))
        expect(screen.getAllByRole("menuitemradio")).toHaveLength(3)
        expect(screen.getByRole("menuitemradio", { name: /Backup 2/, checked: true })).toBeVisible()
        await user.click(screen.getByRole("menuitemradio", { name: /^Primary.*NasNet VPN has it now/ }))
        await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Oslo is now Primary", { description: "NasNet VPN is now Backup 2" }))
        expect(sent("PATCH /network/vpn/profiles/3/role")).toEqual([{ role: "primary" }])
    })

    it("say why a change was refused", async () => {
        const { user } = await openRouterPage("/vpn", routerEasy, { ...three, "PATCH /network/vpn/profiles/2/role": new ApiError("turn this VPN on first", undefined, 400) })
        await user.click(await screen.findByRole("button", { name: "Failover role of Frankfurt: Backup 1" }))
        await user.click(screen.getByRole("menuitemradio", { name: /^Primary/ }))
        await waitFor(() => expect(toast.error).toHaveBeenCalledWith("That didn't save", { description: "turn this VPN on first" }))
    })

    it("aren't there when the VPNs share or race", async () => {
        await openRouterPage("/vpn", routerAdvanced, { ...both, ...sharing, [PROFILES]: [nasnetVPN, on(frankfurt)] })
        await screen.findByRole("radio", { name: "Share evenly" })
        expect(screen.queryByRole("button", { name: /Failover role/ })).not.toBeInTheDocument()
    })
})

describe("the pool in Advanced", () => {
    const list = () => screen.findByRole("region", { name: "Starlink Masking VPN Client" })

    it("adds a second one next to the first, without a swap", async () => {
        const { user, calls } = await openRouterPage("/vpn", routerAdvanced, { ...working, ...flips })
        await user.click(within(await list()).getByRole("switch", { name: "Frankfurt" }))
        expect(within(dialog()).getByText("It waits, and takes over when the primary is down.")).toBeVisible()
        await user.click(within(dialog()).getByRole("button", { name: "Turn on" }))
        await within(dialog()).findByRole("timer")
        expect(flipped(calls)).toEqual(["2/enable"])
    })

    it("changes how they share the work, and explains the way in use", async () => {
        const { user, sent, calls } = await openRouterPage("/vpn", routerAdvanced, { ...both, "PATCH /network/vpn/pool/strategy": null })
        expect(within(await list()).getByText(/The first that works is used/)).toBeVisible()
        const read = () => calls.filter((c) => c.key === PROFILES).length
        const before = read()
        await user.click(screen.getByRole("radio", { name: "Share evenly" }))
        await waitFor(() => expect(toast.success).toHaveBeenCalledWith("The VPNs share the traffic"))
        expect(sent("PATCH /network/vpn/pool/strategy")).toEqual([{ strategy: "spread" }])
        // the roles come with the profiles, and sharing has none
        await waitFor(() => expect(read()).toBeGreaterThan(before))
    })

    it("offers no choice between VPNs when only one is on", async () => {
        await openRouterPage("/vpn", routerAdvanced, working)
        await list()
        expect(screen.queryByRole("radio", { name: "Share evenly" })).not.toBeInTheDocument()
        expect(screen.queryByRole("button", { name: /Failover role/ })).not.toBeInTheDocument()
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
        expect(screen.getByRole("button", { name: "Failover role of Frankfurt: Backup 1" })).toBeDisabled()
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
