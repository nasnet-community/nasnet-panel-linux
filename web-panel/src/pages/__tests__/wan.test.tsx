import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { screen, waitFor, within } from "@testing-library/react"
import { ApiError } from "@/lib/api"
import { toast } from "@/lib/toast"
import type { AssignRoleRequest, WifiLive } from "@/lib/types/network"
import { applied, dish, fiber, home, iface, interfaces, networkState, radio, routerHealth, spare, uplink, wifiCard } from "@/test/fixtures/network"
import { overviewWorking, routerAdvanced, routerEasy } from "@/test/fixtures/setup"
import { openRouterPage } from "@/test/router-page"

const byHand = { method: "static" as const, static_address: "192.168.1.34/24", static_gateway: "192.168.1.1", gateway_on_link: false, dns_mode: "custom" as const, dns_servers: ["192.0.2.53"], mtu: 1492, mac: "02:aa:bb:cc:dd:ee" }
const dsl = iface({ id: 6, if_name: "enp6s0", key: "k6", role: "wan", slot: "domestic2", label: "DSL" })
const card = (name: string) => screen.getByRole("region", { name })
const dialog = () => screen.getByRole("dialog")
// a plain yes or no: printing the whole dialog on every try takes minutes
const closed = () => waitFor(() => expect(!!screen.queryByRole("dialog")).toBe(false))
const apply = { "POST /network/apply": () => applied() }

beforeEach(() => {
    localStorage.clear()
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} })
    vi.spyOn(toast, "success")
    vi.spyOn(toast, "error")
})
afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
})

