import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { fireEvent, screen, waitFor, within } from "@testing-library/react"
import { QueryClient } from "@tanstack/react-query"
import { ApiError } from "@/lib/api"
import { toast } from "@/lib/toast"
import type { SetupRequest } from "@/lib/types/setup"
import { defaultWAN } from "@/lib/wan-config"
import {
    currentSetup, detectGuess, detectOneLine, detectRunning, detectTwoLines, detectUnplugged, planGood, planRefused,
    overviewWorking, routerEasy, routerSkipped, setupWifiNetworks, wifiPort,
} from "@/test/fixtures/setup"
import { checkDirect } from "@/test/fixtures/home-vpn"
import { NO_ANSWERS, fromRequest } from "../answers"
import { PASSWORD, chosen, named, noAnswer, openWizard, radio } from "./open"

// These click through many pages, which takes a while on a busy machine.
vi.setConfig({ testTimeout: 20_000 })

const CHOOSE = "Which internet lines do you have?"
const WAN = "Is each line on the right port?"
const WIFI = "Name the home Wi-Fi"
const WAY_IN = "How do people connect from outside?"
const REVIEW = "Check it, then apply"
const page = (name: string) => screen.findByRole("heading", { level: 1, name })
/** The next page is there, and its heading has the focus. */
const arrived = (name: string) => waitFor(() => expect(screen.getByRole("heading", { level: 1, name })).toHaveFocus())
const button = (name: string | RegExp) => screen.getByRole("button", { name })
const port = (line: string) => screen.getByRole("combobox", { name: `Port for ${line}` })
const row = (label: string) => screen.getByText(label, { selector: "dt" }).parentElement!
/** The drawing in words. */
const picture = () => screen.getByRole("img", { name: /^Drawing of/ }).getAttribute("aria-label")
const withWifi = { ...detectTwoLines, ports: [...detectTwoLines.ports, wifiPort] }

/** The review with a password typed, the way everybody gets there. */
async function openReview(answers: Record<string, unknown> = {}, more: Parameters<typeof openWizard>[0] = {}) {
    const w = openWizard({ url: "/setup?step=wifi", kept: chosen(), answers, ...more })
    await page(WIFI)
    await w.user.clear(screen.getByLabelText("Password"))
    await w.user.type(screen.getByLabelText("Password"), PASSWORD)
    await w.user.click(button("Next"))
    await page(REVIEW)
    return w
}

beforeEach(() => {
    sessionStorage.clear()
    localStorage.clear()
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} })
    vi.stubGlobal("scrollTo", vi.fn())
    for (const kind of ["success", "error", "info"] as const) vi.spyOn(toast, kind)
})
afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
})

describe("choosing the lines", () => {
    it("picks what is plugged in and says why", async () => {
        const w = openWizard()
        await page(CHOOSE)
        await waitFor(() => expect(screen.getByRole("radio", { name: /Starlink and a domestic line/ })).toBeChecked())
        expect(screen.getByText(/both plugged in, so this one is picked/)).toBeInTheDocument()
        expect(w.sent("POST /network/setup/detect")).toHaveLength(1)

        await w.user.click(button("Next"))
        await arrived(WAN)
        expect(w.step()).toBe("wan")
        await waitFor(() => expect(w.sent("PUT /setup/wizard")).toEqual([{ wizard: "in_progress", step: "choose" }, { wizard: "in_progress", step: "wan" }]))
    })

    it("leaves a choice made by hand alone when the check ends", async () => {
        const w = openWizard({ answers: { "POST /network/setup/detect": detectRunning, "GET /network/setup/detect": detectRunning } })
        await page(CHOOSE)
        expect(await screen.findByText(/You can already choose/)).toBeInTheDocument()
        expect(button("Next")).toBeDisabled()
        expect(button("Next")).toHaveAccessibleDescription("Choose one, or wait a moment")
        await w.user.click(screen.getByRole("radio", { name: /Starlink only/ }))

        w.unmount()
        openWizard()
        expect(await screen.findByText(/“Starlink and a domestic line” uses both/)).toBeInTheDocument()
        expect(screen.getByRole("radio", { name: /Starlink only/ })).toBeChecked()
    })

    it("still works when the ports can't be checked", async () => {
        const w = openWizard({ answers: { "POST /network/setup/detect": new ApiError("busy", undefined, 500), "GET /network/setup/detect": new ApiError("busy", undefined, 500) } })
        expect(await screen.findByText(/You can still choose by hand/)).toBeInTheDocument()
        await w.user.click(screen.getByRole("radio", { name: /Domestic line only/ }))
        await w.user.click(button("Next"))
        await page("Is the line on the right port?")
        expect(screen.getByText("The ports couldn’t be checked. Choose them by hand.")).toBeInTheDocument()
        expect(button("Next")).toHaveAccessibleDescription("Choose a port for Home internet")
    })
})

