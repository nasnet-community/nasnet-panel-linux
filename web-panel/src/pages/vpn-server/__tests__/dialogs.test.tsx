import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { screen, waitFor, within } from "@testing-library/react"
import { ApiError } from "@/lib/api"
import { toast } from "@/lib/toast"
import type { HomeVPNRun, HomeVPNView } from "@/lib/types/home-vpn"
import { openRouterPage } from "@/test/router-page"
import {
    sitesFound, sitesNone, sitesSearching, viewAddressChanged, viewFailed, viewNeedsLogin, viewNotSetUp, viewOn, viewOwnDomain, viewSettingUp, viewVPS,
    viewVPSDown, homeRunFailed, homeRunIdle, homeRunNeedsLogin, homeRunWorking, homeRunWorkingVPS, vpnServerVerdicts,
} from "@/test/fixtures/home-vpn"
import { routerEasy } from "@/test/fixtures/setup"

beforeEach(() => {
    localStorage.clear()
    vi.useFakeTimers({ now: new Date("2026-12-22T21:40:00Z"), toFake: ["Date"] })
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} })
    for (const kind of ["success", "error", "warning", "info"] as const) vi.spyOn(toast, kind).mockReturnValue(1)})
afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
})

/** Opens the tab, then the dialog behind this button. */
async function press(button: string, view: unknown = viewOn, answers: Record<string, unknown> = {}) {
    const page = await openRouterPage("/vpn-server", routerEasy, { "GET /home-vpn": view, ...answers })
    await page.user.click(await screen.findByRole("button", { name: button }))
    return page
}
/** The same for what is behind the three dots. */
async function choose(item: string, view: unknown = viewOn, answers: Record<string, unknown> = {}) {
    const page = await press("More", view, answers)
    await pick(page.user, item)
    return page
}
async function pick(user: Awaited<ReturnType<typeof press>>["user"], item: string) {
    await user.click((await screen.findAllByRole("menuitem")).find((i) => i.textContent!.startsWith(item))!)
    await screen.findByRole("dialog")
}
const way = (name: string) => screen.getByRole("radio", { name })
const dialog = () => within(screen.getByRole("dialog"))
const gone = () => waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument())
const at = (router: { state: { location: { pathname: string; search: string } } }) => router.state.location.pathname + router.state.location.search

describe("the port", () => {
    const type = async (user: Awaited<ReturnType<typeof press>>["user"], port: string) => {
        const field = dialog().getByRole("textbox", { name: "Port" })
        await user.clear(field)
        if (port) await user.type(field, port)
        await user.click(dialog().getByRole("button", { name: "Use this port" }))
        return field
    }

    it("takes a number that can be a port", async () => {
        const { user, sent } = await choose("Port")
        expect(screen.getByRole("heading", { name: "Which port do people connect to?" })).toBeVisible()
        expect(dialog().getByText("Everyone needs a new QR code after this.")).toBeVisible()
        for (const wrong of ["", "0", "65536", "80a", "4.5", "-1"]) {
            expect(await type(user, wrong)).toHaveAccessibleDescription("Type a number from 1 to 65535.")
        }
        expect(sent("POST /home-vpn/set-up")).toHaveLength(0)
        await type(user, "8443")
        await gone()
        expect(sent("POST /home-vpn/set-up")).toEqual([{ on: true, way: "public_ip", person: "Sara", host: "", port: 8443, site: "www.example.org", vps: null }])
        expect(toast.success).toHaveBeenCalledWith("The setup goes on")
    })

    it("keeps an own domain", async () => {
        const { user, sent } = await choose("Port", viewOwnDomain)
        await type(user, "8443")
        await gone()
        expect(sent("POST /home-vpn/set-up")).toEqual([expect.objectContaining({ host: viewOwnDomain.host, port: 8443 })])
    })

    it("asks nothing for the port that is set already", async () => {
        const { user, sent } = await choose("Port")
        await type(user, "443")
        await gone()
        expect(sent("POST /home-vpn/set-up")).toHaveLength(0)
    })

    it("says at the field who has the port", async () => {
        const taken = new ApiError("Port 8443 is taken.", undefined, 409, { code: "port_taken", params: { port: "8443", holder: "nginx", free: "2053" } })
        const { user } = await choose("Port", viewOn, { "POST /home-vpn/set-up": taken })
        const field = await type(user, "8443")
        await waitFor(() => expect(field).toHaveAccessibleDescription(/^Port 8443 is taken\..*nginx/))
        expect(toast.error).toHaveBeenCalledWith("That didn’t work", expect.anything())
        // Another number is another question.
        await user.type(field, "1")
        expect(field).toBeValid()
        expect(screen.getByRole("dialog")).toBeVisible()
    })

    it("says anything else in the router's words", async () => {
        const { user } = await choose("Port", viewOn, { "POST /home-vpn/set-up": new ApiError("boom", undefined, 500) })
        const field = await type(user, "8443")
        await waitFor(() => expect(field).toHaveAccessibleDescription(/boom/))
    })
})

