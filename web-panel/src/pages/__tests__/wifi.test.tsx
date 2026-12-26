import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { screen, waitFor, within } from "@testing-library/react"
import i18n from "@/i18n"
import { ApiError } from "@/lib/api"
import { toast } from "@/lib/toast"
import type { AddedWifi, RadioView, WifiLive, WifiNetwork } from "@/lib/types/network"
import { applied, home, interfaces, lan, radio, wifiCard } from "@/test/fixtures/network"
import { routerAdvanced, routerEasy } from "@/test/fixtures/setup"
import { openRouterPage } from "@/test/router-page"

const RADIOS = "GET /network/wifi/radios"
const config = radio().config!
const alone = radio({ can_both_bands: false, config: { ...config, both_bands: false } })
const unused = radio({ role: "unassigned", mode: "", config: undefined, can_both_bands: false })
const joined: RadioView = radio({ phy: "phy1", if_name: "wlp6s0", key: "k8", interface_id: 8, role: "wan", mode: "station", can_both_bands: false, config: { ...config, id: 2, interface_id: 8, mode: "station", ssid: "Cafe", both_bands: false } })
const NETWORKS = "GET /network/wifi-networks"
const guests = (over: Partial<AddedWifi> = {}): AddedWifi => ({
    id: 4, ssid: "Guests", band: "both", route: "vpn", hidden: false, guest: false, enabled: true, on_air: ["2g", "5g"], live: { state: "on", reason: "", network: "Guests" }, ...over,
})
const dialog = () => screen.getByRole("dialog")
const stored = { ssid: "Rahimi Home", band: "5g", hidden: true, both_bands: true }

beforeEach(() => {
    localStorage.clear()
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} })
    vi.spyOn(toast, "success")
    vi.spyOn(toast, "error")
})
afterEach(async () => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    await i18n.changeLanguage("en")
})

describe.each([["Easy", routerEasy], ["Advanced", routerAdvanced]])("the home Wi-Fi in %s", (_, view) => {
    it("shows its name, its password on request, and a code to join it", async () => {
        const { user } = await openRouterPage("/wifi", view)
        expect(await screen.findByRole("heading", { name: "Wi-Fi is on" })).toBeVisible()
        expect(await screen.findByTitle("Join code for Rahimi Home")).toBeInTheDocument()
        const password = screen.getByLabelText("Password")
        await waitFor(() => expect(password).toHaveValue("blue-kettle-42"))
        expect(password).toHaveAttribute("type", "password")
        await user.click(screen.getByRole("button", { name: "Show the password" }))
        expect(password).toHaveAttribute("type", "text")
    })

    // Easy doesn't show the band or the hidden name. They must not go back to a default.
    it("saves a new name and leaves everything else as it was", async () => {
        const { user, sent } = await openRouterPage("/wifi", view, { "PUT /network/wifi/ap": () => applied() })
        const name = await screen.findByLabelText("Name")
        expect(screen.getByRole("button", { name: "Save" })).toBeDisabled()
        await user.clear(name)
        await user.type(name, "Upstairs")
        await user.click(screen.getByRole("button", { name: "Save" }))
        expect(within(dialog()).getByText(/Every device on Wi-Fi has to join again/)).toBeVisible()
        await user.click(within(dialog()).getByRole("button", { name: "Save" }))
        await within(dialog()).findByRole("timer")
        expect(sent("PUT /network/wifi/ap")).toEqual([{ ...stored, interface_id: 5, ssid: "Upstairs", psk: "" }])
    })
})