describe("WAN in Easy", () => {
    it("shows the lines with what they do, and leaves the rest to Advanced", async () => {
        await openRouterPage("/wan", routerEasy)
        const lines = await screen.findByRole("region", { name: "Internet lines" })
        await within(lines).findByText(/Domestic sites go over it/)
        expect(within(lines).getByText("Home fiber")).toBeVisible()
        expect(within(lines).getByText("192.168.1.34")).toBeVisible()
        expect(within(lines).getByText(/The VPN runs over it/)).toBeVisible()
        expect(screen.queryByText("Order of lines")).not.toBeInTheDocument()
        expect(screen.queryByText("Force down")).not.toBeInTheDocument()
    })

    it("changes a line without touching what only Advanced shows", async () => {
        const line = { ...fiber, wan: byHand }
        const { user, sent } = await openRouterPage("/wan", routerEasy, { ...apply, "GET /network/interfaces": [line, dish, home, spare] })
        await user.click(await screen.findByRole("button", { name: "Change Home fiber" }))
        expect(within(dialog()).queryByLabelText("Packet size")).not.toBeInTheDocument()
        expect(within(dialog()).queryByLabelText("MAC address")).not.toBeInTheDocument()
        const gateway = within(dialog()).getByLabelText("Gateway")
        await user.clear(gateway)
        await user.type(gateway, "192.168.1.254")
        await user.click(within(dialog()).getByRole("button", { name: "Save" }))
        await user.click(await within(dialog()).findByRole("button", { name: "Save" }))
        await within(dialog()).findByRole("timer")
        const req = sent("POST /network/apply")[0] as AssignRoleRequest
        expect(req).toMatchObject({ interface_id: 1, role: "wan", slot: "domestic", wan: { ...byHand, static_gateway: "192.168.1.254" } })
    })

    it("calls a home port by the name it was given", async () => {
        await openRouterPage("/wan", routerEasy, { "GET /network/interfaces": [fiber, dish, { ...home, label: "Living room" }, spare] })
        const ports = await screen.findByRole("region", { name: "Ports" })
        expect(await within(ports).findByText("Living room")).toBeInTheDocument()
        expect(within(ports).getAllByText(/^Home network, /)[0]).toBeInTheDocument()
    })

    it("only renames when nothing else changed, and says so", async () => {
        const { user, sent } = await openRouterPage("/wan", routerEasy, { "PUT /network/interfaces/k1": null })
        await user.click(await screen.findByRole("button", { name: "Change Home fiber" }))
        const name = within(dialog()).getByLabelText("Name")
        await user.clear(name)
        await user.type(name, "Fiber")
        await user.click(within(dialog()).getByRole("button", { name: "Save" }))
        await closed()
        expect(sent("PUT /network/interfaces/k1")).toEqual([{ label: "Fiber" }])
        expect(sent("POST /network/plan")).toHaveLength(0)
        expect(toast.success).toHaveBeenCalledWith("Fiber is saved")
    })

    it("moves a line to another port, and takes its name along once that is kept", async () => {
        const { user, sent } = await openRouterPage("/wan", routerEasy, { ...apply, "PUT /network/interfaces/k1": null, "PUT /network/interfaces/k4": null })
        await user.click(await screen.findByRole("button", { name: "Change Home fiber" }))
        await user.click(within(dialog()).getByRole("combobox", { name: "Port" }))
        await user.click(await screen.findByRole("option", { name: "enp4s0, no cable" }))
        await user.click(within(dialog()).getByRole("button", { name: "Save" }))
        expect(await screen.findByText("Move Home fiber to enp4s0?")).toBeVisible()
        await user.click(await within(dialog()).findByRole("button", { name: "Save" }))
        await user.click(await within(dialog()).findByRole("button", { name: "Keep it" }))
        await closed()
        expect(sent("POST /network/apply")[0]).toMatchObject({ interface_id: 4, role: "wan", slot: "domestic", evict_id: 1 })
        expect(sent("PUT /network/interfaces/k4")).toEqual([{ label: "Home fiber" }])
        expect(sent("PUT /network/interfaces/k1")).toEqual([{ label: "" }])
    })

    it("names the wrong field instead of sending it", async () => {
        const { user, sent } = await openRouterPage("/wan", routerEasy)
        await user.click(await screen.findByRole("button", { name: "Change Home fiber" }))
        await user.click(within(dialog()).getByRole("radio", { name: "Manual IP" }))
        await user.type(within(dialog()).getByLabelText("IP address"), "192.168.1.300")
        await user.click(within(dialog()).getByRole("button", { name: "Save" }))
        expect(within(dialog()).getByLabelText("IP address")).toBeInvalid()
        expect(within(dialog()).getByText("Use an address like 192.168.1.10.")).toBeVisible()
        expect(sent("POST /network/plan")).toHaveLength(0)
    })

    it("adds a line on a free port, after the ones in use", async () => {
        const { user, sent } = await openRouterPage("/wan", routerEasy, apply)
        await user.click(await screen.findByRole("button", { name: "Add a line" }))
        await user.click(within(dialog()).getByRole("radio", { name: "Domestic sites" }))
        await user.type(within(dialog()).getByLabelText("Name"), "DSL")
        await user.click(within(dialog()).getByRole("button", { name: "Next" }))
        await user.click(await within(dialog()).findByRole("button", { name: "Add line" }))
        await within(dialog()).findByRole("timer")
        expect(sent("POST /network/apply")[0]).toMatchObject({ interface_id: 4, role: "wan", slot: "domestic2", wan: { method: "dhcp4", mtu: 0, mac: "" } })
    })

    it("says so when there is no port for another line", async () => {
        const { user } = await openRouterPage("/wan", routerEasy, { "GET /network/interfaces": [fiber, dish, home, wifiCard] })
        await user.click(await screen.findByRole("button", { name: "Add a line" }))
        expect(within(dialog()).getByText(/Every port is in use/)).toBeVisible()
        expect(within(dialog()).queryByRole("button", { name: "Next" })).not.toBeInTheDocument()
    })

    it("asks before it removes a line", async () => {
        const { user, sent } = await openRouterPage("/wan", routerEasy, apply)
        await user.click(await screen.findByRole("button", { name: "Change Home fiber" }))
        await user.click(within(dialog()).getByRole("button", { name: "Remove line" }))
        expect(await screen.findByText("Domestic sites no longer go over it, and enp1s0 is free again.")).toBeVisible()
        expect(sent("POST /network/apply")).toHaveLength(0)
        await user.click(await within(dialog()).findByRole("button", { name: "Remove line" }))
        await within(dialog()).findByRole("timer")
        expect(sent("POST /network/apply")[0]).toMatchObject({ interface_id: 1, role: "unassigned", slot: "" })
    })

    it("gives an unused port to the home network", async () => {
        const { user, sent } = await openRouterPage("/wan", routerEasy, apply)
        await user.click(await screen.findByRole("button", { name: "Use enp4s0 for home" }))
        await user.click(await within(dialog()).findByRole("button", { name: "Use for home" }))
        await within(dialog()).findByRole("timer")
        expect(sent("POST /network/apply")[0]).toMatchObject({ interface_id: 4, role: "lan_member", master_id: 3 })
    })
})

