import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { screen, waitFor, within } from "@testing-library/react"
import { ApiError } from "@/lib/api"
import { toast } from "@/lib/toast"
import type { HomeVPNView } from "@/lib/types/home-vpn"
import { openRouterPage } from "@/test/router-page"
import {
    personLink, sitesFound, sitesNone, sitesSearching, viewAddressChanged, viewNotSetUp, viewOn, viewOwnDomain, viewSettingUp, viewVPS,
    homeRunWorkingVPS, vpnServerVerdicts,
} from "@/test/fixtures/home-vpn"
import { routerEasy } from "@/test/fixtures/setup"

const copied = vi.fn(async (_text: string) => {})
beforeEach(() => {
    localStorage.clear()
    vi.useFakeTimers({ now: new Date("2026-12-22T21:40:00Z"), toFake: ["Date"] })
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} })
    for (const kind of ["success", "error", "warning", "info"] as const) vi.spyOn(toast, kind).mockReturnValue(1)
    copied.mockClear()
})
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
const dialog = () => within(screen.getByRole("dialog"))
const gone = () => waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument())
const at = (router: { state: { location: { pathname: string; search: string } } }) => router.state.location.pathname + router.state.location.search

describe("a person's code", () => {
    it("is read when it is opened, and can be sent", async () => {
        vi.stubGlobal("isSecureContext", true)
        const { user, sent } = await press("QR code for Sara")
        expect(await screen.findByRole("img", { name: "QR code for Sara" })).toBeVisible()
        expect(dialog().getByText("This code is only for Sara. Somebody else gets their own.")).toBeVisible()
        expect(sent("GET /home-vpn/people/7/link")).toHaveLength(1)
        // user-event brings a clipboard of its own
        vi.spyOn(navigator.clipboard, "writeText").mockImplementation(copied)
        await user.click(dialog().getByRole("button", { name: "Copy link" }))
        expect(copied).toHaveBeenCalledWith(personLink.link)
        await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Link copied"))
        await user.click(dialog().getByRole("button", { name: "Done" }))
        await gone()
    })

    it("can be asked for again when it can't be read", async () => {
        let answer: unknown = new ApiError("boom", undefined, 500)
        const { user } = await press("QR code for Sara", viewOn, { "GET /home-vpn/people/7/link": () => answer })
        expect(await screen.findByText(/The code can’t be read\..*boom/)).toBeVisible()
        expect(dialog().getByRole("button", { name: "Copy link" })).toBeDisabled()
        answer = personLink
        await user.click(dialog().getByRole("button", { name: "Try again" }))
        expect(await screen.findByRole("img", { name: "QR code for Sara" })).toBeVisible()
    })

    it("is switched off, and removed only after another question", async () => {
        let view: HomeVPNView = viewOn
        const { user, sent } = await press("QR code for Sara", () => view, {
            "DELETE /home-vpn/people/7": () => {
                view = { ...viewOn, people: viewOn.people.filter((p) => p.name !== "Sara") }
                return new Response(null, { status: 204 })
            },
        })
        await user.click(dialog().getByRole("switch", { name: "Sara can connect" }))
        await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Sara can’t connect now"))
        expect(sent("PUT /home-vpn/people/7")).toEqual([{ on: false }])

        await user.click(dialog().getByRole("button", { name: "Remove Sara" }))
        expect(await screen.findByRole("heading", { name: "Remove Sara?" })).toBeVisible()
        expect(sent("DELETE /home-vpn/people/7")).toHaveLength(0)
        await user.click(dialog().getByRole("button", { name: "Cancel" }))
        expect(await screen.findByRole("heading", { name: "Sara" })).toBeVisible()

        await user.click(dialog().getByRole("button", { name: "Remove Sara" }))
        await user.click(await screen.findByRole("button", { name: "Remove Sara" }))
        await gone()
        expect(toast.success).toHaveBeenCalledWith("Sara was removed")
        await waitFor(() => expect(screen.queryByText("Sara", { selector: "bdi" })).not.toBeInTheDocument())
    })

    it("stays open when the removal fails", async () => {
        const { user } = await press("QR code for Sara", viewOn, { "DELETE /home-vpn/people/7": new ApiError("boom", undefined, 500) })
        await user.click(await screen.findByRole("button", { name: "Remove Sara" }))
        await user.click(await screen.findByRole("button", { name: "Remove Sara" }))
        await waitFor(() => expect(toast.error).toHaveBeenCalledWith("That didn’t work", { description: "boom" }))
        expect(screen.getByRole("dialog")).toBeVisible()
    })
})

