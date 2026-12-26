import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { screen, waitFor, within } from "@testing-library/react"
import i18n from "@/i18n"
import { ApiError } from "@/lib/api"
import { toast } from "@/lib/toast"
import type { HomeVPNView } from "@/lib/types/home-vpn"
import { openRouterPage } from "@/test/router-page"
import {
    checkNotReached, checkReached, sitesFound, viewAddressChanged, viewByHand, viewLineDown, viewNoModem, viewOn, viewOwnDomain, viewPortClosed,
    viewStarting, viewSwitchedOff, viewVPNDown, viewVPS, viewVPSDown,
} from "@/test/fixtures/home-vpn"
import { routerEasy } from "@/test/fixtures/setup"

beforeEach(() => {
    localStorage.clear()
    vi.useFakeTimers({ now: new Date("2026-12-22T21:40:00Z"), toFake: ["Date"] })
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} })
    for (const kind of ["success", "error", "warning", "info"] as const) vi.spyOn(toast, kind).mockReturnValue(1)
})
afterEach(async () => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    await i18n.changeLanguage("en")
})

const open = (view: unknown, answers: Record<string, unknown> = {}) => openRouterPage("/vpn-server", routerEasy, { "GET /home-vpn": view, ...answers })
const title = (name: string) => screen.findByRole("heading", { level: 2, name })
const card = (name: string | RegExp) => within(screen.getByRole("region", { name }))
const way = (name: string) => screen.getByRole("radio", { name })
/** What is behind the three dots. */
async function more(user: Awaited<ReturnType<typeof open>>["user"]) {
    await user.click(screen.getByRole("button", { name: "More" }))
    return (await screen.findAllByRole("menuitem")).map((item) => item.textContent)
}
const row = (name: string) => within(screen.getByText(name, { selector: "bdi" }).closest("li")!)

describe("a VPN server that works", () => {
    it("tells what people connect through, who they are and what they can open", async () => {
        await open(viewOn)
        await title("VPN server is working")
        expect(screen.getByText("People can connect. Checked 10 minutes ago.")).toBeVisible()
        const hero = card("VPN server is working")
        for (const text of ["People connect through", "203.0.113.57", "Port 443, open on your modem"]) expect(hero.getByText(text)).toBeVisible()
        expect(way("Public IP")).toBeChecked()
        expect(way("VPS in Iran")).not.toBeChecked()
        // Nothing is wrong with it, so it stays out of the way.
        expect(hero.queryByText("www.example.org")).not.toBeInTheDocument()
        expect(screen.getByRole("switch", { name: "VPN server" })).toBeChecked()

        const people = card("2 of 3 people connected")
        expect(people.getByRole("button", { name: "Add a person" })).toBeEnabled()
        expect(row("Sara").getByText("Connected").parentElement).toHaveTextContent("Connected, 5.6 Mb/s")
        expect(row("Mina").getByText(/^Last seen today, /)).toBeVisible()
    })

    it("leaves the address of a VPS alone", async () => {
        const { user } = await open(viewVPS)
        await title("VPN server is working")
        expect(screen.getByText("Port 443, open on the VPS")).toBeVisible()
        expect(way("VPS in Iran")).toBeChecked()
        expect(await more(user)).toEqual(["Reality targetwww.example.org", "Remove VPN server"])
    })

    it("doesn't hide a Reality target that went bad", async () => {
        const { user } = await open({ ...viewOn, site: { ...viewOn.site!, ok: false } }, { "GET /home-vpn/sites": sitesFound })
        const says = within(await screen.findByRole("alert"))
        expect(says.getByText("Reality target")).toBeVisible()
        expect(says.getByText("www.example.org doesn’t pass the check any more.")).toBeVisible()
        await user.click(says.getByRole("button", { name: "Choose another one" }))
        expect(await screen.findByRole("dialog", { name: "Choose a Reality target" })).toBeVisible()
    })

    it.each<[string, HomeVPNView]>([["the address changed", viewAddressChanged], ["the VPS is silent", viewVPSDown]])("not even while %s", async (_, view) => {
        await open({ ...view, site: { ...viewOn.site!, ok: false } })
        expect(within(await screen.findByRole("alert")).getByRole("button", { name: "Choose another one" })).toBeVisible()
    })

    it.each<[string, HomeVPNView, string]>([
        ["on the VPS", viewVPS, "Port 443, open on the VPS"],
        ["closed", viewPortClosed, "Port 443, closed from outside"],
        ["on a line that is down", viewLineDown, "Port 443 on Home internet"],
        ["moved", { ...viewOn, port: 8443 }, "Port 8443, open on your modem"],
    ])("tells about a port that is %s", async (_, view, says) => {
        await open(view)
        expect(await screen.findByText(says)).toBeVisible()
    })

    it("copies the address", async () => {
        vi.stubGlobal("isSecureContext", true)
        const { user } = await open(viewOn)
        await title("VPN server is working")
        const copied = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue()
        await user.click(screen.getByRole("button", { name: "Copy 203.0.113.57" }))
        expect(copied).toHaveBeenCalledWith("203.0.113.57")
        await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Copied"))
    })

    it("knows a router without a modem, and one that hasn't got anybody", async () => {
        const { user } = await open({ ...viewNoModem, people: [], connected: 0 })
        await title("VPN server is working")
        expect(screen.getByText("Port 443 on Home internet")).toBeVisible()
        expect(screen.getByRole("heading", { name: "Nobody added yet" })).toBeVisible()
        // Moving the port takes a setup, which needs somebody's name.
        expect(await more(user)).toEqual(["Reality targetwww.example.org", "Use my own domain", "Remove VPN server"])
    })
})