describe("the ports", () => {
    it("says whether a dish answered or the ports are a guess", async () => {
        const first = openWizard({ url: "/setup?step=wan", kept: chosen() })
        await page(WAN)
        expect(await screen.findByText(/the Starlink dish answered on its port/)).toBeInTheDocument()
        first.unmount()
        openWizard({ url: "/setup?step=wan", kept: chosen(), answers: { "POST /network/setup/detect": detectGuess, "GET /network/setup/detect": detectGuess } })
        expect(await screen.findByText(/so the ports are a guess/)).toBeInTheDocument()
    })

    it("trades places when a line takes the other's port", async () => {
        const w = openWizard({ url: "/setup?step=wan", kept: chosen() })
        await page(WAN)
        await w.user.click(button("Swap ports"))
        expect(port("Home fiber")).toHaveTextContent("enp2s0")
        expect(port("Starlink")).toHaveTextContent("enp1s0")

        port("Starlink").focus()
        await w.user.keyboard("{Enter}")
        await w.user.click(await screen.findByRole("option", { name: /enp2s0/ }))
        expect(port("Starlink")).toHaveTextContent("enp2s0")
        expect(port("Home fiber")).toHaveTextContent("enp1s0")
    })

    it("shows each port while it looks, and lets people go ahead", async () => {
        const w = openWizard({
            url: "/setup?step=wan", kept: chosen({ domestic: NO_ANSWERS.domestic, starlink: NO_ANSWERS.starlink }),
            answers: { "POST /network/setup/detect": detectRunning, "GET /network/setup/detect": detectRunning },
        })
        await page("Looking for your lines")
        expect(screen.getByText("Cable in, looking for a Starlink dish")).toBeInTheDocument()
        expect(screen.getByText("About 12 seconds left")).toBeInTheDocument()
        await w.user.click(button("Choose the ports yourself"))
        await page(WAN)
        expect(button("Next")).toBeDisabled()
    })

    it("helps with a line that has no cable, or goes on without it", async () => {
        const one = { ...detectOneLine, ports: detectOneLine.ports.map((p) => (p.interface_id === 2 ? { ...p, cable: false } : p)) }
        const w = openWizard({
            url: "/setup?step=wan", kept: chosen({ starlink: NO_ANSWERS.starlink }),
            answers: { "POST /network/setup/detect": one, "GET /network/setup/detect": one },
        })
        await page("Only one line was found")
        expect(screen.getByText(/into either one and make sure the dish has power/)).toBeInTheDocument()
        expect(button("Join its Wi-Fi instead")).toBeInTheDocument()

        await w.user.click(button("Check again"))
        expect(w.sent("POST /network/setup/detect").at(-1)).toMatchObject({ force: true })
        await w.user.click(await screen.findByRole("button", { name: "Continue with one line" }))
        await page(WIFI)
        w.router.navigate("/setup?step=choose")
        await page(CHOOSE)
        expect(screen.getByRole("radio", { name: /Domestic line only/ })).toBeChecked()
    })

    it("only warns when the cable of a line in use is out", async () => {
        const w = openWizard({
            view: routerEasy, url: "/setup?step=wan",
            answers: {
                "POST /network/setup/detect": detectUnplugged, "GET /network/setup/detect": detectUnplugged,
                "GET /network/setup/current": {
                    ...currentSetup,
                    domestic: { ...currentSetup.domestic, wan: defaultWAN("domestic") }, starlink: { ...currentSetup.starlink, wan: defaultWAN("secondary") },
                },
            },
        })
        await page(WAN)
        await waitFor(() => expect(button("Next")).toBeEnabled())
        expect(screen.queryByText("Missing")).not.toBeInTheDocument()
        await w.router.navigate("/setup?step=review")
        await page(REVIEW)
        expect(within(row("Ports")).getByText(/Its cable is out right now/)).toBeInTheDocument()
        await waitFor(() => expect(button("Apply setup")).toBeEnabled())
    })

    it("puts a wrong gateway right next to its field", async () => {
        const w = openWizard({ url: "/setup?step=wan", kept: chosen() })
        await page(WAN)
        await w.user.click(within(screen.getByRole("region", { name: "Home fiber" })).getByRole("switch"))
        const gateway = screen.getByLabelText("Gateway")
        expect(gateway).toHaveValue("192.168.1.1")
        await w.user.clear(gateway)
        expect(button("Next")).toHaveAccessibleDescription("Fill in the gateway")
        await w.user.type(gateway, "192.168.2.1")
        expect(gateway).toBeInvalid()
        expect(gateway).toHaveAccessibleDescription(/For 192.168.1.34 it starts with 192.168.1./)
        expect(button("Next")).toBeDisabled()
        await w.user.clear(gateway)
        await w.user.type(gateway, "192.168.1.254")
        expect(button("Next")).toBeEnabled()
    })

    it("folds the other line while one is set by hand, and leads into the one that is opened", async () => {
        const w = openWizard({ url: "/setup?step=wan", kept: chosen() })
        await page(WAN)
        const line = (name: string) => screen.getByRole("region", { name })
        await w.user.click(within(line("Starlink")).getByRole("switch"))
        expect(within(line("Home fiber")).queryByRole("combobox")).not.toBeInTheDocument()
        const card = line("Home fiber")
        await w.user.click(within(card).getByRole("button", { name: /^Change/ }))
        expect(line("Home fiber")).toBe(card)
        expect(within(card).getByRole("combobox")).toHaveFocus()
        expect(within(line("Starlink")).queryByRole("switch")).not.toBeInTheDocument()
    })

    it("joins the Wi-Fi of a line without a cable", async () => {
        let tries = 0
        const w = openWizard({
            url: "/setup?step=wan", kept: chosen(),
            answers: {
                "POST /network/setup/detect": withWifi, "GET /network/setup/detect": withWifi,
                "POST /network/setup/wifi/join": () => (tries++ === 0 ? new ApiError("Wrong password", undefined, 400) : null),
            },
        })
        await page(WAN)
        await w.user.click(within(screen.getByRole("region", { name: "Starlink" })).getByRole("radio", { name: "Wi-Fi" }))
        await w.user.click(await screen.findByRole("button", { name: /^STARLINK/ }))
        const field = await screen.findByLabelText("Password of STARLINK")
        expect(field).toHaveFocus()
        await w.user.type(field, "wrong-pass{Enter}")
        expect(await screen.findByText(/Couldn’t join. Wrong password/)).toBeInTheDocument()
        await w.user.clear(screen.getByLabelText("Password of STARLINK"))
        await w.user.type(screen.getByLabelText("Password of STARLINK"), "dish-pass-1")
        await w.user.click(button("Join"))
        await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Joined STARLINK"))
        expect(w.sent("POST /network/setup/wifi/join").at(-1)).toEqual({ interface_id: 5, ssid: setupWifiNetworks[0].ssid, psk: "dish-pass-1" })
        expect(sessionStorage.getItem("nasnet-panel.setup.router")).not.toContain("dish-pass-1")
        // The only card is busy with the line now.
        await w.user.click(button("Next"))
        await page(REVIEW)
        expect(screen.queryByText("WIFI")).not.toBeInTheDocument()
    })

    it("finds the port by its cable", async () => {
        let out = false
        const w = openWizard({
            url: "/setup?step=wan", kept: chosen({ starlink: { ...NO_ANSWERS.starlink, port: 3 } }),
            answers: { "POST /network/setup/detect": detectGuess, "GET /network/setup/detect": () => (out ? detectUnplugged : detectGuess) },
        })
        await page(WAN)
        await w.user.click(button("Not sure which port is which?"))
        const dialog = await screen.findByRole("dialog", { name: "Pull out the Starlink cable" })
        expect(within(dialog).getByRole("button", { name: "Use this port" })).toBeDisabled()
        out = true
        expect(await within(dialog).findByText("Just went dark", undefined, { timeout: 3000 })).toBeInTheDocument()
        expect(within(dialog).getByText("Starlink is on enp2s0")).toBeInTheDocument()
        out = false
        expect(await within(dialog).findByText("Cable is back", undefined, { timeout: 3000 })).toBeInTheDocument()
        await w.user.click(within(dialog).getByRole("button", { name: "Use enp2s0 for Starlink" }))
        expect(port("Starlink")).toHaveTextContent("enp2s0")
    })

    it("starts a new check for a cable that was just plugged in", async () => {
        const fresh = { ...detectTwoLines, ports: detectTwoLines.ports.map((p) => (p.interface_id === 4 ? { ...p, cable: true, state: "waiting" as const, cable_changed_at: "2026-12-22T21:39:58Z" } : p)) }
        const w = openWizard({ url: "/setup?step=wan", kept: chosen(), answers: { "GET /network/setup/detect": fresh } })
        await page(WAN)
        await waitFor(() => expect(w.sent("POST /network/setup/detect")).toHaveLength(2), { timeout: 3000 })
        // Two more looks at the same ports don't start another one.
        const looks = w.sent("GET /network/setup/detect").length
        await waitFor(() => expect(w.sent("GET /network/setup/detect").length).toBeGreaterThan(looks + 1), { timeout: 4000 })
        expect(w.sent("POST /network/setup/detect")).toHaveLength(2)
    })
})