describe("the address", () => {
    it("takes a domain that leads here", async () => {
        const { user, sent } = await choose("Use my own domain")
        await user.click(dialog().getByRole("radio", { name: /My own domain/ }))
        const field = dialog().getByRole("textbox", { name: "Domain" })
        await user.click(dialog().getByRole("button", { name: "Use this domain" }))
        expect(await screen.findByText("Type your domain.")).toBeVisible()
        await user.type(field, "not a name")
        await user.click(dialog().getByRole("button", { name: "Use this domain" }))
        expect(await screen.findByText("This is not a domain name.")).toBeVisible()
        expect(sent("PUT /home-vpn/host")).toHaveLength(0)

        await user.clear(field)
        await user.type(field, "https://VPN.example.org/")
        await user.click(dialog().getByRole("button", { name: "Use this domain" }))
        await gone()
        expect(sent("PUT /home-vpn/host")).toEqual([{ host: "vpn.example.org" }])
        expect(toast.success).toHaveBeenCalledWith("Address saved")
    })

    it("stays with a domain that doesn't lead here yet, and checks it again", async () => {
        let verdicts = [vpnServerVerdicts.elsewhere]
        const { user, sent } = await press("Use a domain", viewAddressChanged, { "PUT /home-vpn/host": () => Response.json({ success: true, data: viewOwnDomain, verdicts }) })
        await user.type(dialog().getByRole("textbox", { name: "Domain" }), "vpn.example.org")
        await user.click(dialog().getByRole("button", { name: "Use this domain" }))
        expect(await screen.findByText("It doesn’t lead here yet")).toBeVisible()
        expect(dialog().getByText("Point it to 203.0.113.91 where you bought the domain.")).toBeVisible()
        expect(toast.warning).toHaveBeenCalled()
        verdicts = []
        await user.click(dialog().getByRole("button", { name: "Check again" }))
        await gone()
        expect(sent("PUT /home-vpn/host")).toEqual([{ host: "vpn.example.org" }, { host: "vpn.example.org" }])
    })

    it("goes back to the public IP, and does nothing when nothing changed", async () => {
        const { user, sent } = await choose("Address", viewOwnDomain, { "PUT /home-vpn/host": viewOn })
        await user.click(dialog().getByRole("button", { name: "Use this domain" }))
        await gone()
        expect(sent("PUT /home-vpn/host")).toHaveLength(0)
        await user.click(screen.getByRole("button", { name: "More" }))
        await pick(user, "Address")
        await user.click(dialog().getByRole("radio", { name: /Public IP/ }))
        await user.click(dialog().getByRole("button", { name: "Use the public IP" }))
        await waitFor(() => expect(sent("PUT /home-vpn/host")).toEqual([{ host: "" }]))
    })

    it("shows what the router refused at the field", async () => {
        const { user } = await choose("Use my own domain", viewOn, { "PUT /home-vpn/host": new ApiError("no", undefined, 400, { verdicts: [vpnServerVerdicts.badHost] }) })
        await user.click(dialog().getByRole("radio", { name: /My own domain/ }))
        await user.type(dialog().getByRole("textbox", { name: "Domain" }), "vpn.example.org")
        await user.click(dialog().getByRole("button", { name: "Use this domain" }))
        await waitFor(() => expect(dialog().getByRole("textbox", { name: "Domain" })).toHaveAccessibleDescription("This is not a domain name."))
        expect(toast.error).toHaveBeenCalled()
    })
})