describe("switching", () => {
    it("turns it off, and on again", async () => {
        let view = viewOn
        const { user, sent } = await open(() => view, { "PUT /home-vpn/on": (body: unknown) => (view = (body as { on: boolean }).on ? viewStarting : viewSwitchedOff) })
        await title("VPN server is working")
        await user.click(screen.getByRole("switch", { name: "VPN server" }))
        await title("VPN server is off")
        expect(toast.success).toHaveBeenCalledWith("VPN server is off")
        expect(screen.getByText("Port 443, closed while this is off")).toBeVisible()
        expect(screen.getByRole("heading", { name: "3 people, nobody connected" })).toBeVisible()
        expect(await more(user)).toEqual(["Reality targetwww.example.org", "Use my own domain", "Remove VPN server"])
        await user.keyboard("{Escape}")

        // The switch is enough, so there is no second way beside it.
        expect(screen.queryByRole("button", { name: "Turn on" })).toBeNull()
        await user.click(screen.getByRole("switch", { name: "VPN server" }))
        await title("VPN server is starting")
        expect(toast.success).toHaveBeenCalledWith("VPN server is on")
        expect(sent("PUT /home-vpn/on")).toEqual([{ on: false }, { on: true }])
    })

    it("stays as it was when that fails", async () => {
        const { user } = await open(viewOn, { "PUT /home-vpn/on": new ApiError("boom", undefined, 500) })
        await title("VPN server is working")
        await user.click(screen.getByRole("switch", { name: "VPN server" }))
        await waitFor(() => expect(toast.error).toHaveBeenCalledWith("That didn’t work", { description: "boom" }))
        expect(screen.getByRole("switch", { name: "VPN server" })).toBeChecked()
    })

    it("shows that it works on it, until the router answers", async () => {
        let answer = (_: unknown) => {}
        const { user } = await open(viewOn, { "PUT /home-vpn/on": () => new Promise((resolve) => { answer = resolve }) })
        await title("VPN server is working")
        await user.click(screen.getByRole("switch", { name: "VPN server" }))
        expect(screen.getByRole("switch", { name: "VPN server" })).toBeDisabled()
        answer(viewSwitchedOff)
        await title("VPN server is off")
        expect(screen.getByRole("switch", { name: "VPN server" })).toBeEnabled()
    })

    it.each([["en", "That didn’t work", "The router took too long to answer. Look again in a minute."], ["fa", "انجام نشد", "جواب روتر خیلی طول کشید. یک دقیقه دیگر دوباره نگاه کنید."]])(
        "has its own words for a router that takes too long: %s", async (lng, failed, late) => {
            await i18n.changeLanguage(lng)
            const { user } = await open(viewSwitchedOff, { "PUT /home-vpn/on": () => { throw new ApiError("Request timed out", "TIMEOUT") } })
            await user.click((await screen.findAllByRole("switch"))[0])
            await waitFor(() => expect(toast.error).toHaveBeenCalledWith(failed, { description: late }))
        })

    it("says it in the page too, when it can't be read", async () => {
        await i18n.changeLanguage("fa")
        await open(() => { throw new ApiError("Request timed out", "TIMEOUT") })
        expect(await screen.findByRole("alert")).toHaveTextContent("جواب روتر خیلی طول کشید.")
    })

    it("can't be turned on without a home internet line, and says why", async () => {
        await open({ ...viewSwitchedOff, line: null, can_set_up: false, why_not: "no_domestic_line" })
        await title("VPN server is off")
        expect(screen.getByRole("switch", { name: "VPN server" })).toBeDisabled()
        expect(screen.getByText("It needs a home internet line first.")).toBeVisible()
    })

    it("turns one person off", async () => {
        const { user, sent } = await open(viewOn)
        await title("VPN server is working")
        await user.click(screen.getByRole("switch", { name: "Sara can connect" }))
        await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Sara can’t connect now"))
        expect(sent("PUT /home-vpn/people/7")).toEqual([{ on: false }])
        // read again, so the list tells the truth
        await waitFor(() => expect(sent("GET /home-vpn").length).toBeGreaterThan(1))
    })
})