describe("turning it on and off", () => {
    it("says what it costs before it turns off", async () => {
        const { user, sent } = await openRouterPage("/wifi", routerEasy, { "DELETE /network/wifi/ap": () => applied() })
        await user.click(await screen.findByRole("switch", { name: "Wi-Fi" }))
        expect(within(dialog()).getByText(/Every device on Wi-Fi loses the internet/)).toBeVisible()
        expect(sent("DELETE /network/wifi/ap")).toHaveLength(0)
        await user.click(within(dialog()).getByRole("button", { name: "Turn off" }))
        expect(await within(dialog()).findByText("Otherwise Wi-Fi comes back by itself.")).toBeVisible()
        expect(sent("DELETE /network/wifi/ap")).toHaveLength(1)
    })

    it("turns it back on with the settings it had", async () => {
        const { user, sent } = await openRouterPage("/wifi", routerEasy, { [RADIOS]: [radio({ config: { ...config, enabled: false } })], "PUT /network/wifi/ap": () => applied() })
        expect(await screen.findByRole("heading", { name: "Wi-Fi is off" })).toBeVisible()
        expect(screen.queryByTitle(/Join code/)).not.toBeInTheDocument()
        await user.click(screen.getByRole("switch", { name: "Wi-Fi" }))
        await user.click(within(dialog()).getByRole("button", { name: "Turn on" }))
        await within(dialog()).findByRole("timer")
        expect(sent("PUT /network/wifi/ap")).toEqual([{ ...stored, interface_id: 5, psk: "" }])
    })

    it("gives a card nobody uses to the home network first", async () => {
        const { user, sent } = await openRouterPage("/wifi", routerEasy, {
            [RADIOS]: [unused],
            "GET /network/interfaces": [home, { ...wifiCard, role: "unassigned" }],
            "POST /network/apply": () => applied(6),
            "PUT /network/wifi/ap": () => applied(7),
        })
        await user.type(await screen.findByLabelText("Name"), "Rahimi Home")
        await user.type(screen.getByLabelText("Password"), "blue-kettle-42")
        await user.click(screen.getByRole("button", { name: "Turn on Wi-Fi" }))
        await user.click(within(dialog()).getByRole("button", { name: "Turn on" }))
        await within(dialog()).findByRole("timer")
        expect(sent("POST /network/apply")).toEqual([expect.objectContaining({ interface_id: 5, role: "lan_member", master_id: 3 })])
        expect(sent("POST /network/confirm")).toEqual([{ plan_id: 6 }])
        expect(sent("PUT /network/wifi/ap")[0]).toMatchObject({ ssid: "Rahimi Home", psk: "blue-kettle-42" })
    })

    it("says that the added networks go off with it", async () => {
        const { user } = await openRouterPage("/wifi", routerEasy, { [NETWORKS]: [guests()] })
        await screen.findByText("Guests")
        await user.click(await screen.findByRole("switch", { name: "Wi-Fi" }))
        expect(within(dialog()).getByText(/The added networks go off too/)).toBeVisible()
    })

    it("needs a password of 8 characters", async () => {
        const { user } = await openRouterPage("/wifi", routerEasy, { [RADIOS]: [unused] })
        await user.type(await screen.findByLabelText("Name"), "Rahimi Home")
        await user.type(screen.getByLabelText("Password"), "short")
        await user.click(screen.getByRole("button", { name: "Turn on Wi-Fi" }))
        expect(screen.getByLabelText("Password")).toBeInvalid()
        expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
    })

    it("sends somebody without a home network there first", async () => {
        await openRouterPage("/wifi", routerEasy, { [RADIOS]: [unused], "GET /network/lan": { ...lan, enabled: false } })
        expect(await screen.findByRole("link", { name: "Open LAN" })).toHaveAttribute("href", "/lan")
        expect(screen.getByRole("button", { name: "Turn on Wi-Fi" })).toBeDisabled()
    })
})