describe("what people connect through", () => {
    async function other(name: string, view: HomeVPNView) {
        const page = await openRouterPage("/vpn-server", routerEasy, { "GET /home-vpn": view })
        await page.user.click(await screen.findByRole("radio", { name }))
        await screen.findByRole("dialog", { name: "How do people connect from outside?" })
        return page
    }

    it.each<[string, HomeVPNView, string, string, string]>([
        ["VPS in Iran", viewOn, "Set up the VPS", "vps", "Public IP stays in use until the VPS works."],
        ["Public IP", viewVPS, "Set up the public IP", "public_ip", "The VPS stays in use until the public IP works."],
    ])("goes to the wizard's step for %s, after it told what that costs", async (name, view, button, to, stays) => {
        const { user, router } = await other(name, view)
        expect(dialog().getByRole("radio", { name: new RegExp(`^${name}`) })).toBeChecked()
        expect(dialog().getByText("Everyone needs a new QR code")).toBeVisible()
        expect(dialog().getByText("Sara, Reza and Mina. Their old codes stop working after the change.")).toBeVisible()
        expect(dialog().getByText(stays)).toBeVisible()
        await user.click(dialog().getByRole("button", { name: button }))
        await waitFor(() => expect(at(router)).toBe(`/setup?step=vpnServer&way=${to}`))
    })

    it("leaves the one in use alone", async () => {
        const { user } = await other("VPS in Iran", viewOn)
        await user.click(dialog().getByRole("radio", { name: /Public IP.*In use now/ }))
        expect(dialog().getByRole("button", { name: "Set up the public IP" })).toBeDisabled()
        expect(dialog().queryByText("Everyone needs a new QR code")).not.toBeInTheDocument()
    })

    it("is a choice for the keyboard too, and stays as it was after Cancel", async () => {
        const { user } = await openRouterPage("/vpn-server", routerEasy, { "GET /home-vpn": viewOn })
        expect(await screen.findByRole("radiogroup", { name: "People connect through" })).toBeVisible()
        way("Public IP").focus()
        await user.keyboard("{ArrowRight}")
        expect(way("VPS in Iran")).toHaveFocus()
        // Looking around changes nothing and asks nothing.
        expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
        await user.keyboard(" ")
        await screen.findByRole("dialog")
        await user.click(dialog().getByRole("button", { name: "Cancel" }))
        await gone()
        expect(way("Public IP")).toBeChecked()
        await waitFor(() => expect(way("VPS in Iran")).toHaveFocus())
    })
})