describe("when something is wrong", () => {
    it.each<[string, HomeVPNView, RegExp, string, string]>([
        ["Foreign sites don’t open", viewVPNDown, /NasNet VPN is down\. People still connect/, "Open VPN", "/wan#vpn"],
        ["Home internet is down", viewLineDown, /Nobody away from home can connect until it’s back/, "Open WAN", "/wan"],
    ])("says %s and leads to the page that helps", async (name, view, lead, link, to) => {
        await open(view)
        await title(name)
        expect(await screen.findByText(lead)).toBeVisible()
        expect(screen.getByRole("link", { name: link })).toHaveAttribute("href", to)
    })

    it("shows the port forward to look for on a modem somebody set up by hand", async () => {
        await open({ ...viewPortClosed, modem: { ...viewByHand.modem!, outside: "not_reached" } })
        await title("People can’t connect")
        const value = (label: string) => screen.getByText(label, { selector: "dt" }).nextElementSibling
        await waitFor(() => expect(value("To address")).toHaveTextContent("192.168.1.34"))
        expect(value("Outside port")).toHaveTextContent("443")
        expect(screen.getByRole("link", { name: "Open the modem’s page" })).toHaveAttribute("href", "http://192.168.1.1")
    })

    it.each([[checkReached, "success", "People can connect again"], [checkNotReached, "warning", "Port 443 is still closed"]] as const)(
        "calls from outside again and tells the answer", async (check, kind, says) => {
            const { user, sent } = await open(viewPortClosed, { "GET /home-vpn/check": check })
            await title("People can’t connect")
            const before = sent("GET /home-vpn").length
            await user.click(screen.getByRole("button", { name: "Check again" }))
            await waitFor(() => expect(toast[kind]).toHaveBeenCalledWith(says))
            expect(sent("POST /home-vpn/check")).toEqual([{ kind: "public_ip", port: 443, call: true }])
            expect(sent("GET /home-vpn").length).toBeGreaterThan(before)
            // and it can be asked once more
            await user.click(screen.getByRole("button", { name: "Check again" }))
            await waitFor(() => expect(toast[kind]).toHaveBeenCalledTimes(2))
        })

    it("doesn't stay busy when the check can't start", async () => {
        const { user } = await open(viewPortClosed, { "POST /home-vpn/check": new ApiError("boom", undefined, 500) })
        await title("People can’t connect")
        await user.click(screen.getByRole("button", { name: "Check again" }))
        await waitFor(() => expect(toast.error).toHaveBeenCalledWith("That didn’t work", { description: "boom" }))
        expect(screen.getByRole("button", { name: "Check again" })).toBeEnabled()
    })

    it("tells that a silent VPS leaves home alone", async () => {
        const { user } = await open(viewVPSDown)
        await title("The VPS doesn’t answer")
        expect(screen.getByText(/^It went silent at /)).toBeVisible()
        expect(screen.getByText("Can’t connect")).toBeVisible()
        expect(await screen.findByRole("link", { name: /Domestic sites at home.*Working/ })).toBeVisible()
        expect(screen.getByRole("link", { name: "Set up again" })).toHaveAttribute("href", "/setup?step=vpnServer&way=vps")
        expect(screen.getByText("Is it still at 192.0.2.45?")).toBeVisible()
        await user.click(screen.getByRole("button", { name: "Try again" }))
        await waitFor(() => expect(toast.info).toHaveBeenCalledWith("The VPS still doesn’t answer", expect.anything()))
    })

    it("notices when the VPS is back", async () => {
        let view = viewVPSDown
        const { user } = await open(() => view)
        await title("The VPS doesn’t answer")
        view = viewVPS
        await user.click(screen.getByRole("button", { name: "Try again" }))
        await waitFor(() => expect(toast.success).toHaveBeenCalledWith("The VPS answers again"))
        await title("VPN server is working")
    })
})

