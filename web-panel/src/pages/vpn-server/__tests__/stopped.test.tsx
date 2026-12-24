import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { screen, waitFor, within } from "@testing-library/react"
import i18n from "@/i18n"
import { ApiError } from "@/lib/api"
import { toast } from "@/lib/toast"
import type { HomeVPNRun, HomeVPNView } from "@/lib/types/home-vpn"
import { openRouterPage } from "@/test/router-page"
import {
    homeRunFailed, homeRunIdle, homeRunNeedsLogin, homeRunWorkingVPS, viewOn, viewSettingUp, viewStopped, viewStoppedLogin, viewSwitchedOff, viewVPS,
} from "@/test/fixtures/home-vpn"
import { routerEasy } from "@/test/fixtures/setup"

beforeEach(() => {
    localStorage.clear()
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} })
    for (const kind of ["success", "error"] as const) vi.spyOn(toast, kind).mockReturnValue(1)
})
afterEach(async () => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    await i18n.changeLanguage("en")
})

const open = (view: unknown, run: unknown = homeRunFailed.vps_unreachable, answers: Record<string, unknown> = {}) =>
    openRouterPage("/vpn-server", routerEasy, { "GET /home-vpn": view, "GET /home-vpn/run": run, ...answers })
const line = () => screen.findByRole("note")
const button = (name: string) => screen.getByRole("button", { name })
const password = () => screen.getByLabelText("Password", { selector: "input" })
const gone = () => waitFor(() => expect(screen.queryByRole("note")).not.toBeInTheDocument())
const { stopped } = viewStopped

/** A router that takes the next try, or drops the change. */
function router(view: HomeVPNView, run: HomeVPNRun) {
    let now = { view, run }
    const go = () => { now = { view: { ...viewSettingUp, way: "vps" }, run: homeRunWorkingVPS }; return now.run }
    const drop = () => { now = { view: { ...now.view, stopped: null }, run: homeRunIdle }; return new Response(null, { status: 204 }) }
    return { view: () => now.view, run: () => now.run, go, drop }
}