describe("what the home Wi-Fi really does", () => {
    const is = (state: WifiLive["state"], reason: WifiLive["reason"] = "", over: Partial<RadioView> = {}) => ({ [RADIOS]: [radio({ ...over, live: { state, reason, network: "" } })] })
    const heading = (name: string) => screen.findByRole("heading", { name })

    it("doesn't say on when it didn't start, and says what to do", async () => {
        await openRouterPage("/wifi", routerEasy, is("failed", "not_started"))
        expect(await heading("Wi-Fi isn't working")).toBeVisible()
        expect(within(screen.getByRole("alert")).getByText(/It didn't start\. Turn it off and on again/)).toBeVisible()
        expect(screen.queryByTitle(/Join code/)).not.toBeInTheDocument()
        expect(screen.getByRole("switch", { name: "Wi-Fi" })).toBeChecked()
    })

    it("says that the card is unplugged, and can still be turned off", async () => {
        const gone = { phy: "", supports_ap: false, supports_sta: false, bands: {}, can_both_bands: false }
        const { user, sent } = await openRouterPage("/wifi", routerAdvanced, { ...is("failed", "unplugged", gone), "DELETE /network/wifi/ap": () => applied() })
        expect(await heading("Wi-Fi isn't working")).toBeVisible()
        expect(within(screen.getByRole("alert")).getByText("The Wi-Fi card wlp5s0 isn't plugged in. Plug it back in.")).toBeVisible()
        expect(screen.getByLabelText("Name")).toBeDisabled()
        expect(within(screen.getByRole("region", { name: "Wi-Fi cards" })).queryByText(/Can make|Can join/)).not.toBeInTheDocument()
        await user.click(screen.getByRole("switch", { name: "Wi-Fi" }))
        await user.click(within(dialog()).getByRole("button", { name: "Turn off" }))
        await within(dialog()).findByRole("timer")
        expect(sent("DELETE /network/wifi/ap")).toHaveLength(1)
    })

    it("says that it is starting", async () => {
        await openRouterPage("/wifi", routerEasy, is("starting"))
        expect(await heading("Wi-Fi is starting")).toBeVisible()
        expect(screen.queryByTitle(/Join code/)).not.toBeInTheDocument()
    })

    it("doesn't call it off when the router can't tell", async () => {
        await openRouterPage("/wifi", routerEasy, is("unknown"))
        expect(await heading("Wi-Fi should be on")).toBeVisible()
        expect(await screen.findByTitle("Join code for Rahimi Home")).toBeInTheDocument()
    })

    it("claims no more than that in Persian", async () => {
        await i18n.changeLanguage("fa")
        await openRouterPage("/wifi", routerEasy, is("failed", "not_started"))
        expect(await heading("وای فای کار نمی کند")).toBeVisible()
        expect(screen.queryByText(/وای فای روشن است/)).not.toBeInTheDocument()
    })
})

describe("a card that was just plugged in", () => {
    it("isn't offered before the router has taken it in", async () => {
        await openRouterPage("/wifi", routerAdvanced, { [RADIOS]: [{ ...unused, interface_id: 0, key: "", if_name: "" }] })
        expect(await screen.findByText(/A Wi-Fi card was just plugged in/)).toBeVisible()
        expect(screen.getByText("Not ready yet")).toBeVisible()
        expect(screen.queryByRole("button", { name: "Turn on Wi-Fi" })).not.toBeInTheDocument()
    })
})

describe("a name for each band", () => {
    const split = () => screen.findByRole("switch", { name: "Split across bands" })
    const attic = radio({ config: { ...config, ssid: "Attic", both_bands: false } })
    const garden = radio({ phy: "phy1", if_name: "wlp6s0", key: "k8", interface_id: 8, config: { ...config, id: 2, interface_id: 8, ssid: "Garden", band: "2g", hidden: false, both_bands: false } })

    it("is offered only when two cards can do it", async () => {
        await openRouterPage("/wifi", routerEasy, { [RADIOS]: [alone] })
        await screen.findByLabelText("Name")
        expect(screen.queryByRole("switch", { name: "Split across bands" })).not.toBeInTheDocument()
    })

    it.each([["Easy", routerEasy], ["Advanced", routerAdvanced]])("makes two names of the one, in %s", async (_, view) => {
        const { user, sent } = await openRouterPage("/wifi", view, { "PUT /network/wifi/ap": () => applied() })
        expect(await split()).not.toBeChecked()
        await user.click(await split())
        expect(screen.getByLabelText("Name on 2.4 GHz")).toHaveValue("Rahimi Home-2.4G")
        const five = screen.getByLabelText("Name on 5 GHz")
        expect(five).toHaveValue("Rahimi Home-5G")
        await user.clear(five)
        await user.type(five, "Nasnet")
        await user.click(screen.getByRole("button", { name: "Save" }))
        expect(five).toHaveAccessibleDescription(/can't contain “Nasnet”/)
        await user.clear(five)
        await user.type(five, "Garden")
        await user.click(screen.getByRole("button", { name: "Save" }))
        await user.click(within(dialog()).getByRole("button", { name: "Save" }))
        await within(dialog()).findByRole("timer")
        expect(sent("PUT /network/wifi/ap")).toEqual([{ ...stored, interface_id: 5, psk: "", ssid: "Rahimi Home-2.4G", ssid_5g: "Garden" }])
    })

    it("goes back to one name", async () => {
        const { user, sent } = await openRouterPage("/wifi", routerEasy, { [RADIOS]: [attic, garden], "PUT /network/wifi/ap": () => applied() })
        expect(await split()).toBeChecked()
        expect(screen.getByLabelText("Name on 2.4 GHz")).toHaveValue("Garden")
        await user.click(await split())
        expect(screen.getByLabelText("Name")).toHaveValue("Garden")
        await user.click(screen.getByRole("button", { name: "Save" }))
        await user.click(within(dialog()).getByRole("button", { name: "Save" }))
        await within(dialog()).findByRole("timer")
        expect(sent("PUT /network/wifi/ap")).toEqual([{ ...stored, interface_id: 5, psk: "", ssid: "Garden" }])
    })

    // The second password is somebody's request, so it is asked for only when needed
    it("has a join code for each", async () => {
        const { user, sent } = await openRouterPage("/wifi", routerEasy, { [RADIOS]: [attic, garden], "GET /network/wifi/k5/password": { ssid: "Attic", psk: "blue-kettle-42" }, "GET /network/wifi/k8/password": { ssid: "Garden", psk: "red-kettle-24" } })
        expect(await screen.findByTitle("Join code for Attic")).toBeInTheDocument()
        expect(sent("GET /network/wifi/k8/password")).toHaveLength(0)
        await user.click(screen.getByRole("radio", { name: "2.4 GHz" }))
        expect(await screen.findByTitle("Join code for Garden")).toBeInTheDocument()
    })
})

describe("more networks", () => {
    const more = () => screen.findByRole("region", { name: "More networks" })
    const add = async () => within(await more()).getByRole("button", { name: "Add a network" })

    it("adds one with a made-up name and password, for the VPN only", async () => {
        const { user, sent } = await openRouterPage("/wifi", routerAdvanced, { "POST /network/wifi-networks": () => applied() })
        await user.click(await add())
        const name = within(dialog()).getByLabelText<HTMLInputElement>("Name")
        const first = name.value
        expect(first).toMatch(/^\w+ \w+$/)
        const password = within(dialog()).getByLabelText<HTMLInputElement>("Password")
        expect(password).toHaveAttribute("type", "text")
        const seen = password.value
        await user.click(within(dialog()).getByRole("radio", { name: "VPN only" }))
        await user.click(within(dialog()).getByRole("button", { name: "Add a network" }))
        expect(within(dialog()).getByText(/drops off for a few seconds/)).toBeVisible()
        await user.click(within(dialog()).getByRole("button", { name: "Add a network" }))
        await within(dialog()).findByRole("timer")
        expect(sent("POST /network/wifi-networks")).toEqual([{ ssid: first, psk: seen, band: "both", route: "vpn", hidden: false, guest: false, enabled: true }])
    })

    it("keeps guests apart when asked to, and says what that means", async () => {
        const { user, sent } = await openRouterPage("/wifi", routerAdvanced, { "POST /network/wifi-networks": () => applied() })
        await user.click(await add())
        const guest = within(dialog()).getByRole("switch", { name: "Guest" })
        expect(guest).not.toBeChecked()
        expect(within(dialog()).getByText(/on the home network like all the others/)).toBeVisible()
        await user.click(guest)
        expect(within(dialog()).getByText(/get the internet and nothing else/)).toBeVisible()
        await user.click(within(dialog()).getByRole("button", { name: "Add a network" }))
        await user.click(within(dialog()).getByRole("button", { name: "Add a network" }))
        await within(dialog()).findByRole("timer")
        expect(sent("POST /network/wifi-networks")).toMatchObject([{ guest: true, route: "split" }])
    })

    it("shows who is for guests, and lists the switch among the changes", async () => {
        const { user, sent } = await openRouterPage("/wifi", routerAdvanced, { [NETWORKS]: [guests({ guest: true })], "PUT /network/wifi-networks/4": () => applied() })
        expect(await screen.findByText("VPN only, 2.4 and 5 GHz, for guests")).toBeVisible()
        await user.click(screen.getByRole("button", { name: "Change Guests" }))
        await user.click(within(dialog()).getByRole("switch", { name: "Guest" }))
        await user.click(within(dialog()).getByRole("button", { name: "Save" }))
        expect(within(dialog()).getByText("Guest")).toBeVisible()
        await user.click(within(dialog()).getByRole("button", { name: "Save" }))
        await within(dialog()).findByRole("timer")
        expect(sent("PUT /network/wifi-networks/4")).toMatchObject([{ guest: false, enabled: true }])
    })

    it.each(["Nasnet guests", "Rahimi Home", "My VPN"])("refuses the name %s", async (ssid) => {
        const { user } = await openRouterPage("/wifi", routerAdvanced)
        await user.click(await add())
        const name = within(dialog()).getByLabelText("Name")
        await user.clear(name)
        await user.type(name, ssid)
        await user.click(within(dialog()).getByRole("button", { name: "Add a network" }))
        expect(name).toBeInvalid()
        await user.click(within(dialog()).getByRole("button", { name: "Suggest another" }))
        expect(name).toBeValid()
    })

    it.each<[string, Partial<RadioView>, AddedWifi[], RegExp]>([
        ["the card can send only one", { max_networks: 1 }, [], /can send only one name/],
        ["the card is full", { max_networks: 2 }, [guests()], /as many networks as it can/],
        ["the home Wi-Fi is off", { config: { ...config, enabled: false } }, [], /Turn the home Wi-Fi on/],
    ])("says why none can be added when %s", async (_, over, added, words) => {
        await openRouterPage("/wifi", routerAdvanced, { [RADIOS]: [radio({ can_both_bands: false, ...over })], [NETWORKS]: added })
        expect(await within(await more()).findByText(words)).toBeVisible()
        expect(await add()).toBeDisabled()
        expect(await add()).toHaveAccessibleDescription(words)
    })

    it("offers a domestic network only with a domestic line, and says so", async () => {
        const { user } = await openRouterPage("/wifi", routerAdvanced, { "GET /network/interfaces": [home, wifiCard] })
        await user.click(await add())
        expect(within(dialog()).queryByRole("radio", { name: "Domestic only" })).not.toBeInTheDocument()
        expect(within(dialog()).getByText(/this router has none/)).toBeVisible()
    })

    it("switches one off, and asks before it deletes one", async () => {
        const { user, sent } = await openRouterPage("/wifi", routerAdvanced, { [NETWORKS]: [guests()], "PUT /network/wifi-networks/4": () => applied(), "DELETE /network/wifi-networks/4": () => applied(8) })
        await user.click(await screen.findByRole("switch", { name: "Guests" }))
        await user.click(within(dialog()).getByRole("button", { name: "Turn off" }))
        await within(dialog()).findByRole("timer")
        expect(sent("PUT /network/wifi-networks/4")).toEqual([{ ssid: "Guests", psk: "", band: "both", route: "vpn", hidden: false, guest: false, enabled: false }])
        await user.click(within(dialog()).getByRole("button", { name: "Keep it" }))
        await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Guests is off"))

        await user.click(screen.getByRole("button", { name: "Change Guests" }))
        await user.click(within(dialog()).getByRole("button", { name: "Delete" }))
        expect(within(dialog()).getByText(/Its name and password are gone/)).toBeVisible()
        expect(sent("DELETE /network/wifi-networks/4")).toHaveLength(0)
        await user.click(within(dialog()).getByRole("button", { name: "Delete" }))
        await within(dialog()).findByRole("timer")
        expect(sent("DELETE /network/wifi-networks/4")).toHaveLength(1)
    })

    it("asks for a password only when somebody opens its code", async () => {
        const { user, sent } = await openRouterPage("/wifi", routerAdvanced, { [NETWORKS]: [guests()], "GET /network/wifi-networks/4/password": { ssid: "Guests", psk: "for-the-guests" } })
        await screen.findByText("VPN only, 2.4 and 5 GHz")
        expect(sent("GET /network/wifi-networks/4/password")).toHaveLength(0)
        await user.click(screen.getByRole("button", { name: "Join code for Guests" }))
        expect(await screen.findByTitle("Join code for Guests")).toBeInTheDocument()
        expect(within(dialog()).getByText("for-the-guests")).toBeVisible()
    })

    it.each<[Partial<AddedWifi>, RegExp]>([
        [{ live: { state: "failed", reason: "no_room", network: "" }, on_air: [] }, /can't send this many networks/],
        [{ live: { state: "failed", reason: "not_started", network: "" }, on_air: [] }, /It didn't start/],
        [{ live: { state: "off", reason: "no_home", network: "" }, on_air: [] }, /Off until the home Wi-Fi is on/],
        [{ on_air: [] }, /isn't working/],
    ])("says what is wrong with one", async (over, words) => {
        await openRouterPage("/wifi", routerAdvanced, { [NETWORKS]: [guests(over)] })
        expect(await within(await more()).findByText(words)).toBeVisible()
    })

    it("doesn't ask to turn one off when that can't help", async () => {
        await openRouterPage("/wifi", routerAdvanced, { [RADIOS]: [radio({ max_networks: 1 })], [NETWORKS]: [guests({ live: { state: "failed", reason: "no_room", network: "" }, on_air: [] })] })
        expect(await within(await more()).findByText(/can send only one name, and that/)).toBeVisible()
        expect(screen.queryByText(/Turn another one off/)).not.toBeInTheDocument()
    })

    it("stays out of Easy until there is one", async () => {
        await openRouterPage("/wifi", routerEasy)
        await screen.findByLabelText("Name")
        expect(screen.queryByRole("region", { name: "More networks" })).not.toBeInTheDocument()
    })
})

it("shows who is on Wi-Fi, on which network", async () => {
    await openRouterPage("/wifi", routerAdvanced, { "GET /network/wifi-networks/clients": [
        { mac: "02:00:00:00:00:07", name: "Reza's phone", ip: "10.77.0.103", network: "Guests", band: "5g", signal: 80, signal_dbm: -52, seconds: 300 },
    ] })
    const on = await screen.findByRole("region", { name: "On Wi-Fi now" })
    for (const text of ["Reza's phone", "10.77.0.103", "Guests"]) expect(within(on).getAllByText(text)[0]).toBeInTheDocument()
    expect(within(on).getByRole("img", { name: "Signal 4 of 4" })).toBeInTheDocument()
})

describe("what only Advanced has", () => {
    it("sets the band and the hidden name", async () => {
        const { user, sent } = await openRouterPage("/wifi", routerAdvanced, { [RADIOS]: [alone], "PUT /network/wifi/ap": () => applied() })
        await user.click(await screen.findByRole("radio", { name: "2.4 GHz" }))
        await user.click(screen.getByRole("switch", { name: "Hide the name" }))
        await user.click(screen.getByRole("button", { name: "Save" }))
        await user.click(within(dialog()).getByRole("button", { name: "Save" }))
        await within(dialog()).findByRole("timer")
        expect(sent("PUT /network/wifi/ap")).toEqual([{ interface_id: 5, ssid: "Rahimi Home", psk: "", band: "2g", hidden: false, both_bands: false }])
    })

    it("asks nobody for a country or a channel", async () => {
        await openRouterPage("/wifi", routerAdvanced)
        await screen.findByLabelText("Name")
        for (const label of [/country/i, /channel/i]) {
            expect(screen.queryByLabelText(label)).not.toBeInTheDocument()
            expect(screen.queryByText(label)).not.toBeInTheDocument()
        }
    })

    it("doesn't offer 6 GHz, not even on a card that has it", async () => {
        const six = { ...alone, ap_bands: undefined, bands: { ...alone.bands, "6g": [{ number: 37, freq_mhz: 6135, no_ir: false, radar: false, disabled_by_regdomain: false }] } }
        await openRouterPage("/wifi", routerAdvanced, { [RADIOS]: [six] })
        expect(await screen.findByRole("radio", { name: "5 GHz" })).toBeVisible()
        expect(screen.getByRole("radio", { name: "2.4 GHz" })).toBeVisible()
        expect(screen.queryByRole("radio", { name: "6 GHz" })).not.toBeInTheDocument()
    })

    it("lists every card and what it can do", async () => {
        await openRouterPage("/wifi", routerAdvanced, { [RADIOS]: [alone, joined] })
        const cards = await screen.findByRole("region", { name: "Wi-Fi cards" })
        expect(within(cards).getByText("Makes Rahimi Home on 5 GHz")).toBeVisible()
        expect(within(cards).getByText("Brings the internet in")).toBeVisible()
        expect(within(cards).getAllByText(/Can make Wi-Fi or join one/)).toHaveLength(2)
    })

    it("changes a second card in a dialog", async () => {
        const second = radio({ phy: "phy1", if_name: "wlp6s0", key: "k8", interface_id: 8, can_both_bands: false, config: { ...config, id: 2, interface_id: 8, ssid: "Garden", both_bands: false } })
        const { user, sent } = await openRouterPage("/wifi", routerAdvanced, { [RADIOS]: [alone, second], "DELETE /network/wifi/k8": () => applied() })
        await user.click(await screen.findByRole("button", { name: "Change wlp6s0" }))
        expect(within(dialog()).getByLabelText("Name")).toHaveValue("Garden")
        await user.click(within(dialog()).getByRole("button", { name: "Turn off" }))
        await user.click(await within(dialog()).findByRole("button", { name: "Turn off" }))
        await within(dialog()).findByRole("timer")
        expect(sent("DELETE /network/wifi/k8")).toHaveLength(1)
    })

    it("isn't in Easy", async () => {
        await openRouterPage("/wifi", routerEasy)
        await screen.findByLabelText("Name")
        for (const label of ["Hide the name", "Band"]) expect(screen.queryByLabelText(label)).not.toBeInTheDocument()
        expect(screen.queryByRole("region", { name: "Wi-Fi cards" })).not.toBeInTheDocument()
    })
})

describe("a line that joins somebody's Wi-Fi", () => {
    const nearby = [{ ssid: "Cafe", signal_dbm: -50, security: "WPA2", connected: true }, { ssid: "Library", signal_dbm: -70, security: "WPA2", connected: false }] as WifiNetwork[]

    it("joins another network from the list, in Easy too", async () => {
        const { user, sent } = await openRouterPage("/wifi", routerEasy, { [RADIOS]: [joined], "GET /network/interfaces": interfaces, "POST /network/wifi/scan/k8": nearby, "POST /network/wifi/connect/k8": () => applied() })
        expect(await screen.findByText("Joined Cafe")).toBeVisible()
        expect(screen.getByText(/one card can't do both/)).toBeVisible()
        await user.click(screen.getByRole("button", { name: "Choose a network" }))
        await user.click(within(dialog()).getByRole("button", { name: "Look for networks" }))
        await user.click(await within(dialog()).findByRole("button", { name: /Library/ }))
        await user.type(within(dialog()).getByLabelText("Password"), "quiet-please")
        await user.click(within(dialog()).getByRole("button", { name: "Join" }))
        expect(await screen.findByText("Join Library?")).toBeVisible()
        await user.click(within(dialog()).getByRole("button", { name: "Join" }))
        await within(dialog()).findByRole("timer")
        expect(sent("POST /network/wifi/connect/k8")).toEqual([expect.objectContaining({ ssid: "Library", psk: "quiet-please" })])
    })

    it.each<[WifiLive["state"], WifiLive["reason"], RegExp]>([
        ["failed", "unplugged", /The Wi-Fi card isn't plugged in/],
        ["failed", "not_started", /Wi-Fi didn't start on this card/],
        ["failed", "out_of_reach", /Cafe is out of reach/],
        ["failed", "refused", /The password may be wrong/],
        ["starting", "", /^Joining Cafe$/],
        ["unknown", "", /can't tell right now whether it is connected/],
    ])("doesn't say joined when it is %s %s", async (state, reason, words) => {
        await openRouterPage("/wifi", routerEasy, { [RADIOS]: [{ ...joined, phy: reason === "unplugged" ? "" : "phy1", live: { state, reason, network: "" } }] })
        expect(await screen.findByText(words)).toBeVisible()
        expect(screen.queryByText("Joined Cafe")).not.toBeInTheDocument()
        expect(screen.queryAllByText("Not connected.")).toHaveLength(state === "failed" ? 1 : 0)
    })

    it("names the network it is really on", async () => {
        await openRouterPage("/wifi", routerEasy, { [RADIOS]: [{ ...joined, live: { state: "on", reason: "", network: "Library" } }] })
        expect(await screen.findByText("Joined Library")).toBeVisible()
    })

    it("says so when looking for networks fails", async () => {
        const { user } = await openRouterPage("/wifi", routerEasy, { [RADIOS]: [joined], "POST /network/wifi/scan/k8": new ApiError("busy", undefined, 500) })
        await user.click(await screen.findByRole("button", { name: "Choose a network" }))
        await user.click(within(dialog()).getByRole("button", { name: "Look for networks" }))
        await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Looking for networks didn't work", { description: "busy" }))
    })
})

it("says what to do without a Wi-Fi card, and when the cards can't be read", async () => {
    await openRouterPage("/wifi", routerEasy, { [RADIOS]: [] })
    expect(await screen.findByText("No Wi-Fi card in this router")).toBeVisible()
})