describe("a new public IP", () => {
    const some = { ...viewAddressChanged, connected: 1, people: viewAddressChanged.people.map((p) => (p.name === "Sara" ? { ...p, needs_new_code: false, online: true } : p)) }

    it("lists who still needs a code, those first", async () => {
        const { user } = await open(some)
        await title("2 people need a new code")
        expect(screen.getByText(/gave Home internet a new public IP today at /)).toBeVisible()
        expect(screen.getByText("203.0.113.91")).toBeVisible()
        const people = card("1 of 3 people has the new code")
        expect(people.getAllByRole("listitem").map((li) => li.querySelector("bdi")!.textContent)).toEqual(["Reza", "Mina", "Sara"])
        expect(row("Reza").getByText("Still has the old one")).toBeVisible()
        expect(row("Reza").getByRole("button", { name: "New code for Reza" })).toBeEnabled()
        expect(row("Sara").getByText("Connected with it")).toBeVisible()
        expect(screen.getByRole("heading", { name: "How to hand out a code" })).toBeVisible()
        await user.click(screen.getByRole("button", { name: "Use a domain" }))
        expect(await screen.findByRole("textbox", { name: "Domain" })).toBeVisible()
    })

    it("with an own domain only the domain has to move", async () => {
        await open({ ...viewOwnDomain, health: "address_changed", address_changed: viewAddressChanged.address_changed })
        await title("Your public IP changed")
        expect(screen.getByText(/Point vpn\.example\.org to it, and people keep their codes/)).toBeVisible()
        expect(screen.queryByRole("button", { name: "Use a domain" })).not.toBeInTheDocument()
        expect(screen.getByRole("heading", { name: "2 of 3 people connected" })).toBeVisible()
    })
})

describe("on a phone", () => {
    beforeEach(() => {
        vi.spyOn(window, "matchMedia").mockImplementation((media) => ({ matches: true, media, addEventListener() {}, removeEventListener() {} }) as never)
    })

    it("has the same card", async () => {
        await open(viewOn)
        await title("VPN server is working")
        const hero = card("VPN server is working")
        expect(hero.getByText("203.0.113.57")).toBeVisible()
        expect(hero.getByRole("button", { name: "More" })).toBeVisible()
        expect(row("Sara").getByText("0.4 GB today")).toBeVisible()
    })
})

it("is all in Persian, with no English left over", async () => {
    await i18n.changeLanguage("fa")
    await open(viewOn)
    await title("سرور VPN کار می کند")
    const names = /VPN|NasNet|Starlink|QR|IP|Home (internet|fiber)|Sara|Reza|Mina|www\.example\.org|enp\ds\d|[MG]B|[Mk]b\/s|VPS/g
    const left = screen.getByRole("region", { name: "سرور VPN کار می کند" }).parentElement!.parentElement!.textContent!.replace(names, "")
    expect(left.match(/[A-Za-z]{2,}/g)).toBeNull()
})