describe("Wi-Fi from two cards", () => {
    const second = iface({ id: 8, if_name: "wlp6s0", key: "k8", phy: "phy1", role: "lan_member", source: "wifi_pci", speed_mbit: 0 })
    const mine = radio()
    const other = (follows_id: number) => radio({ if_name: "wlp6s0", key: "k8", phy: "phy1", interface_id: 8, config: { ...mine.config!, id: 2, interface_id: 8, band: "2g", follows_id } })
    const with2 = (radios: unknown) => ({ "GET /network/interfaces": [...interfaces, second], "GET /network/wifi/radios": radios })
    const ports = () => within(card("Ports"))

    it.each([["Easy", routerEasy], ["Advanced", routerAdvanced]])("is one Wi-Fi in %s, with both names and one place to change it", async (_, view) => {
        const { client } = await openRouterPage("/wan", view, with2([mine, other(1)]))
        expect(await screen.findByText("wlp5s0, wlp6s0")).toBeVisible()
        await waitFor(() => expect(client.isFetching()).toBe(0))
        expect(ports().queryByText("wlp6s0")).not.toBeInTheDocument()
        expect(ports().queryByRole("button", { name: /wlp/ })).not.toBeInTheDocument()
        expect(ports().getAllByRole("link", { name: "Open WIFI" })).toHaveLength(1)
    })

    it.each<[WifiLive["state"], string]>([["failed", "Wi-Fi isn't working"], ["starting", "Wi-Fi is starting"], ["off", "Wi-Fi is off"]])("says so in Ports when it is %s", async (state, words) => {
        const home = { ...overviewWorking.home, wifi_live: { state, reason: "" as const, network: "" } }
        await openRouterPage("/wan", routerEasy, { "GET /network/overview": { ...overviewWorking, home } })
        await screen.findByText("wlp5s0")
        expect(await ports().findByText(words)).toBeVisible()
    })

    it("leaves a card that isn't part of it changeable in Advanced", async () => {
        await openRouterPage("/wan", routerAdvanced, with2([mine, other(0)]))
        expect(await screen.findByRole("button", { name: "Change wlp6s0" })).toBeVisible()
        expect(ports().getByText("wlp5s0")).toBeVisible()
    })
})

describe("WAN in Advanced", () => {
    const two = { "GET /network/interfaces": [fiber, dsl, dish, home, spare, wifiCard] }

    it("shows every check of a line and its gateway", async () => {
        await openRouterPage("/wan", routerAdvanced)
        const lines = await screen.findByRole("region", { name: "Internet lines" })
        expect(await within(lines).findByText("14 ms")).toBeVisible()
        expect(within(lines).getByText("192.168.1.1")).toBeVisible()
        expect(within(lines).getAllByText("Gateway")).toHaveLength(2)
    })

    it("saves the packet size, the MAC and the DNS servers of a line", async () => {
        const { user, sent } = await openRouterPage("/wan", routerAdvanced, apply)
        await user.click(await screen.findByRole("button", { name: "Change Home fiber" }))
        await user.type(within(dialog()).getByLabelText("Packet size"), "1492")
        await user.type(within(dialog()).getByLabelText("MAC address"), "02:aa:bb:cc:dd:ee")
        await user.click(within(dialog()).getByRole("combobox", { name: "Names of domestic sites" }))
        await user.click(await screen.findByRole("option", { name: "Ask my own DNS servers" }))
        await user.type(within(dialog()).getByLabelText("DNS server"), "192.0.2.53")
        await user.click(within(dialog()).getByRole("button", { name: "Save" }))
        await user.click(await within(dialog()).findByRole("button", { name: "Save" }))
        await within(dialog()).findByRole("timer")
        expect(sent("POST /network/apply")[0]).toMatchObject({ wan: { mtu: 1492, mac: "02:aa:bb:cc:dd:ee", dns_mode: "custom", dns_servers: ["192.0.2.53"] } })
    })

    it("saves a line's checks without stopping its internet", async () => {
        const { user, sent } = await openRouterPage("/wan", routerAdvanced, { "PUT /settings/bulk": null })
        await user.click(await screen.findByRole("button", { name: "Change Home fiber" }))
        const loss = within(dialog()).getByLabelText(/Checks fail more than/)
        await user.clear(loss)
        await user.type(loss, "40")
        await user.click(within(dialog()).getByRole("button", { name: "Save" }))
        await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Home fiber is saved"))
        expect(sent("POST /network/plan")).toHaveLength(0)
    })

    it("puts the backup line first", async () => {
        const { user, sent } = await openRouterPage("/wan", routerAdvanced, { ...apply, ...two })
        const order = await screen.findByRole("region", { name: "Order of lines" })
        expect(within(order).getByRole("button", { name: "Use Home fiber earlier" })).toBeDisabled()
        await user.click(within(order).getByRole("button", { name: "Use DSL earlier" }))
        await user.click(await within(dialog()).findByRole("button", { name: "Change the order" }))
        await within(dialog()).findByRole("timer")
        expect(sent("POST /network/apply")).toEqual([expect.objectContaining({ interface_id: 1, role: "wan", slot: "domestic3" })])
    })

    it("turns the VPN as a last way out on and off", async () => {
        const { user, calls } = await openRouterPage("/wan", routerAdvanced, { "GET /settings": { router: [{ key: "router_failover_domestic_to_vpn", value: "true" }] }, "PUT /settings/bulk": null })
        const last = await screen.findByRole("switch", { name: "Use the VPN for domestic sites when no line works" })
        await waitFor(() => expect(last).toBeChecked())
        await user.click(last)
        await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Domestic sites never use the VPN"))
        expect(JSON.stringify(calls.filter((c) => c.key.startsWith("PUT")))).toContain('"router_failover_domestic_to_vpn","value":"false"')
    })

    it("gives a port another job in two steps when it has one already", async () => {
        const { user, sent } = await openRouterPage("/wan", routerAdvanced, apply)
        await user.click(await screen.findByRole("button", { name: "Change Home fiber" }))
        await user.click(within(dialog()).getByRole("button", { name: "Use this port for something else" }))
        await user.click(await within(dialog()).findByRole("combobox", { name: "Used for" }))
        await user.click(await screen.findByRole("option", { name: "Managing this router" }))
        await user.click(within(dialog()).getByRole("button", { name: "Save" }))
        expect(await within(dialog()).findByText(/Otherwise enp1s0 stays unused/)).toBeVisible()
        await user.click(await within(dialog()).findByRole("button", { name: "Save" }))
        await waitFor(() => expect(sent("POST /network/apply")).toHaveLength(2))
        expect(sent("POST /network/apply")).toEqual([
            expect.objectContaining({ interface_id: 1, role: "unassigned" }),
            expect.objectContaining({ interface_id: 1, role: "mgmt" }),
        ])
    })

    it("shows what the card is, for a port nobody uses too", async () => {
        const { user } = await openRouterPage("/wan", routerAdvanced)
        await user.click(await screen.findByRole("button", { name: "Change enp4s0" }))
        expect(within(dialog()).getByText("PCIe Ethernet, igc")).toBeVisible()
        expect(within(dialog()).getByText("02:00:00:00:00:01")).toBeVisible()
    })
})

