import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { render, screen, waitFor, within } from "@testing-library/react"
import i18n from "@/i18n"
import { WifiFields } from "@/components/network/wifi-fields"
import { ApiError } from "@/lib/api"
import { toast } from "@/lib/toast"
import { wifiDraft } from "@/lib/wifi"
import type { RadioView, WifiLive, WifiNetwork } from "@/lib/types/network"
import { applied, home, interfaces, lan, radio, wifiCard } from "@/test/fixtures/network"
import { routerAdvanced, routerEasy } from "@/test/fixtures/setup"
import { openRouterPage } from "@/test/router-page"

const RADIOS = "GET /network/wifi/radios"
const config = radio().config!
const alone = radio({ can_both_bands: false, config: { ...config, both_bands: false } })
const unused = radio({ role: "unassigned", mode: "", config: undefined, can_both_bands: false })
const joined: RadioView = radio({ phy: "phy1", if_name: "wlp6s0", key: "k8", interface_id: 8, role: "wan", mode: "station", can_both_bands: false, config: { ...config, id: 2, interface_id: 8, mode: "station", ssid: "Cafe", both_bands: false } })
const dialog = () => screen.getByRole("dialog")
const stored = { ssid: "Rahimi Home", country_code: "DE", band: "5g", channel: 36, hidden: true, both_bands: true }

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

    // Easy doesn't show the channel, the country or the hidden name. They must not go back to a default.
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
        const { user, sent } = await openRouterPage("/wifi", routerEasy, { "DELETE /network/wifi/k5": () => applied() })
        await user.click(await screen.findByRole("switch", { name: "Wi-Fi" }))
        expect(within(dialog()).getByText(/Every device on Wi-Fi loses the internet/)).toBeVisible()
        expect(sent("DELETE /network/wifi/k5")).toHaveLength(0)
        await user.click(within(dialog()).getByRole("button", { name: "Turn off" }))
        expect(await within(dialog()).findByText("Otherwise Wi-Fi comes back by itself.")).toBeVisible()
        expect(sent("DELETE /network/wifi/k5")).toHaveLength(1)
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

    // Easy has no field for the country, so nothing about it may stop the button
    it.each(["", "00", "98", "99"])("turns on while the router's country is %j", async (country_code) => {
        const { user, sent } = await openRouterPage("/wifi", routerEasy, {
            [RADIOS]: [radio({ config: undefined, can_both_bands: false, country_code, country_code_set: false })],
            "PUT /network/wifi/ap": () => applied(),
        })
        await user.type(await screen.findByLabelText("Name"), "Rahimi Home")
        await user.type(screen.getByLabelText("Password"), "blue-kettle-42")
        await user.click(screen.getByRole("button", { name: "Turn on Wi-Fi" }))
        await user.click(within(dialog()).getByRole("button", { name: "Turn on" }))
        await within(dialog()).findByRole("timer")
        expect(sent("PUT /network/wifi/ap")[0]).toMatchObject({ ssid: "Rahimi Home", country_code: "" })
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
        const { user, sent } = await openRouterPage("/wifi", routerAdvanced, { ...is("failed", "unplugged", gone), "DELETE /network/wifi/k5": () => applied() })
        expect(await heading("Wi-Fi isn't working")).toBeVisible()
        expect(within(screen.getByRole("alert")).getByText("The Wi-Fi card wlp5s0 isn't plugged in. Plug it back in.")).toBeVisible()
        expect(screen.getByLabelText("Name")).toBeDisabled()
        expect(within(screen.getByRole("region", { name: "Wi-Fi cards" })).queryByText(/Can make|Can join/)).not.toBeInTheDocument()
        await user.click(screen.getByRole("switch", { name: "Wi-Fi" }))
        await user.click(within(dialog()).getByRole("button", { name: "Turn off" }))
        await within(dialog()).findByRole("timer")
        expect(sent("DELETE /network/wifi/k5")).toHaveLength(1)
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

describe("one name on both bands", () => {
    it("is offered only when two cards can do it", async () => {
        await openRouterPage("/wifi", routerEasy, { [RADIOS]: [alone] })
        await screen.findByLabelText("Name")
        expect(screen.queryByRole("switch", { name: "One name for 2.4 and 5 GHz" })).not.toBeInTheDocument()
    })

    it("is sent when somebody turns it off", async () => {
        const { user, sent } = await openRouterPage("/wifi", routerEasy, { "PUT /network/wifi/ap": () => applied() })
        await user.click(await screen.findByRole("switch", { name: "One name for 2.4 and 5 GHz" }))
        await user.click(screen.getByRole("button", { name: "Save" }))
        await user.click(within(dialog()).getByRole("button", { name: "Save" }))
        await within(dialog()).findByRole("timer")
        expect(sent("PUT /network/wifi/ap")[0]).toMatchObject({ both_bands: false, ssid: "Rahimi Home" })
    })
})

describe("what only Advanced has", () => {
    it("sets the band, the channel, the country and the hidden name", async () => {
        const { user, sent } = await openRouterPage("/wifi", routerAdvanced, { [RADIOS]: [alone], "PUT /network/wifi/ap": () => applied() })
        await user.click(await screen.findByRole("radio", { name: "2.4 GHz" }))
        await user.click(screen.getByRole("combobox", { name: "Channel" }))
        await user.click(await screen.findByRole("option", { name: "6 (2437 MHz)" }))
        await user.click(screen.getByRole("switch", { name: "Hide the name" }))
        await user.click(screen.getByRole("button", { name: "Save" }))
        await user.click(within(dialog()).getByRole("button", { name: "Save" }))
        await within(dialog()).findByRole("timer")
        expect(sent("PUT /network/wifi/ap")[0]).toMatchObject({ band: "2g", channel: 6, country_code: "DE", hidden: false })
    })

    it("goes back to an automatic channel when the country changes", async () => {
        const { user, sent } = await openRouterPage("/wifi", routerAdvanced, { [RADIOS]: [alone], "PUT /network/wifi/ap": () => applied() })
        const channel = await screen.findByRole("combobox", { name: "Channel" })
        expect(channel).toHaveTextContent("36")
        await user.clear(screen.getByLabelText("Country"))
        await user.type(screen.getByLabelText("Country"), "fr")
        expect(channel).toHaveTextContent("Automatic")
        // the list it has is the one for DE
        expect(screen.getByText("The list comes once Wi-Fi runs with this country.")).toBeVisible()
        await user.click(channel)
        expect(await screen.findAllByRole("option")).toHaveLength(1)
        await user.keyboard("{Escape}")
        await user.click(screen.getByRole("button", { name: "Save" }))
        await user.click(within(dialog()).getByRole("button", { name: "Save" }))
        await within(dialog()).findByRole("timer")
        expect(sent("PUT /network/wifi/ap")[0]).toMatchObject({ band: "5g", channel: 0, country_code: "FR" })
    })

    it("doesn't offer 6 GHz, not even on a card that has it", async () => {
        const six = { ...alone, bands: { ...alone.bands, "6g": [{ number: 37, freq_mhz: 6135, no_ir: false, radar: false, disabled_by_regdomain: false }] } }
        await openRouterPage("/wifi", routerAdvanced, { [RADIOS]: [six] })
        expect(await screen.findByRole("radio", { name: "5 GHz" })).toBeVisible()
        expect(screen.getByRole("radio", { name: "2.4 GHz" })).toBeVisible()
        expect(screen.queryByRole("radio", { name: "6 GHz" })).not.toBeInTheDocument()
    })

    // Half a country typed in Advanced is still there after switching to Easy
    it("says in Easy what is wrong with a field that isn't there", () => {
        render(<WifiFields radio={alone} draft={{ ...wifiDraft(alone), country: "D" }} errors={{ country: "Use two letters." }} full={false} onChange={() => {}} />)
        expect(screen.getByRole("alert")).toHaveTextContent("The country has to be two letters. Change it in Advanced.")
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
        for (const label of ["Country", "Hide the name", /Channel/]) expect(screen.queryByLabelText(label)).not.toBeInTheDocument()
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