describe("the home Wi-Fi", () => {
    it("comes with a name, so Next is all it takes", async () => {
        const w = openWizard({ url: "/setup?step=wifi", kept: chosen({ wifi: NO_ANSWERS.wifi }) })
        await page(WIFI)
        const name = screen.getByLabelText("Wi-Fi name") as HTMLInputElement
        const first = name.value
        expect(first).toMatch(/^[A-Z][a-z]+ [A-Z][a-z]+$/)
        for (let i = 0; i < 5 && name.value === first; i++) await w.user.click(button("Suggest another"))
        const second = name.value
        expect(second).not.toBe(first)
        await w.user.click(button("Next"))
        await page(REVIEW)
        expect(row("Wi-Fi")).toHaveTextContent(second)
        await waitFor(() => expect((w.sent("POST /network/setup/plan").at(-1) as SetupRequest).wifi?.ssid).toBe(second))
    })

    it("asks for the Wi-Fi first when the review is opened without it", async () => {
        openWizard({ url: "/setup?step=review", kept: chosen({ wifi: NO_ANSWERS.wifi }) })
        await page(WIFI)
    })

    it("refuses a name that says too much, and offers another", async () => {
        const w = openWizard({ url: "/setup?step=wifi", kept: chosen() })
        await page(WIFI)
        const name = screen.getByLabelText("Wi-Fi name")
        await w.user.clear(name)
        await w.user.type(name, "Starlink Home")
        expect(name).toBeInvalid()
        expect(name).toHaveAccessibleDescription(/can’t contain “Starlink”/)
        expect(button("Next")).toHaveAccessibleDescription("Pick another name first")
        await w.user.click(button("Use “Rahimi Home”"))
        expect(name).toHaveValue("Rahimi Home")
        expect(button("Next")).toBeEnabled()
    })

    it("doesn't refuse the name the Wi-Fi has now", async () => {
        const config = { id: 1, interface_id: 5, mode: "ap", ssid: "Home VPN", band: "2g", hidden: false, enabled: true }
        const w = openWizard({
            view: routerEasy, url: "/setup?step=wifi",
            answers: {
                "GET /network/wifi/radios": [{ ...radio, role: "lan", mode: "ap", config }],
                "GET /network/setup/current": { ...currentSetup, wifi: { ...currentSetup.wifi!, ssid: "Home VPN" } },
            },
        })
        await page(WIFI)
        const name = screen.getByLabelText("Wi-Fi name")
        expect(name).toHaveValue("Home VPN")
        await waitFor(() => expect(button("Next")).toBeEnabled())
        await w.user.type(name, " 2")
        expect(name).toBeInvalid()
        await w.user.click(button("Use “Home VPN”"))
        await w.user.click(button("Next"))
        await page(REVIEW)
        expect(row("Wi-Fi")).toHaveTextContent("Home VPN")
    })

    it("never offers the name it just refused", async () => {
        const config = { id: 1, interface_id: 5, mode: "ap", ssid: "Home VPN", band: "2g", hidden: false, enabled: true }
        const w = openWizard({
            view: routerEasy, url: "/setup?step=wifi",
            answers: {
                "GET /network/wifi/radios": [{ ...radio, role: "lan", mode: "ap", config }],
                "GET /network/setup/current": { ...currentSetup, wifi: { ...currentSetup.wifi!, ssid: "Home VPN" } },
            },
        })
        await page(WIFI)
        await waitFor(() => expect(button("Next")).toBeEnabled())
        // the name it has now is fine, the two made from it are new
        await w.user.click(screen.getByRole("switch", { name: "Split across bands" }))
        expect(screen.getByLabelText("Wi-Fi name")).toBeInvalid()
        expect(screen.queryByRole("button", { name: "Use “Home VPN”" })).not.toBeInTheDocument()
        await w.user.click(button("Use “Home”"))
        expect(button("Next")).toBeEnabled()
    })

    it("makes a name for each band when somebody wants two", async () => {
        const w = openWizard({ url: "/setup?step=wifi", kept: chosen() })
        await page(WIFI)
        const split = screen.getByRole("switch", { name: "Split across bands" })
        expect(split).not.toBeChecked()
        await w.user.click(split)
        expect(split).toHaveAccessibleDescription(/Rahimi Home-2.4G.* and .*Rahimi Home-5G/)
        const name = screen.getByLabelText("Wi-Fi name")
        await w.user.type(name, " of the whole family")
        expect(name).toBeInvalid()
        await w.user.clear(name)
        await w.user.type(name, "Attic")
        await w.user.click(button("Next"))
        await page(REVIEW)
        expect(row("Wi-Fi")).toHaveTextContent("Attic-2.4G")
        expect(row("Wi-Fi")).toHaveTextContent("Attic-5G")
        await waitFor(() => expect((w.sent("POST /network/setup/plan").at(-1) as SetupRequest).wifi).toMatchObject({ ssid: "Attic-2.4G", ssid_5g: "Attic-5G", both_bands: true }))
    })

    it("offers a password, and asks for a typed one again after a reload", async () => {
        const w = openWizard({ url: "/setup?step=wifi", kept: chosen() })
        await page(WIFI)
        const offered = (screen.getByLabelText("Password") as HTMLInputElement).value
        expect(offered.length).toBeGreaterThanOrEqual(8)
        await w.user.click(button("Next"))
        await page(REVIEW)
        await waitFor(() => expect((w.sent("POST /network/setup/plan").at(-1) as SetupRequest).wifi?.psk).toBe(offered))
        expect(JSON.stringify(sessionStorage)).not.toContain(offered)

        w.unmount()
        openWizard({ url: "/setup?step=review" })
        await page(REVIEW)
        expect(within(row("Wi-Fi")).getByText(/Passwords aren’t kept when the page reloads/)).toBeInTheDocument()
        expect(button("Apply setup")).toBeDisabled()
    })

    it("has no page without a card", async () => {
        const w = openWizard({ url: "/setup?step=wan", kept: chosen(), answers: { "GET /network/wifi/radios": [] } })
        await page(WAN)
        await w.user.click(button("Next"))
        await page(REVIEW)
        await waitFor(() => expect((w.sent("POST /network/setup/plan").at(-1) as SetupRequest).wifi).toBeNull())
        await w.user.click(button("Back"))
        await page(WAN)
    })
})