describe("a change that stopped beside a VPN server that works", () => {
    it.each<[string, HomeVPNView, string]>([["on", viewStopped, "VPN server is working"], ["switched off", { ...viewSwitchedOff, stopped }, "VPN server is off"]])(
        "is told with its reason while it is %s", async (_, view, title) => {
            await open(view)
            await waitFor(() => expect(screen.getByRole("note")).toHaveTextContent(
                "The change to a VPS stopped, and everything stays as it was. The VPS stopped answering. See in your provider’s control panel if the VPS is on, then try again.",
            ))
            expect(screen.getByRole("heading", { level: 2, name: title })).toBeVisible()
        })

    it("isn't told when there is none, and the job isn't asked for", async () => {
        const { sent } = await open(viewOn)
        await screen.findByRole("heading", { level: 2, name: "VPN server is working" })
        expect(screen.queryByRole("note")).not.toBeInTheDocument()
        expect(sent("GET /home-vpn/run")).toHaveLength(0)
    })

    it("names the way, or the last change when the way stayed", async () => {
        await open({ ...viewVPS, stopped: { way: "public_ip", needs: "retry", on_vps: false } }, homeRunFailed.start_failed)
        expect(await line()).toHaveTextContent("The change to the public IP stopped")
    })

    it("speaks of the last change when the way stayed the same", async () => {
        await open({ ...viewOn, stopped: { way: "public_ip", needs: "retry", on_vps: false } }, homeRunFailed.start_failed)
        expect(await line()).toHaveTextContent("The last change stopped")
    })

    it("says what happens to our program when it is on the VPS already", async () => {
        await open({ ...viewOn, stopped: { ...stopped, on_vps: true } }, homeRunFailed.tunnel_down)
        expect(await line()).toHaveTextContent("If you leave it, our program is removed from the VPS too.")
        // The port on the page is the one of the public IP.
        await waitFor(() => expect(screen.getByRole("note")).toHaveTextContent("Open the VPN server’s port in your provider’s firewall, then try again."))
    })

    it("still offers both ways on when the reason can't be read", async () => {
        await open(viewStopped, new ApiError("boom", undefined, 500))
        expect((await line()).querySelector("p")).toHaveTextContent(/^The change to a VPS stopped, and everything stays as it was\.$/)
        expect(button("Try again")).toBeEnabled()
        expect(button("Leave it")).toBeEnabled()
    })

    it("goes on where it stopped", async () => {
        const r = router(viewStopped, homeRunFailed.vps_unreachable)
        const { user, sent } = await open(r.view, r.run, { "POST /home-vpn/retry": r.go })
        await line()
        await user.click(button("Try again"))
        await gone()
        await screen.findByRole("heading", { level: 2, name: "VPN server is being set up" })
        expect(sent("POST /home-vpn/retry")).toHaveLength(1)
        expect(toast.success).toHaveBeenCalledWith("The setup goes on")
    })

    it("takes the password when the router needs it, and keeps it nowhere", async () => {
        const r = router(viewStoppedLogin, homeRunNeedsLogin)
        const { user, sent, client } = await open(r.view, r.run, { "POST /home-vpn/retry": r.go })
        await waitFor(() => expect(screen.getByRole("note")).toHaveTextContent("The VPS needs your login once more."))
        expect(screen.queryByRole("button", { name: "Try again" })).not.toBeInTheDocument()
        await user.click(button("Sign in"))
        await user.type(password(), "invented-pass")
        await user.click(button("Sign in and go on"))
        await gone()
        // Whose login it is only the router knows: the VPS in the view is another one.
        expect(sent("POST /home-vpn/retry")).toEqual([{ login: { user: "", password: "invented-pass", key: "", key_passphrase: "" } }])
        expect(toast.success).toHaveBeenCalledWith("The setup goes on")
        await waitFor(() => expect(JSON.stringify(client.getMutationCache().getAll().map((m) => m.state))).not.toContain("invented-pass"))
    })

    it("asks for the password when a new try finds it gone", async () => {
        const { user } = await open(viewStopped, homeRunFailed.vps_unreachable, {
            "POST /home-vpn/retry": new ApiError("The login is gone.", undefined, 409, { code: "vps_login_gone" }),
        })
        await line()
        await user.click(button("Try again"))
        await waitFor(() => expect(password()).toBeVisible())
        expect(toast.error).toHaveBeenCalledWith("That didn’t work", { description: "The VPS needs your login once more" })
        expect(screen.queryByRole("button", { name: "Try again" })).not.toBeInTheDocument()
    })

    it("offers the free port when the one it wanted is taken", async () => {
        const r = router({ ...viewVPS, stopped: { way: "public_ip", needs: "retry", on_vps: false } }, homeRunFailed.port_taken)
        const { user, sent } = await open(r.view, r.run, { "POST /home-vpn/set-up": r.go })
        await user.click(await screen.findByRole("button", { name: "Use port 8443" }))
        await gone()
        expect(sent("POST /home-vpn/set-up")).toEqual([{ on: true, way: "public_ip", person: viewVPS.people[0].name, host: "", port: 8443, site: "", vps: null }])
        expect(toast.success).toHaveBeenCalledWith("The setup goes on")
    })

    it("leads to the setup for another port on a VPS, which needs the login", async () => {
        await open(viewStopped, homeRunFailed.port_taken)
        expect(await screen.findByRole("link", { name: "Set up again" })).toHaveAttribute("href", "/setup?step=vpnServer&way=vps")
    })

    it("can be left", async () => {
        const r = router(viewStopped, homeRunFailed.vps_unreachable)
        const { user, sent } = await open(r.view, r.run, { "DELETE /home-vpn/run": r.drop })
        await line()
        await user.click(button("Leave it"))
        await gone()
        expect(sent("DELETE /home-vpn/run")).toHaveLength(1)
        expect(toast.success).toHaveBeenCalledWith("The change was dropped")
        expect(screen.getByRole("heading", { level: 2, name: "VPN server is working" })).toBeVisible()
    })

    it("stays when it can't be left", async () => {
        const { user } = await open(viewStopped, homeRunFailed.vps_unreachable, {
            "DELETE /home-vpn/run": new ApiError("the VPN server is being set up or updated right now, wait until that is done", undefined, 409),
        })
        await line()
        await user.click(button("Leave it"))
        await waitFor(() => expect(toast.error).toHaveBeenCalledWith("That didn’t work", { description: "the VPN server is being set up or updated right now, wait until that is done" }))
        expect(within(await line()).getByRole("button", { name: "Leave it" })).toBeEnabled()
    })

    it("is told in Persian", async () => {
        await i18n.changeLanguage("fa")
        await open({ ...viewStopped, stopped: { ...stopped!, on_vps: true } })
        await waitFor(() => expect(screen.getByRole("note")).toHaveTextContent(/تغییر به VPS متوقف شد و همه چیز مثل قبل است\..*VPS دیگر جواب نداد\./))
        expect(await line()).toHaveTextContent("برنامه ما از روی VPS هم پاک می شود")
        expect(button("تلاش دوباره")).toBeVisible()
        expect(button("کنار گذاشتن")).toBeVisible()
    })
})