describe("adding a person", () => {
    it("wants a name, then shows the code at once", async () => {
        const { user, sent } = await press("Add a person")
        await user.click(dialog().getByRole("button", { name: "Add and show the code" }))
        expect(await screen.findByText("Type a name.")).toBeVisible()
        await user.type(dialog().getByRole("textbox", { name: "Name" }), "  Nima ")
        await user.click(dialog().getByRole("button", { name: "Add and show the code" }))
        expect(await screen.findByRole("img", { name: "QR code for Nima" })).toBeVisible()
        expect(sent("POST /home-vpn/people")).toEqual([{ name: "Nima" }])
        expect(toast.success).toHaveBeenCalledWith("Nima was added")
        // the code came with the answer
        expect(sent("GET /home-vpn/people/10/link")).toHaveLength(0)
    })

    it("keeps the name when it is refused", async () => {
        const { user } = await press("Add a person", viewOn, { "POST /home-vpn/people": new ApiError("There is a Nima already.", undefined, 409) })
        const field = dialog().getByRole("textbox", { name: "Name" })
        await user.type(field, "Nima")
        await user.click(dialog().getByRole("button", { name: "Add and show the code" }))
        await waitFor(() => expect(field).toHaveAccessibleDescription(/There is a Nima already/))
        expect(field).toHaveValue("Nima")
        expect(toast.error).toHaveBeenCalled()
    })
})

describe("the address", () => {
    it("takes a domain that leads here", async () => {
        const { user, sent } = await press("Change: Address")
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
        const { user, sent } = await press("Change: Address", viewOwnDomain, { "PUT /home-vpn/host": viewOn })
        await user.click(dialog().getByRole("button", { name: "Use this domain" }))
        await gone()
        expect(sent("PUT /home-vpn/host")).toHaveLength(0)
        await user.click(screen.getByRole("button", { name: "Change: Address" }))
        await user.click(dialog().getByRole("radio", { name: /Public IP/ }))
        await user.click(dialog().getByRole("button", { name: "Use the public IP" }))
        await waitFor(() => expect(sent("PUT /home-vpn/host")).toEqual([{ host: "" }]))
    })

    it("shows what the router refused at the field", async () => {
        const { user } = await press("Change: Address", viewOn, { "PUT /home-vpn/host": new ApiError("no", undefined, 400, { verdicts: [vpnServerVerdicts.badHost] }) })
        await user.click(dialog().getByRole("radio", { name: /My own domain/ }))
        await user.type(dialog().getByRole("textbox", { name: "Domain" }), "vpn.example.org")
        await user.click(dialog().getByRole("button", { name: "Use this domain" }))
        await waitFor(() => expect(dialog().getByRole("textbox", { name: "Domain" })).toHaveAccessibleDescription("This is not a domain name."))
        expect(toast.error).toHaveBeenCalled()
    })
})