describe("the review", () => {
    it("passes the VPN server's step when it's on", async () => {
        const server = { ...NO_ANSWERS.vpnServer, on: true, way: "public_ip" as const, person: "Sara" }
        const w = openWizard({ url: "/setup?step=wifi", kept: { ...named(), vpnServer: server }, answers: { "GET /home-vpn/check": checkDirect } })
        await page(WIFI)
        await w.user.type(screen.getByLabelText("Password"), PASSWORD)
        await w.user.click(button("Next"))
        await page(WAY_IN)
        expect(w.step()).toBe("vpnServer")
        await waitFor(() => expect(button("Next")).toBeEnabled())
        await w.user.click(button("Next"))
        await page(REVIEW)
        await w.user.click(button("Back"))
        await page(WAY_IN)
    })

    it("puts what the router says at the row it's about", async () => {
        await openReview({ "POST /network/setup/plan": planRefused })
        expect(await within(row("Wi-Fi")).findByText("The name can't contain starlink.")).toBeInTheDocument()
        expect(within(row("Home address")).getByText(/already used by Home fiber/)).toBeInTheDocument()
        expect(button("Apply setup")).toHaveAccessibleDescription("Fix what is marked first")
    })

    it("puts what is wrong with a line under that line", async () => {
        const verdicts = [{ rule: "setup_address", level: "reject", message: "192.168.1.69 is already the address of Starlink.", field: "domestic.wan.static_address" }]
        await openReview({ "POST /network/setup/plan": { ...planGood, verdicts } })
        const said = await within(row("Ports")).findByText("192.168.1.69 is already the address of Starlink.")
        expect(said.compareDocumentPosition(within(row("Ports")).getByText(/^Starlink on/)) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    })

    it("needs a yes for a question", async () => {
        const ask = { ...planGood, verdicts: [{ rule: "setup_home", level: "confirm", message: "This router gets no home network, so the panel only opens over an internet line. Type CONFIRM to continue.", field: "home.interface_ids" }] }
        const w = await openReview({ "POST /network/setup/plan": ask })
        expect(await screen.findByText("This router gets no home network, so the panel only opens over an internet line.")).toBeInTheDocument()
        expect(button("Apply setup")).toBeDisabled()
        await w.user.click(screen.getByRole("checkbox", { name: "Yes, go on anyway" }))
        await w.user.click(button("Apply setup"))
        await waitFor(() => expect(w.sent("POST /network/setup/apply")).toEqual([expect.objectContaining({ confirmed: true })]))
    })

    it("doesn't wait for a check that fails, and applies once", async () => {
        const w = await openReview({ "POST /network/setup/plan": new ApiError("later", undefined, 500) })
        expect(await screen.findByText(/couldn’t check this yet/)).toBeInTheDocument()
        const rest = globalThis.fetch
        const slow = vi.fn((url: string, init?: RequestInit) => (url.endsWith("/setup/apply") ? new Promise<Response>(() => {}) : rest(url, init)))
        vi.stubGlobal("fetch", slow)
        const form = button("Apply setup").closest("form")!
        fireEvent.submit(form)
        fireEvent.submit(form)
        await w.user.dblClick(button(/Apply setup/))
        expect(slow.mock.calls.filter(([url]) => url.endsWith("/setup/apply"))).toHaveLength(1)
        expect(button("Back")).toBeDisabled()
    })

    it("tells why the setup wasn't applied, and asks with the same number after silence", async () => {
        let tries = 0
        const w = await openReview({ "POST /network/setup/apply": () => (tries++ === 0 ? noAnswer() : new ApiError("Another change is running", undefined, 409)) })
        await waitFor(() => expect(button("Apply setup")).toBeEnabled())
        await w.user.click(button("Apply setup"))
        expect(await screen.findByText("The router didn’t answer. Try again.")).toBeInTheDocument()
        await w.user.click(button("Apply setup"))
        expect(await screen.findByText("Another change is running")).toBeInTheDocument()
        const [first, second] = w.sent("POST /network/setup/apply") as SetupRequest[]
        expect(first.request_id).toBeTruthy()
        expect(second.request_id).toBe(first.request_id)
        await page(REVIEW)
    })

    it("takes a WireGuard link and never stores it", async () => {
        const link = "wireguard://sample@198.51.100.24:51820?publickey=sample#Frankfurt"
        const w = await openReview({
            "POST /network/vpn/parse": { private_key: "x", address: "10.66.0.2/32", suggested_name: "Frankfurt", peer: { public_key: "y", allowed_ips: ["0.0.0.0/0"], endpoint: "198.51.100.24:51820" } },
        })
        await w.user.click(button("Change VPN"))
        const dialog = await screen.findByRole("dialog", { name: "Which VPN carries foreign sites?" })
        await w.user.click(within(dialog).getByRole("radio", { name: /My own WireGuard/ }))
        await w.user.click(within(dialog).getByRole("textbox", { name: /Paste a config/ }))
        await w.user.paste(link)
        expect(await within(dialog).findByText(/Link read, server/)).toHaveTextContent("198.51.100.24")
        expect(within(dialog).getByLabelText("Name")).toHaveValue("Frankfurt")
        await w.user.click(within(dialog).getByRole("button", { name: "Use Frankfurt" }))
        await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument())
        expect(toast.success).toHaveBeenCalledWith("Saved. Nothing is applied yet.")
        expect(row("VPN")).toHaveTextContent("Frankfurt")
        expect((w.sent("POST /network/setup/plan").at(-1) as SetupRequest).vpn).toEqual({ source: "own", text: link, name: "Frankfurt" })
        expect(JSON.stringify(sessionStorage)).not.toContain("wireguard://")

        w.unmount()
        openWizard({ url: "/setup?step=review" })
        await page(REVIEW)
        expect(within(row("VPN")).getByText(/Paste the config again/)).toBeInTheDocument()
    })

    it("says what is wrong with a config next to the box", async () => {
        const w = await openReview({ "POST /network/vpn/parse": new ApiError("The key is missing", undefined, 400) })
        await w.user.click(button("Change VPN"))
        const dialog = await screen.findByRole("dialog")
        await w.user.click(within(dialog).getByRole("radio", { name: /My own WireGuard/ }))
        const box = within(dialog).getByRole("textbox", { name: /Paste a config/ })
        await w.user.click(box)
        await w.user.paste("[Interface]")
        await waitFor(() => expect(box).toHaveAccessibleDescription("The key is missing"), { timeout: 2000 })
        expect(within(dialog).getByRole("button", { name: "Use My WireGuard" })).toBeDisabled()
    })

    it("refuses a home address a line already uses", async () => {
        const w = await openReview()
        await w.user.click(button("Change Home address"))
        const dialog = await screen.findByRole("dialog", { name: "Home ports and address" })
        const address = within(dialog).getByLabelText("Home address")
        await w.user.clear(address)
        await w.user.type(address, "192.168.1.5")
        expect(address).toHaveAccessibleDescription(/Home fiber already uses 192.168.1.x/)
        expect(within(dialog).getByRole("button", { name: "Save" })).toBeDisabled()
        await w.user.clear(address)
        await w.user.type(address, "192.168.50.1")
        await w.user.click(within(dialog).getByRole("checkbox", { name: "enp4s0" }))
        await w.user.click(within(dialog).getByRole("button", { name: "Save" }))
        await waitFor(() => expect(row("Home address")).toHaveTextContent("192.168.50.1"))
        expect((w.sent("POST /network/setup/plan").at(-1) as SetupRequest).home).toEqual({ interface_ids: [3], cidr: "192.168.50.1/24" })
    })

    it("keeps the dialog open when the router refuses the address", async () => {
        const w = await openReview({
            "POST /network/setup/plan": (body: unknown) => ((body as SetupRequest).home.cidr === "192.168.50.1/24"
                ? { ...planGood, verdicts: [{ rule: "V12", level: "reject", message: "192.168.50.0/24 is in use.", field: "home.cidr" }] } : planGood),
        })
        await w.user.click(button("Change Home address"))
        const dialog = await screen.findByRole("dialog")
        await w.user.clear(within(dialog).getByLabelText("Home address"))
        await w.user.type(within(dialog).getByLabelText("Home address"), "192.168.50.1{Enter}")
        expect(await within(dialog).findByText("192.168.50.0/24 is in use.")).toBeInTheDocument()
        await w.user.keyboard("{Escape}")
        await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument())
        expect(row("Home address")).toHaveTextContent("10.77.0.1")
    })

    it("comes straight back from changing the lines", async () => {
        const w = await openReview()
        await w.user.click(button("Change Ports"))
        await page(WAN)
        await w.user.click(button("Swap ports"))
        await w.user.click(button("Next"))
        await page(REVIEW)
        expect(row("Ports")).toHaveTextContent("Home fiber on enp2s0")
        // The password is still there, so nothing has to be typed again.
        await waitFor(() => expect(button("Apply setup")).toBeEnabled())
    })
})