describe("the three dots", () => {
    it.each<[string, RegExp]>([
        ["Reality target", /Choose a Reality target/], ["Port", /Which port/], ["Use my own domain", /Which address/], ["Remove VPN server", /Remove the VPN server/],
    ])("give the page and the focus back after %s", async (item, name) => {
        const { user } = await choose(item)
        expect(screen.getByRole("dialog", { name })).toContainElement(document.activeElement as HTMLElement)
        await user.click(dialog().getByRole("button", { name: "Cancel" }))
        await gone()
        await waitFor(() => expect(screen.getByRole("button", { name: "More" })).toHaveFocus())
        expect(document.body.style.pointerEvents).not.toBe("none")
    })

    it("start with the domain when somebody asked for one", async () => {
        await choose("Use my own domain")
        expect(dialog().getByRole("radio", { name: /My own domain/ })).toBeChecked()
    })

    it.each<[string, HomeVPNView, HomeVPNRun, string[]]>([
        ["the address changed", viewAddressChanged, homeRunIdle, ["Reality target", "Port", "Use my own domain"]],
        ["the VPS is silent", viewVPSDown, homeRunIdle, ["Reality target"]],
        ["it is set up", viewSettingUp, homeRunWorking, []],
        ["the setup stopped", { ...viewFailed, site: viewOn.site }, homeRunFailed.internal, []],
        ["it waits for a login", viewNeedsLogin, homeRunNeedsLogin, []],
    ])("hold what can change, and always the removal, while %s", async (_, view, run, items) => {
        await press("More", view, { "GET /home-vpn/run": run })
        const all = await screen.findAllByRole("menuitem")
        expect(all).toHaveLength(items.length + 1)
        items.forEach((item, i) => expect(all[i]).toHaveTextContent(item))
        expect(all.at(-1)).toHaveTextContent("Remove VPN server")
    })
})

describe("the Reality target", () => {
    const answers = { "GET /home-vpn/sites": sitesFound }

    it("is picked from the ones that passed, and says what it is", async () => {
        const { user, sent } = await choose("Reality target", viewOn, answers)
        expect(dialog().getByText(/^A site in Iran that this server looks like\. It is part of every link\./)).toBeVisible()
        expect(dialog().getByRole("button", { name: "Use this site" })).toBeDisabled()
        await user.click(await screen.findByRole("radio", { name: /shop\.example\.net/ }))
        expect(dialog().queryByText(/new QR code/)).not.toBeInTheDocument()
        await user.click(dialog().getByRole("button", { name: "Use this site" }))
        await gone()
        expect(sent("PUT /home-vpn/site")).toEqual([{ name: "shop.example.net" }])
        expect(toast.success).toHaveBeenCalledWith("Reality target is now shop.example.net")
    })

    it("says before saving when everyone needs a new code with it", async () => {
        const { user } = await choose("Reality target", viewOn, answers)
        const says = "Everyone needs a new QR code after this."
        await user.click(await screen.findByRole("radio", { name: /news\.example\.com/ }))
        expect(await screen.findByText(says)).toBeVisible()
        await user.click(dialog().getByRole("radio", { name: /shop\.example\.net/ }))
        await waitFor(() => expect(screen.queryByText(says)).not.toBeInTheDocument())
        // typed by hand it is still the same site
        await user.click(dialog().getByRole("radio", { name: /Another site/ }))
        await user.type(dialog().getByRole("textbox", { name: "Site" }), "news.example.com")
        expect(await screen.findByText(says)).toBeVisible()
    })

    it("can be one somebody knows, if it passes", async () => {
        const { user, sent } = await choose("Reality target", viewOn, {
            ...answers, "PUT /home-vpn/site": new ApiError("no", undefined, 409, { code: "no_site" }),
        })
        await user.click(dialog().getByRole("radio", { name: /Another site/ }))
        await user.click(dialog().getByRole("button", { name: "Use this site" }))
        expect(await screen.findByText("Type a site.")).toBeVisible()
        await user.type(dialog().getByRole("textbox", { name: "Site" }), "shop.example.org")
        await user.click(dialog().getByRole("button", { name: "Use this site" }))
        await waitFor(() => expect(dialog().getByRole("textbox", { name: "Site" })).toHaveAccessibleDescription("This site doesn’t fit. Try another one."))
        expect(sent("PUT /home-vpn/site")).toEqual([{ name: "shop.example.org" }])
        expect(toast.error).toHaveBeenCalled()
    })

    it("is looked for, and shows what comes up meanwhile", async () => {
        let sites = sitesNone
        const { user, sent } = await choose("Reality target", viewOn, {
            "GET /home-vpn/sites": () => sites, "POST /home-vpn/sites": () => { sites = sitesSearching; return null },
        })
        expect(await screen.findByText("No site that fits was found.")).toBeVisible()
        await user.click(dialog().getByRole("button", { name: "Search again" }))
        expect(await screen.findByText("Looking for sites. This can take a few minutes.")).toBeVisible()
        expect(sent("POST /home-vpn/sites")).toHaveLength(1)
        expect(dialog().getByRole("button", { name: "Look for sites" })).toBeDisabled()
        sites = sitesFound
        expect(await screen.findByRole("radio", { name: /shop\.example\.net/ }, { timeout: 3000 })).toBeVisible()
    })

    it("tells when the search can't start", async () => {
        const { user } = await choose("Reality target", viewOn, { ...answers, "POST /home-vpn/sites": new ApiError("boom", undefined, 500) })
        await user.click(await screen.findByRole("button", { name: "Search again" }))
        await waitFor(() => expect(toast.error).toHaveBeenCalledWith("That didn’t work", { description: "boom" }))
    })
})

