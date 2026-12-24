import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { screen, waitFor, within } from "@testing-library/react"
import i18n from "@/i18n"
import { ApiError } from "@/lib/api"
import { toast } from "@/lib/toast"
import type { HomeVPNView } from "@/lib/types/home-vpn"
import { openRouterPage } from "@/test/router-page"
import { viewLeftOnVPS, viewNotSetUp, viewOn, viewSettingUp, homeRunWorking } from "@/test/fixtures/home-vpn"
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

const open = (view: unknown, answers: Record<string, unknown> = {}) => openRouterPage("/vpn-server", routerEasy, { "GET /home-vpn": view, "GET /home-vpn/run": homeRunWorking, ...answers })
const SAYS = "Our program is still on the VPS 192.0.2.45. It didn’t answer when it should have been cleaned."
const { left_on_vps } = viewLeftOnVPS

describe("a VPS that was silent when it should have been cleaned", () => {
    it.each<[string, HomeVPNView]>([["not_set_up", viewLeftOnVPS], ["on", { ...viewOn, left_on_vps }], ["setting_up", { ...viewSettingUp, left_on_vps }]])(
        "is told while %s", async (_, view) => {
            await open(view)
            expect(await screen.findByText(SAYS)).toBeVisible()
        })

    it("isn't told when there is none", async () => {
        await open(viewNotSetUp)
        await screen.findByRole("heading", { name: "The VPN server isn't set up" })
        expect(screen.queryByRole("note")).not.toBeInTheDocument()
    })

    it("shows the command, also when the notice goes away meanwhile", async () => {
        let view = viewLeftOnVPS
        const { user, client } = await open(() => view)
        await user.click(await screen.findByRole("button", { name: "Show the command" }))
        const dialog = within(await screen.findByRole("dialog", { name: "Clean the VPS" }))
        expect(dialog.getByText("Run this on the VPS 192.0.2.45. It removes what setup put there.")).toBeVisible()
        view = viewNotSetUp
        await client.refetchQueries()
        await waitFor(() => expect(screen.queryByText(SAYS)).not.toBeInTheDocument())
        expect(dialog.getByText("sudo", { selector: "code *" }).closest("code")).toHaveTextContent("sudo example-clean")
        await user.click(dialog.getByRole("button", { name: "Done" }))
        await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument())
    })

    it("offers no command when there is none", async () => {
        await open({ ...viewLeftOnVPS, left_on_vps: { ...left_on_vps, command: "" } })
        await screen.findByText(SAYS)
        expect(screen.queryByRole("button", { name: "Show the command" })).not.toBeInTheDocument()
    })

    it("goes for good when somebody says it is done", async () => {
        let view = viewLeftOnVPS
        const { user, sent } = await open(() => view, { "DELETE /home-vpn/left": () => { view = viewNotSetUp; return new Response(null, { status: 204 }) } })
        await user.click(await screen.findByRole("button", { name: "Done, hide this" }))
        await waitFor(() => expect(screen.queryByText(SAYS)).not.toBeInTheDocument())
        expect(sent("DELETE /home-vpn/left")).toHaveLength(1)
        await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Notice hidden"))
    })

    it("stays when that fails", async () => {
        const { user } = await open(viewLeftOnVPS, { "DELETE /home-vpn/left": new ApiError("boom", undefined, 500) })
        await user.click(await screen.findByRole("button", { name: "Done, hide this" }))
        await waitFor(() => expect(toast.error).toHaveBeenCalledWith("That didn’t work", { description: "boom" }))
        expect(screen.getByText(SAYS)).toBeVisible()
    })

    it("is told in Persian", async () => {
        await i18n.changeLanguage("fa")
        await open(viewLeftOnVPS)
        expect((await screen.findByRole("note")).textContent).toMatch(/برنامه ما هنوز روی VPS .*192\.0\.2\.45.* است/)
    })
})