describe("the way in", () => {
    it.each<[string, HomeVPNView, string, string, string]>([
        ["a VPS", viewOn, "Set up the VPS", "vps", "Public IP stays in use until the VPS works."],
        ["the public IP", viewVPS, "Set up the public IP", "public_ip", "The VPS stays in use until the public IP works."],
    ])("goes to the wizard's step for %s, after it told what that costs", async (_, view, button, way, stays) => {
        const { user, router } = await press("Change: Way in", view)
        expect(dialog().getByText("Everyone needs a new QR code")).toBeVisible()
        expect(dialog().getByText("Sara, Reza and Mina. Their old codes stop working after the change.")).toBeVisible()
        expect(dialog().getByText(stays)).toBeVisible()
        await user.click(dialog().getByRole("button", { name: button }))
        await waitFor(() => expect(at(router)).toBe(`/setup?step=vpnServer&way=${way}`))
    })

    it("leaves the one in use alone", async () => {
        const { user } = await press("Change: Way in")
        await user.click(dialog().getByRole("radio", { name: /Public IP.*In use now/ }))
        expect(dialog().getByRole("button", { name: "Set up the public IP" })).toBeDisabled()
        expect(dialog().queryByText("Everyone needs a new QR code")).not.toBeInTheDocument()
    })
})

describe("the paired site", () => {
    const answers = { "GET /home-vpn/sites": sitesFound }

    it("is picked from the ones that passed", async () => {
        const { user, sent } = await press("Change: Paired site", viewOn, answers)
        expect(dialog().getByRole("button", { name: "Pair with this site" })).toBeDisabled()
        await user.click(await screen.findByRole("radio", { name: /shop\.example\.net/ }))
        expect(dialog().queryByText(/new QR code/)).not.toBeInTheDocument()
        await user.click(dialog().getByRole("button", { name: "Pair with this site" }))
        await gone()
        expect(sent("PUT /home-vpn/site")).toEqual([{ name: "shop.example.net" }])
        expect(toast.success).toHaveBeenCalledWith("Paired with shop.example.net")
    })

    it("says before saving when everyone needs a new code with it", async () => {
        const { user } = await press("Change: Paired site", viewOn, answers)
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
        const { user, sent } = await press("Change: Paired site", viewOn, {
            ...answers, "PUT /home-vpn/site": new ApiError("no", undefined, 409, { code: "no_site" }),
        })
        await user.click(dialog().getByRole("radio", { name: /Another site/ }))
        await user.click(dialog().getByRole("button", { name: "Pair with this site" }))
        expect(await screen.findByText("Type a site.")).toBeVisible()
        await user.type(dialog().getByRole("textbox", { name: "Site" }), "shop.example.org")
        await user.click(dialog().getByRole("button", { name: "Pair with this site" }))
        await waitFor(() => expect(dialog().getByRole("textbox", { name: "Site" })).toHaveAccessibleDescription("This site doesn’t fit. Try another one."))
        expect(sent("PUT /home-vpn/site")).toEqual([{ name: "shop.example.org" }])
        expect(toast.error).toHaveBeenCalled()
    })

    it("is looked for, and shows what comes up meanwhile", async () => {
        let sites = sitesNone
        const { user, sent } = await press("Change: Paired site", viewOn, {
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
        const { user } = await press("Change: Paired site", viewOn, { ...answers, "POST /home-vpn/sites": new ApiError("boom", undefined, 500) })
        await user.click(await screen.findByRole("button", { name: "Search again" }))
        await waitFor(() => expect(toast.error).toHaveBeenCalledWith("That didn’t work", { description: "boom" }))
    })
})

describe("removing the VPN server", () => {
    it("says what goes, and closes the port", async () => {
        const { user, sent, router } = await press("Remove VPN server")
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
        const { user, router } = await press("Remove VPN server", () => view, {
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
        await press("Remove VPN server", { ...viewSettingUp, way: "public_ip" }, { "GET /home-vpn/run": homeRunWorkingVPS })
        expect(dialog().getByText("The VPS is cleaned")).toBeVisible()
    })

    it("stays when it didn't work", async () => {
        const { user, router } = await press("Remove VPN server", viewOn, { "DELETE /home-vpn": new ApiError("boom", undefined, 500) })
        await user.click(dialog().getByRole("button", { name: "Remove VPN server" }))
        await waitFor(() => expect(toast.error).toHaveBeenCalledWith("That didn’t work", { description: "boom" }))
        expect(at(router)).toBe("/vpn-server")
        expect(screen.getByRole("dialog")).toBeVisible()
    })
})