describe("when the router leaves something out", () => {
    const broken = new ApiError("busy", undefined, 500)
    /** Fails until told otherwise. */
    const later = (answer: unknown) => {
        let up = false
        return { up: () => { up = true }, say: () => (up ? answer : broken) }
    }
    const byWifi = () => chosen({
        setup: "starlink_only", wifi: { ...NO_ANSWERS.wifi, off: true },
        starlink: { ...NO_ANSWERS.starlink, via: "wifi", join: { ssid: "Cafe Guest", secure: false } },
    })

    it("doesn't take a Wi-Fi it couldn't read for no Wi-Fi", async () => {
        const cards = later([radio])
        const w = openWizard({ view: routerEasy, url: "/setup?step=review", answers: { "GET /network/wifi/radios": cards.say } })
        await page(REVIEW)
        expect(await within(row("Wi-Fi")).findByText(/couldn’t be read/)).toBeInTheDocument()
        expect(button("Apply setup")).toBeDisabled()
        expect(button("Apply setup")).toHaveAccessibleDescription("Something couldn’t be read yet")
        expect(w.sent("POST /network/setup/plan")).toEqual([])
        cards.up()
        await w.user.click(within(row("Wi-Fi")).getByRole("button", { name: "Try again" }))
        await waitFor(() => expect(button("Apply setup")).toBeEnabled())
        expect(row("Wi-Fi")).toHaveTextContent("Rahimi Home")
        expect((w.sent("POST /network/setup/plan").at(-1) as SetupRequest).wifi).toMatchObject({ ssid: "Rahimi Home" })
    })

    it("stays with a line over Wi-Fi until the card is known", async () => {
        const cards = later([radio])
        const w = openWizard({ url: "/setup?step=wan", kept: byWifi(), answers: { "GET /network/wifi/radios": cards.say, "GET /network/setup/detect": withWifi, "POST /network/setup/detect": withWifi } })
        await page("Is the line on the right port?")
        expect(await screen.findByText(/The router’s Wi-Fi couldn’t be read/)).toBeInTheDocument()
        expect(button("Next")).toHaveAccessibleDescription("Something couldn’t be read yet")
        expect(button("Next")).toBeDisabled()
        cards.up()
        await w.user.click(button("Try again"))
        await waitFor(() => expect(button("Next")).toBeEnabled())
    })

    it("doesn't take ports it couldn't read for no ports", async () => {
        const ports = later(withWifi)
        const w = openWizard({
            url: "/setup?step=review", kept: byWifi(),
            answers: { "POST /network/setup/detect": ports.say, "GET /network/setup/detect": ports.say, "GET /network/interfaces": broken },
        })
        await page(REVIEW)
        expect(await within(row("Home ports")).findByText(/couldn’t be read/)).toBeInTheDocument()
        expect(button("Apply setup")).toBeDisabled()
        expect(w.sent("POST /network/setup/plan")).toEqual([])
        ports.up()
        await w.user.click(within(row("Home ports")).getByRole("button", { name: "Try again" }))
        await waitFor(() => expect(button("Apply setup")).toBeEnabled())
        expect(row("Home ports")).toHaveTextContent("enp3s0")
    })

    it("doesn't start empty when the setup in use can't be read", async () => {
        const now = later(currentSetup)
        const w = openWizard({ view: routerEasy, answers: { "GET /network/setup/current": now.say } })
        await page("The router’s settings couldn’t be read")
        now.up()
        await w.user.click(button("Try again"))
        await page(CHOOSE)
        expect(screen.getByRole("radio", { name: /Starlink and a domestic line/ })).toBeChecked()
        expect(screen.getByText("Nothing changes on this router until you apply.")).toBeInTheDocument()
    })
})