describe("forcing a line", () => {
    const force = { "PUT /network/uplinks/enp1s0/force": { state: "down" } }
    const control = async () => within(await screen.findByRole("region", { name: "Internet lines" })).findByLabelText("Use of Home fiber")

    it("asks before a line goes down, and says what that costs", async () => {
        const { user, sent } = await openRouterPage("/wan", routerAdvanced, force)
        await user.click(within(await control()).getByRole("radio", { name: "Force down" }))
        expect(await screen.findByText(/you lose it and have to undo this at home/)).toBeVisible()
        expect(sent("PUT /network/uplinks/enp1s0/force")).toHaveLength(0)
        await user.click(screen.getByRole("button", { name: "Force it down" }))
        await waitFor(() => expect(sent("PUT /network/uplinks/enp1s0/force")).toEqual([{ state: "down" }]))
        expect(toast.success).toHaveBeenCalledWith("Home fiber is not used until you set it back")
    })

    it("promises the panel only when another domestic line can take over", async () => {
        const { user } = await openRouterPage("/wan", routerAdvanced, { "GET /network/interfaces": [...interfaces, dsl] })
        await user.click(within(await control()).getByRole("radio", { name: "Force down" }))
        expect(await screen.findByText(/the panel still answers there/)).toBeVisible()
    })

    it("doesn't ask on the way back, and says when it fails", async () => {
        const { user } = await openRouterPage("/wan", routerAdvanced, {
            "GET /network/health": { ...routerHealth, uplinks: [uplink({ verdict: "forced-down", force_state: "down" }), routerHealth.uplinks[1]] },
            "PUT /network/uplinks/enp1s0/force": new ApiError("busy", undefined, 409),
        })
        expect(await screen.findByText("Forced down")).toBeVisible()
        await user.click(within(await control()).getByRole("radio", { name: "Auto" }))
        await waitFor(() => expect(toast.error).toHaveBeenCalledWith("That didn't work", { description: "busy" }))
    })
})

describe("a line that dropped", () => {
    const dropped = uplink({ verdict: "no-internet", internet: "down", via: "pool" })

    it.each([["Easy", routerEasy], ["Advanced", routerAdvanced]])("says in %s where its sites go now", async (_, view) => {
        await openRouterPage("/wan", view, { "GET /network/health": { ...routerHealth, uplinks: [dropped, routerHealth.uplinks[1]] } })
        expect(await screen.findByText(/Domestic sites go over the VPN for now/)).toBeVisible()
        expect(within(card("Internet lines")).getAllByText(/^No internet/)[0]).toBeVisible()
    })
})

it("sends a router that isn't set up to the wizard", async () => {
    await openRouterPage("/wan", routerEasy, { "GET /network/state": { ...networkState, takeover_done: false }, "GET /network/interfaces": [iface()] })
    expect(await screen.findByRole("link", { name: "Set it up" })).toHaveAttribute("href", "/setup")
    expect(screen.getByText(/No internet line yet/)).toBeVisible()
})