describe("removing the VPN server", () => {
    it("says what goes, and closes the port", async () => {
        const { user, sent, router } = await choose("Remove VPN server")
        expect(dialog().getByText("Sara, Reza and Mina are deleted")).toBeVisible()
        expect(dialog().getByText("Port 443 closes on your modem")).toBeVisible()
        expect(dialog().queryByText(/If the VPS doesn’t answer/)).not.toBeInTheDocument()
        expect(sent("DELETE /home-vpn")).toHaveLength(0)
        await user.click(dialog().getByRole("button", { name: "Remove VPN server" }))
        await waitFor(() => expect(at(router)).toBe("/dashboard"))
        expect(toast.success).toHaveBeenCalledWith("VPN server removed")
    })

    it("gives a command when the VPS was silent, also after the page has nothing left to show", async () => {
        let view: HomeVPNView = viewVPS
        const { user, router } = await choose("Remove VPN server", () => view, {
            "DELETE /home-vpn": () => { view = viewNotSetUp; return { vps: "unreachable", command: "sudo example-clean" } },
        })
        expect(dialog().getByText("The VPS is cleaned")).toBeVisible()
        expect(dialog().getByText(/If the VPS doesn’t answer, what setup put there stays/)).toBeVisible()
        await user.click(dialog().getByRole("button", { name: "Remove VPN server" }))
        expect(await screen.findByRole("heading", { name: "The VPS didn’t answer" })).toBeVisible()
        expect(dialog().getByText("sudo", { selector: "code *" }).closest("code")).toHaveTextContent("sudo example-clean")
        // The page behind it has read the new state by now.
        await screen.findByText("The VPN server isn't set up")
        expect(dialog().getByText("sudo", { selector: "code *" }).closest("code")).toHaveTextContent("sudo example-clean")
        await user.click(dialog().getByRole("button", { name: "Done" }))
        await waitFor(() => expect(at(router)).toBe("/dashboard"))
    })

    it("asks about the way that is being set up, not the one before", async () => {
        await choose("Remove VPN server", { ...viewSettingUp, way: "public_ip" }, { "GET /home-vpn/run": homeRunWorkingVPS })
        expect(dialog().getByText("The VPS is cleaned")).toBeVisible()
    })

    it("stays when it didn't work", async () => {
        const { user, router } = await choose("Remove VPN server", viewOn, { "DELETE /home-vpn": new ApiError("boom", undefined, 500) })
        await user.click(dialog().getByRole("button", { name: "Remove VPN server" }))
        await waitFor(() => expect(toast.error).toHaveBeenCalledWith("That didn’t work", { description: "boom" }))
        expect(at(router)).toBe("/vpn-server")
        expect(screen.getByRole("dialog")).toBeVisible()
    })
})
