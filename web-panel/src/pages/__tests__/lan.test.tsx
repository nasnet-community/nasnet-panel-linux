import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { screen, waitFor, within } from "@testing-library/react"
import { ApiError } from "@/lib/api"
import { toast } from "@/lib/toast"
import type { PortForward } from "@/lib/types/network"
import { applied, device, devices, forward, lan } from "@/test/fixtures/network"
import { routerAdvanced, routerEasy } from "@/test/fixtures/setup"
import { openRouterPage } from "@/test/router-page"

const card = (name: string | RegExp) => screen.findByRole("region", { name })
const dialog = () => screen.getByRole("dialog")
// a plain yes or no: printing the whole dialog on every try is slow
const closed = () => waitFor(() => expect(!!screen.queryByRole("dialog")).toBe(false))
const FORWARDS = "GET /network/port-forwards"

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

describe("devices at home", () => {
    it("lists in Easy who is connected, what they use now, and nobody else", async () => {
        await openRouterPage("/lan", routerEasy)
        const list = await card("2 devices connected")
        expect(within(list).getByText("Living room TV")).toBeVisible()
        expect(within(list).getByText("18.2 Mb/s")).toBeVisible()
        expect(within(list).getByText("someones-phone")).toBeVisible()
        expect(within(list).getByText("quiet")).toBeVisible()
        expect(within(list).queryByText("Garage camera")).not.toBeInTheDocument()
        expect(within(list).queryByText("02:11:22:33:44:01")).not.toBeInTheDocument()
    })

    it("adds in Advanced who left, and what a device says about itself", async () => {
        await openRouterPage("/lan", routerAdvanced, { "GET /network/lan/devices": { ...devices, devices: [device({ vendor: "LG Electronics" }), ...devices.devices.slice(1)] } })
        const list = await card("2 devices connected")
        expect(within(list).getByText("Garage camera")).toBeVisible()
        expect(within(list).getByText("2 hours ago")).toBeVisible()
        expect(within(list).getByText("calls itself tv, LG Electronics")).toBeVisible()
        expect(within(list).getAllByText("02:11:22:33:44:01")).not.toHaveLength(0)
    })

    it("renames in place, once", async () => {
        const { user, sent } = await openRouterPage("/lan", routerEasy, { "PUT /network/lan/devices/02%3A11%3A22%3A33%3A44%3A01/label": null })
        await user.click(await screen.findByRole("button", { name: "Rename Living room TV" }))
        const field = screen.getByLabelText("Name for Living room TV")
        await user.clear(field)
        await user.type(field, "TV{Enter}")
        await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Name saved"))
        expect(sent("PUT /network/lan/devices/02%3A11%3A22%3A33%3A44%3A01/label")).toEqual([{ label: "TV" }])
    })

    it("leaves a name alone on Escape", async () => {
        const { user, calls } = await openRouterPage("/lan", routerEasy)
        await user.click(await screen.findByRole("button", { name: "Rename Living room TV" }))
        await user.type(screen.getByLabelText("Name for Living room TV"), "x{Escape}")
        expect(screen.getByRole("button", { name: "Rename Living room TV" })).toBeVisible()
        expect(calls.some((c) => c.key.startsWith("PUT"))).toBe(false)
    })

    // Tomorrow it has another address, and the name would stay with the old one.
    it("doesn't offer a name to a device that hides its address, and says why", async () => {
        const { user } = await openRouterPage("/lan", routerEasy)
        await user.click(await screen.findByRole("button", { name: "Why someones-phone can't get a name" }))
        expect(await screen.findByText(/uses a new one each time it joins/)).toBeVisible()
        expect(screen.queryByRole("button", { name: "Rename someones-phone" })).not.toBeInTheDocument()
    })

    it("says what is missing instead of showing a short list as the whole one", async () => {
        await openRouterPage("/lan", routerEasy, { "GET /network/lan/devices": { ...devices, leases_ok: false } })
        expect(await screen.findByText(/Names and devices that left are missing/)).toBeVisible()
        expect(screen.getByText("Living room TV")).toBeVisible()
    })

    it("tells an empty home from a list it can't read", async () => {
        await openRouterPage("/lan", routerEasy, { "GET /network/lan/devices": { ...devices, devices: [] } })
        expect(await screen.findByText(/No device is connected/)).toBeVisible()
    })

    it("says so when the list can't be read", async () => {
        await openRouterPage("/lan", routerEasy, { "GET /network/lan/devices": new ApiError("boom", undefined, 500) })
        expect(await screen.findByText(/Can't tell which devices are connected/)).toBeVisible()
        expect(screen.queryByText(/No device is connected/)).not.toBeInTheDocument()
    })
})

describe("the home network", () => {
    const save = { "PUT /network/lan": () => applied() }

    it("moves its address and range together in Easy, and keeps the rest", async () => {
        const { user, sent } = await openRouterPage("/lan", routerEasy, save)
        await user.click(await screen.findByRole("button", { name: "Change This router" }))
        expect(within(dialog()).queryByLabelText("Hours a device keeps its address")).not.toBeInTheDocument()
        const address = within(dialog()).getByLabelText("This router's address")
        await user.clear(address)
        await user.type(address, "192.168.50.1")
        expect(within(dialog()).getByLabelText("Devices get from")).toHaveValue("192.168.50.100")
        await user.click(within(dialog()).getByRole("button", { name: "Save" }))
        expect(await screen.findByText(/Devices at home get new addresses/)).toBeVisible()
        await user.click(within(dialog()).getByRole("button", { name: "Save" }))
        await within(dialog()).findByRole("timer")
        expect(sent("PUT /network/lan")).toEqual([{
            enabled: true, cidr: "192.168.50.1/24", dhcp_range_low: "192.168.50.100", dhcp_range_high: "192.168.50.200", lease_hours: 12, input_firewall: true,
        }])
    })

    it("closes without a word when nothing changed", async () => {
        const { user, sent } = await openRouterPage("/lan", routerEasy, save)
        await user.click(await screen.findByRole("button", { name: "Change This router" }))
        await user.click(within(dialog()).getByRole("button", { name: "Save" }))
        await closed()
        expect(sent("PUT /network/lan")).toHaveLength(0)
    })

    // Behind a closed door with no other way in, somebody has to drive there.
    it("asks for CONFIRM before it closes the router to the internet", async () => {
        const { user, sent } = await openRouterPage("/lan", routerAdvanced, { ...save, "GET /network/lan": { ...lan, input_firewall: false } })
        await user.click(await screen.findByRole("button", { name: "Change Closed to strangers" }))
        await user.click(within(dialog()).getByRole("switch", { name: "Closed to strangers" }))
        await user.click(within(dialog()).getByRole("button", { name: "Save" }))
        const go = within(dialog()).getByRole("button", { name: "Save" })
        expect(go).toBeDisabled()
        await user.type(within(dialog()).getByLabelText("Type CONFIRM to go on"), "CONFIRM")
        await user.click(go)
        await within(dialog()).findByRole("timer")
        expect(sent("PUT /network/lan")[0]).toMatchObject({ input_firewall: true, lease_hours: 12 })
    })

    it("can be turned off in Advanced, and turned on again from the card", async () => {
        const { user, sent } = await openRouterPage("/lan", routerAdvanced, save)
        await user.click(await screen.findByRole("button", { name: "Change This router" }))
        await user.click(within(dialog()).getByRole("switch", { name: "Home network" }))
        await user.click(within(dialog()).getByRole("button", { name: "Save" }))
        expect(await screen.findByText(/Every device at home loses the internet/)).toBeVisible()
        await user.click(within(dialog()).getByRole("button", { name: "Turn off" }))
        await within(dialog()).findByRole("timer")
        expect(sent("PUT /network/lan")[0]).toMatchObject({ enabled: false, cidr: "10.77.0.1/24" })
    })

    it("offers to turn it on when it is off", async () => {
        const { user } = await openRouterPage("/lan", routerEasy, { "GET /network/lan": { ...lan, enabled: false } })
        await user.click(await screen.findByRole("button", { name: "Turn on" }))
        expect(within(dialog()).getByRole("heading", { name: "Turn on the home network" })).toBeVisible()
    })

    it("says when the service that gives out addresses isn't there", async () => {
        await openRouterPage("/lan", routerEasy, { "GET /network/lan": { ...lan, resolver_ready: false } })
        expect(await screen.findByText(/dnsmasq\) isn't installed/)).toBeVisible()
    })
})

describe("port forwards", () => {
    it("has the id the dashboard links to", async () => {
        const into = vi.spyOn(Element.prototype, "scrollIntoView")
        await openRouterPage("/lan#forwards", routerEasy)
        await card("Port forwards")
        expect(document.getElementById("forwards")).toContainElement(screen.getByRole("heading", { name: "Port forwards" }))
        expect(into).toHaveBeenCalled()
    })

    it("opens a port to a device, with the same port on it when none is given", async () => {
        const { user, sent } = await openRouterPage("/lan", routerEasy, { [FORWARDS]: [], "POST /network/port-forwards": null })
        expect(await screen.findByText(/None yet/)).toBeVisible()
        await user.click(within(await card("Port forwards")).getByRole("button", { name: "Add" }))
        await user.click(within(dialog()).getByRole("combobox", { name: "Device" }))
        await user.click(await screen.findByRole("option", { name: /Living room TV/ }))
        await user.type(within(dialog()).getByLabelText("Port"), "8443")
        await user.click(within(dialog()).getByRole("button", { name: "Add" }))
        await closed()
        expect(sent("POST /network/port-forwards")).toEqual([expect.objectContaining({ proto: "tcp", dport: 8443, to_addr: "10.77.0.104", to_port: 8443, uplink_key: "", enabled: true })])
        expect(toast.success).toHaveBeenCalledWith("Port 8443 is open")
    })

    it("keeps the line and the protocol that only Advanced shows", async () => {
        const stored = forward({ proto: "udp", uplink_key: "gone", to_addr: "10.77.0.104" })
        const { user, sent } = await openRouterPage("/lan", routerEasy, { [FORWARDS]: [stored], "PUT /network/port-forwards/1": null })
        await user.click(await screen.findByRole("button", { name: "Change port 8080" }))
        expect(within(dialog()).queryByLabelText("Comes in over")).not.toBeInTheDocument()
        const note = within(dialog()).getByLabelText("Note")
        await user.clear(note)
        await user.type(note, "Films")
        await user.click(within(dialog()).getByRole("button", { name: "Save" }))
        await closed()
        expect(sent("PUT /network/port-forwards/1")[0]).toMatchObject({ proto: "udp", uplink_key: "gone", comment: "Films" } satisfies Partial<PortForward>)
    })

    it("refuses a port that another one uses already", async () => {
        const { user, sent } = await openRouterPage("/lan", routerEasy)
        await user.click(within(await card("Port forwards")).getByRole("button", { name: "Add" }))
        await user.click(within(dialog()).getByRole("combobox", { name: "Device" }))
        await user.click(await screen.findByRole("option", { name: /Living room TV/ }))
        await user.type(within(dialog()).getByLabelText("Port"), "8080")
        await user.click(within(dialog()).getByRole("button", { name: "Add" }))
        expect(await within(dialog()).findByText(/Something else already uses this port/)).toBeVisible()
        expect(sent("POST /network/port-forwards")).toHaveLength(0)
    })

    it("asks for CONFIRM before it opens a port of this router itself", async () => {
        let asked = 0
        const { user, sent } = await openRouterPage("/lan", routerEasy, {
            [FORWARDS]: [],
            "POST /network/port-forwards": () => (asked++ === 0 ? new ApiError("asks", undefined, 409, { verdicts: [{ rule: "V28", level: "confirm", message: "ssh" }] }) : null),
        })
        await user.click(within(await card("Port forwards")).getByRole("button", { name: "Add" }))
        await user.click(within(dialog()).getByRole("combobox", { name: "Device" }))
        await user.click(await screen.findByRole("option", { name: /Living room TV/ }))
        await user.type(within(dialog()).getByLabelText("Port"), "22")
        await user.click(within(dialog()).getByRole("button", { name: "Add" }))
        const question = await screen.findByRole("dialog", { name: "Open a way into this router?" })
        expect(within(question).getByText(/Anyone on the internet could then try to sign in/)).toBeVisible()
        await user.type(within(question).getByRole("textbox"), "CONFIRM")
        await user.click(within(question).getByRole("button", { name: "Open it" }))
        await waitFor(() => expect(sent("POST /network/port-forwards")).toHaveLength(2))
        expect(sent("POST /network/port-forwards")[1]).toMatchObject({ confirmed: true })
    })

    it("closes one with its switch, and removes one only after asking", async () => {
        const { user, sent } = await openRouterPage("/lan", routerEasy, { "PUT /network/port-forwards/1": null, "DELETE /network/port-forwards/1": null })
        await user.click(await screen.findByRole("switch", { name: "Port 8080" }))
        await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Port 8080 is closed"))
        expect(sent("PUT /network/port-forwards/1")[0]).toMatchObject({ enabled: false })
        await user.click(screen.getByRole("button", { name: "Change port 8080" }))
        await user.click(within(dialog()).getByRole("button", { name: "Remove" }))
        const question = await screen.findByRole("dialog", { name: "Remove port 8080?" })
        expect(sent("DELETE /network/port-forwards/1")).toHaveLength(0)
        await user.click(within(question).getByRole("button", { name: "Remove" }))
        await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Port 8080 is removed"))
    })
})

describe("domestic addresses", () => {
    const OWN = "POST /network/domestic-list/own"

    it("belongs to Advanced", async () => {
        const { calls } = await openRouterPage("/lan", routerEasy)
        await card("Port forwards")
        expect(screen.queryByRole("region", { name: "Domestic addresses" })).not.toBeInTheDocument()
        expect(calls.some((c) => c.key.includes("domestic-list"))).toBe(false)
    })

    const why = "The domestic list couldn't be downloaded. Check the VPN and try again."

    it("updates the list now, and says when that didn't work", async () => {
        let answer: unknown = null
        const { user, sent } = await openRouterPage("/lan", routerAdvanced, { "POST /network/domestic-list/update": () => answer })
        const list = await card("Domestic addresses")
        await within(list).findByText("203.0.113.0/24")
        await user.click(within(list).getByRole("button", { name: "Update now" }))
        await waitFor(() => expect(toast.success).toHaveBeenCalledWith("The domestic list is up to date"))
        answer = new ApiError(why, undefined, 500)
        await user.click(within(list).getByRole("button", { name: "Update now" }))
        await waitFor(() => expect(toast.error).toHaveBeenCalledWith("The list wasn't updated", { description: why }))
        expect(sent("POST /network/domestic-list/update")).toHaveLength(2)
        // the toast said it, the card is for the weekly download
        expect(within(list).queryByText(/keeps failing|couldn't be downloaded/)).not.toBeInTheDocument()
    })

    it("has a line when the weekly download keeps failing", async () => {
        await openRouterPage("/lan", routerAdvanced, { "GET /network/domestic-list": { own: [], failing: true } })
        expect(await within(await card("Domestic addresses")).findByText("The weekly update keeps failing. Try Update now.")).toBeVisible()
    })

    it("says nothing about the list's size, age and source", async () => {
        await openRouterPage("/lan", routerAdvanced)
        await within(await card("Domestic addresses")).findByText("203.0.113.0/24")
        const page = document.body.textContent
        expect(page).toContain("Sites in Iran, and addresses you added.")
        expect(page).not.toMatch(/address ranges?\.|Updated |came with this version|GitHub/i)
    })

    it("adds an address, and keeps the dialog open when the router refuses it", async () => {
        let answer: unknown = new ApiError("8.8.8.0/24 has 8.8.8.8 in it, which has to be reached through the VPN.", undefined, 400)
        const { user, sent } = await openRouterPage("/lan", routerAdvanced, { [OWN]: () => answer })
        const list = await card("Domestic addresses")
        await within(list).findByText("203.0.113.0/24")
        await user.click(within(list).getByRole("button", { name: "Add" }))
        await user.type(within(dialog()).getByLabelText("Address or range"), "8.8.8.0/24")
        await user.click(within(dialog()).getByRole("button", { name: "Save" }))
        expect(await within(dialog()).findByText(/has to be reached through the VPN/)).toBeVisible()
        answer = null
        await user.clear(within(dialog()).getByLabelText("Address or range"))
        await user.type(within(dialog()).getByLabelText("Address or range"), " 198.51.100.9 ")
        await user.type(within(dialog()).getByLabelText("Note"), "School")
        await user.click(within(dialog()).getByRole("button", { name: "Save" }))
        await closed()
        expect(sent(OWN)[1]).toEqual({ address: "198.51.100.9", note: "School" })
        expect(toast.success).toHaveBeenCalledWith("198.51.100.9 is added")
    })

    it("changes one, and removes one only after asking", async () => {
        const { user, sent } = await openRouterPage("/lan", routerAdvanced, { "PUT /network/domestic-list/own/1": null, "DELETE /network/domestic-list/own/1": null })
        const change = { name: "Change 203.0.113.0/24" }
        await user.click(await screen.findByRole("button", change))
        const note = within(dialog()).getByLabelText("Note")
        await user.clear(note)
        await user.click(within(dialog()).getByRole("button", { name: "Save" }))
        await closed()
        expect(sent("PUT /network/domestic-list/own/1")).toEqual([{ address: "203.0.113.0/24", note: "" }])
        await user.click(screen.getByRole("button", change))
        await user.click(within(dialog()).getByRole("button", { name: "Remove" }))
        const question = await screen.findByRole("dialog", { name: "Remove 203.0.113.0/24?" })
        expect(sent("DELETE /network/domestic-list/own/1")).toHaveLength(0)
        await user.click(within(question).getByRole("button", { name: "Remove" }))
        await waitFor(() => expect(toast.success).toHaveBeenCalledWith("203.0.113.0/24 is removed"))
    })
})

describe("what only Advanced has", () => {
    it("shows how sites are sorted and the ports on the box in front", async () => {
        const { user, calls } = await openRouterPage("/lan", routerAdvanced, { "PUT /settings/bulk": null })
        expect(await card("Which way a site goes")).toBeVisible()
        await user.click(within(await card("Ports on the box in front")).getByRole("switch", { name: "Ports on the box in front" }))
        await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Asking the box in front"))
        expect(JSON.stringify(calls.filter((c) => c.key.startsWith("PUT")))).toContain('"router_portmap_enabled","value":"true"')
    })

    it("says which ports to test, and when no port can be opened at all", async () => {
        const lease = {
            source: "inbound", proto: "tcp", internal_port: 443, external_ip: "203.0.113.57", external_port: 443, method: "upnp",
            renews_at: "2026-12-22T22:00:00Z", expires_at: "2026-12-22T22:30:00Z",
        }
        const wan = { label: "", suspended: false, probe: { pmp: false, pcp: false, upnp: true }, leases: [], failures: [] }
        await openRouterPage("/lan", routerAdvanced, {
            "GET /network/portmap/status": {
                enabled: true,
                wans: [
                    { ...wan, key: "a", if_name: "enp1s0", verdict: "ok", leases: [{ ...lease, unlisted: true }, { ...lease, internal_port: 8443, external_port: 8443 }] },
                    { ...wan, key: "b", if_name: "enp2s0", verdict: "no_service" },
                ],
            },
        })
        const ports = await card("Ports on the box in front")
        expect(within(ports).getAllByText(/its own list doesn't show this port/)).toHaveLength(1)
        expect(within(ports).getByText(/100.64 to 100.127/)).toBeVisible()
    })

    it("isn't in Easy", async () => {
        await openRouterPage("/lan", routerEasy)
        await card("Home network")
        for (const name of ["Which way a site goes", "Ports on the box in front"]) expect(screen.queryByRole("region", { name })).not.toBeInTheDocument()
    })
})