describe("going back, reloading and leaving", () => {
    it("follows the browser's own buttons without losing answers", async () => {
        const w = openWizard()
        await page(CHOOSE)
        await w.user.click(await screen.findByRole("radio", { name: /Starlink only/ }))
        await w.user.click(button("Next"))
        await page("Is the line on the right port?")
        await w.router.navigate(-1)
        await page(CHOOSE)
        expect(screen.getByRole("radio", { name: /Starlink only/ })).toBeChecked()
        await w.router.navigate(1)
        await page("Is the line on the right port?")
    })

    it("goes on where another browser stopped, and no further than the answers", async () => {
        const w = openWizard({ url: "/setup?step=review" })
        await page(CHOOSE)
        await waitFor(() => expect(w.step()).toBe("choose"))
        w.unmount()
        openWizard({ view: { ...routerSkipped, step: "wifi" }, kept: chosen() })
        await page(WIFI)
    })

    it.each([["choose", CHOOSE], ["wan", WAN], ["wifi", WIFI], ["review", REVIEW]])("can be skipped at %s", async (step, title) => {
        const w = openWizard({ url: `/setup?step=${step}`, kept: step === "review" ? named() : chosen() })
        await page(title)
        await w.user.click(button("Skip setup"))
        await screen.findByText("Another page")
        expect(w.router.state.location.pathname).toBe("/dashboard")
        expect(w.sent("PUT /setup/wizard").at(-1)).toEqual({ wizard: "skipped", step })
        expect(toast.info).toHaveBeenCalledWith("Setup skipped. Finish it from the dashboard any time.")
    })

    it("stays when skipping didn't reach the router", async () => {
        const w = openWizard({ answers: { "PUT /setup/wizard": new ApiError("down", undefined, 500) } })
        await page(CHOOSE)
        await w.user.click(button("Skip setup"))
        await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Couldn't skip right now. Try again."))
        await page(CHOOSE)
    })

    it("starts from the setup in use on a router that has one", async () => {
        const w = openWizard({ view: routerEasy })
        await page(CHOOSE)
        expect(screen.getByText("Nothing changes on this router until you apply.")).toBeInTheDocument()
        expect(screen.getByRole("radio", { name: /Starlink and a domestic line/ })).toBeChecked()
        await w.router.navigate("/setup?step=review")
        await page(REVIEW)
        expect(row("Ports")).toHaveTextContent("Home fiber on enp1s0")
        // The router keeps its password, so an empty one means "as it is".
        await waitFor(() => expect(button("Apply setup")).toBeEnabled())
        expect((w.sent("POST /network/setup/plan").at(-1) as SetupRequest).wifi).toMatchObject({ ssid: currentSetup.wifi!.ssid, psk: "" })
        await w.user.click(button("Close"))
        await screen.findByText("Another page")
        expect(w.sent("PUT /setup/wizard")).toEqual([])
    })

    it("doesn't say the Wi-Fi stays on when it isn't", async () => {
        const home = { ...overviewWorking.home, wifi_live: { state: "failed" as const, reason: "not_started" as const, network: "" } }
        openWizard({ view: routerEasy, url: "/setup?step=review", answers: { "GET /network/overview": { ...overviewWorking, home } } })
        await page(REVIEW)
        await waitFor(() => expect(picture()).toMatch(/Rahimi Home, stays as it is, over Wi-Fi: not working/))
    })

    it("says what stays when a second setup changes nothing", async () => {
        const w = openWizard({ view: routerEasy, url: "/setup?step=review" })
        await page(REVIEW)
        await waitFor(() => expect(picture()).toMatch(/NasNet VPN, stays connected, over Starlink: working/))
        expect(picture()).toMatch(/Rahimi Home, stays on, over Wi-Fi: working/)
        expect(picture()).not.toMatch(/when you apply/)
        expect(row("VPN")).toHaveTextContent("Free, already added")
        for (const label of ["Ports", "VPN", "Wi-Fi", "Home ports", "Home address"]) expect(row(label)).toHaveTextContent("No change")

        await w.router.navigate("/setup?step=wan")
        await page(WAN)
        expect(picture()).toContain("NasNet VPN, connected")
        w.unmount()
        openWizard({ url: "/setup?step=review", kept: named() })
        await page(REVIEW)
        expect(picture()).toMatch(/NasNet VPN, added when you apply.*Rahimi Home, starts when you apply/)
        expect(screen.queryByText("No change")).not.toBeInTheDocument()
    })

    it("says what a second setup changes", async () => {
        const now = fromRequest(currentSetup, true)
        const one = openWizard({ view: routerEasy, url: "/setup?step=review", kept: { ...now, wifi: { ...now.wifi, ssid: "Garden" }, home: { ...now.home, ports: [3] } } })
        await page(REVIEW)
        await waitFor(() => expect(picture()).toContain("NasNet VPN, stays connected"))
        expect(picture()).toContain("Garden, changes when you apply")
        for (const label of ["Wi-Fi", "Home ports"]) expect(row(label)).toHaveTextContent("Will change")
        for (const label of ["Ports", "VPN", "Home address"]) expect(row(label)).toHaveTextContent("No change")
        one.unmount()

        openWizard({
            view: routerEasy, url: "/setup?step=review", answers: { "GET /network/setup/current": { ...currentSetup, wifi: null } },
            kept: { ...fromRequest({ ...currentSetup, wifi: null }, true), wifi: now.wifi, vpn: { source: "own", name: "Frankfurt", server: "", known: true } },
        })
        await page(REVIEW)
        await waitFor(() => expect(row("VPN")).toHaveTextContent("Will change"))
        expect(picture()).toMatch(/Frankfurt, takes over when you apply.*Rahimi Home, starts when you apply/)
    })

    it("doesn't draw the VPN over a line it isn't on yet", async () => {
        const now = fromRequest(currentSetup, true)
        openWizard({ view: routerEasy, url: "/setup?step=review", kept: { ...now, domestic: { ...now.domestic, port: 2 }, starlink: { ...now.starlink, port: 1 } } })
        await page(REVIEW)
        await waitFor(() => expect(row("Ports")).toHaveTextContent("Will change"))
        expect(picture()).toContain("NasNet VPN, stays as it is")
        expect(row("VPN")).toHaveTextContent("No change")
    })

    it("drops its notes when the settings changed somewhere else", async () => {
        const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 30_000 } } })
        const one = openWizard({ view: routerEasy, client })
        await page(CHOOSE)
        await one.user.click(screen.getByRole("radio", { name: /Starlink only/ }))
        one.unmount()
        const two = openWizard({ view: routerEasy, client })
        await page(CHOOSE)
        expect(screen.getByRole("radio", { name: /Starlink only/ })).toBeChecked()
        two.unmount()

        openWizard({
            view: routerEasy, client, url: "/setup?step=review",
            answers: { "GET /network/setup/current": { ...currentSetup, wifi: { ...currentSetup.wifi!, ssid: "Garden" }, home: { ...currentSetup.home, cidr: "10.99.0.1/24" } } },
        })
        await page(REVIEW)
        expect(row("Wi-Fi")).toHaveTextContent("Garden")
        expect(row("Home address")).toHaveTextContent("10.99.0.1")
        expect(row("Ports")).toHaveTextContent("Home fiber on enp1s0")
    })

    it("keeps one drawing on the page from step to step", async () => {
        const w = openWizard({ url: "/setup?step=choose", kept: chosen() })
        await page(CHOOSE)
        const drawing = document.querySelector("[data-stage=choose] > *")
        expect(drawing).not.toBeNull()
        await w.user.click(button("Next"))
        await page(WAN)
        expect(document.querySelector("[data-stage=wan] > *")).toBe(drawing)
        await w.user.click(button("Next"))
        await page(WIFI)
        expect(document.querySelector("[data-stage=wifi] > *")).toBe(drawing)
        await w.user.click(button("Next"))
        await page(REVIEW)
        await w.user.click(button("Back"))
        await page(WIFI)
        expect(document.querySelector("[data-stage=wifi] > *")).toBe(drawing)
    })

    it("can be finished with the keyboard alone", async () => {
        const w = openWizard({ answers: { "GET /network/setup/detect": detectTwoLines } })
        await page(CHOOSE)
        await waitFor(() => expect(button("Next")).toBeEnabled())
        screen.getByRole("radio", { name: /Starlink and a domestic line/ }).focus()
        await w.user.keyboard("{Enter}")
        await arrived(WAN)
        button("Next").focus()
        await w.user.keyboard("{Enter}")
        await arrived(WIFI)
        await w.user.type(screen.getByLabelText("Wi-Fi name"), "{Enter}")
        await arrived(REVIEW)
        await waitFor(() => expect(button("Apply setup")).toBeEnabled())
        button("Apply setup").focus()
        await w.user.keyboard("{Enter}")
        await waitFor(() => expect(w.sent("POST /network/setup/apply")).toHaveLength(1))
    })
})
