import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { screen, waitFor, within } from "@testing-library/react"
import { ApiError } from "@/lib/api"
import { queryKeys } from "@/lib/queries/keys"
import { toast } from "@/lib/toast"
import type { HomeVPNRun, HomeVPNView } from "@/lib/types/home-vpn"
import { openRouterPage } from "@/test/router-page"
import {
    homeRunDone, homeRunFailed, homeRunHeld, homeRunNeedsLogin, homeRunWorking, homeRunWorkingVPS, sitesFound, viewFailed, viewNeedsLogin,
    viewOn, viewSettingUp,
} from "@/test/fixtures/home-vpn"
import { routerEasy } from "@/test/fixtures/setup"

beforeEach(() => {
    localStorage.clear()
    vi.useFakeTimers({ now: new Date("2026-12-22T21:40:00Z"), toFake: ["Date"] })
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} })
    for (const kind of ["success", "error", "warning", "info"] as const) vi.spyOn(toast, kind).mockReturnValue(1)
})
afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
})

const open = (view: unknown, run: unknown, answers: Record<string, unknown> = {}) =>
    openRouterPage("/vpn-server", routerEasy, { "GET /home-vpn": view, "GET /home-vpn/run": run, ...answers })
const title = (name: string) => screen.findByRole("heading", { level: 2, name })
const stages = () => within(screen.getByRole("heading", { name: /^(Setup|VPN server)$/, level: 3 }).closest("section")!).getAllByRole("listitem")
const viaVPS: HomeVPNView = { ...viewSettingUp, way: "vps" }

describe("while it is set up", () => {
    it("shows the stages, and that home works already", async () => {
        await open(viaVPS, homeRunWorkingVPS)
        await title("VPN server is being set up")
        expect(screen.getByText(/You can leave this page/)).toBeVisible()
        await screen.findByRole("heading", { level: 3, name: "Setup" })
        const list = stages()
        expect(list).toHaveLength(5)
        expect(list[0]).toHaveTextContent("Signed in to the VPS")
        expect(list[1]).toHaveTextContent("40% sent over Home internet")
        expect(within(list[1]).getByRole("progressbar", { name: "40% sent over Home internet" })).toBeVisible()
        expect(screen.getByRole("button", { name: "Add a person" })).toBeDisabled()
        expect(screen.getByText("After setup")).toBeVisible()
        expect(screen.queryByRole("switch", { name: "VPN server" })).not.toBeInTheDocument()
        expect(screen.getByRole("heading", { name: "While you wait" })).toBeVisible()
    })

    it("names the port it moves to, not the one still in use", async () => {
        await open({ ...viewOn, state: "setting_up" }, { ...homeRunWorking, port: 8443 })
        expect(await screen.findByText("Port 8443 is open on your modem")).toBeVisible()
        expect(document.body).not.toHaveTextContent(/port 443\b/i)
    })

    it("shows a stage it doesn't know in the panel's words", async () => {
        const run = { ...homeRunWorking, steps: [{ id: "later", state: "working", detail: "Something new.", percent: null }, ...homeRunWorking.steps] } as unknown as HomeVPNRun
        await open(viewSettingUp, run)
        expect(await screen.findByText("Something new.")).toBeVisible()
    })

    it("waits for the router's own setup", async () => {
        await open(viewSettingUp, homeRunHeld)
        await title("VPN server comes next")
    })

    it("says when the steps can't be read", async () => {
        await open(viewSettingUp, new ApiError("no answer", undefined, 500))
        await title("VPN server is being set up")
        expect(await screen.findByText(/The setup can’t be read right now/)).toBeVisible()
    })

    it("tells when it got through, with the first code at hand", async () => {
        let run: HomeVPNRun = homeRunWorking
        let view: HomeVPNView = viewSettingUp
        const { client } = await open(() => view, () => run)
        await title("VPN server is being set up")
        await waitFor(() => expect(stages().length).toBeGreaterThan(0))
        run = homeRunDone
        view = viewOn
        await client.refetchQueries({ queryKey: queryKeys.homeVPNRun() })
        await client.refetchQueries({ queryKey: queryKeys.homeVPNView() })
        await title("VPN server is working")
        expect(toast.success).toHaveBeenCalledOnce()
        const [says, options] = vi.mocked(toast.success).mock.calls[0]
        expect(says).toBe("VPN server is working")
        ;(options!.action as unknown as { onClick: () => void }).onClick()
        expect(await screen.findByRole("img", { name: `QR code for ${homeRunDone.result!.name}` })).toBeVisible()
    })
})

describe("the first code", () => {
    const ahead = async (last: HomeVPNRun) => {
        let run = last
        let view: HomeVPNView = viewSettingUp
        const { client } = await open(() => view, () => run)
        await screen.findByRole("heading", { level: 2, name: /VPN server/ })
        await waitFor(() => expect(client.getQueryData(queryKeys.homeVPNRun())).toEqual(last))
        // The view is read just before the job's own next turn.
        view = viewOn
        await client.refetchQueries({ queryKey: queryKeys.homeVPNView() })
        await title("VPN server is working")
        run = homeRunDone
        await waitFor(() => expect(toast.success).toHaveBeenCalledOnce(), { timeout: 3000 })
        expect(vi.mocked(toast.success).mock.calls[0]).toEqual(["VPN server is working", expect.objectContaining({ action: expect.objectContaining({ label: "QR code for Sara" }) })])
    }

    it("is told when the page knows before the job does", () => ahead(homeRunWorking))
    it("is told when the job was only seen waiting", () => ahead(homeRunHeld))

    it("isn't told again for a setup from before", async () => {
        const { sent } = await open(viewOn, homeRunDone)
        await title("VPN server is working")
        expect(sent("GET /home-vpn/run")).toHaveLength(0)
        expect(toast.success).not.toHaveBeenCalled()
    })
})

describe("a setup that stopped", () => {
    it("says why in the list, and goes on where it stopped", async () => {
        let run = homeRunFailed.internal
        const { user, sent } = await open(viewFailed, () => run, { "POST /home-vpn/retry": () => (run = homeRunWorking) })
        await title("Something went wrong here")
        expect(screen.getByText("Try again. If it happens once more, restart the router.")).toBeVisible()
        await user.click(screen.getByRole("button", { name: "Try again" }))
        await title("VPN server is being set up")
        expect(toast.success).toHaveBeenCalledWith("The setup goes on")
        expect(sent("POST /home-vpn/retry")).toHaveLength(1)
    })

    it("asks for the VPS login when the panel forgot it", async () => {
        const { user } = await open({ ...viewFailed, way: "vps" }, homeRunFailed.vps_unreachable, {
            "POST /home-vpn/retry": new ApiError("The login is gone.", undefined, 409, { code: "vps_login_gone" }),
        })
        await title("The VPS stopped answering")
        await user.click(screen.getByRole("button", { name: "Try again" }))
        await title("Sign in to the VPS once more")
        expect(screen.getByLabelText("Password", { selector: "input" })).toBeVisible()
        expect(toast.error).toHaveBeenCalled()
    })

    it("sends to the wizard for another VPS when this one can't be used", async () => {
        await open({ ...viewFailed, way: "vps" }, homeRunFailed.vps_unfit)
        await title("This VPS can’t be used")
        expect(screen.getByRole("link", { name: "Set up again" })).toHaveAttribute("href", "/setup?step=vpnServer&way=vps")
        expect(screen.queryByRole("button", { name: "Try again" })).not.toBeInTheDocument()
    })

    it("takes the free port", async () => {
        const { user, sent } = await open({ ...viewFailed, people: [viewOn.people[0]] }, homeRunFailed.port_taken)
        await title("Port 443 is taken")
        expect(screen.getByText(/Port 8443 is free/)).toBeVisible()
        await user.click(screen.getByRole("button", { name: "Use port 8443" }))
        await waitFor(() => expect(sent("POST /home-vpn/set-up")).toEqual([expect.objectContaining({ on: true, way: "public_ip", person: "Sara", port: 8443, vps: null })]))
        expect(toast.success).toHaveBeenCalledWith("The setup goes on")
    })

    it("offers no port when none is free", async () => {
        const { port_taken } = homeRunFailed
        await open({ ...viewFailed, people: [viewOn.people[0]] }, { ...port_taken, error: { ...port_taken.error, params: { port: 443, holder: "nginx", free: 0 } } })
        await title("Port 443 is taken")
        expect(screen.getByText("It is used by nginx, and no other port is free. Make one free, then try again.")).toBeVisible()
        expect(document.body).not.toHaveTextContent(/port 0/i)
        expect(screen.getByRole("button", { name: "Try again" })).toBeVisible()
    })

    it("leaves the port to the wizard while nobody has a name", async () => {
        await open(viewFailed, homeRunFailed.port_taken)
        await title("Port 443 is taken")
        expect(screen.getByRole("link", { name: "Set up again" })).toHaveAttribute("href", "/setup?step=vpnServer")
        expect(screen.queryByRole("button", { name: "Use port 8443" })).not.toBeInTheDocument()
    })

    it("lets somebody pick the site it didn't find, and goes on", async () => {
        const { user, sent } = await open({ ...viewFailed, site: null }, homeRunFailed.no_site, { "GET /home-vpn/sites": sitesFound })
        await title("No Reality target was found")
        await user.click(screen.getByRole("button", { name: "Choose a Reality target" }))
        await user.click(await screen.findByRole("radio", { name: /shop\.example\.net/ }))
        await user.click(screen.getByRole("button", { name: "Use this site" }))
        await waitFor(() => expect(sent("POST /home-vpn/retry")).toHaveLength(1))
        expect(sent("PUT /home-vpn/site")).toEqual([{ name: "shop.example.net" }])
    })

    it("follows when it goes on somewhere else", async () => {
        let run = homeRunFailed.internal
        let view: HomeVPNView = viewFailed
        const { client } = await open(() => view, () => run)
        await title("Something went wrong here")
        run = homeRunWorking
        view = viewSettingUp
        await client.refetchQueries({ queryKey: queryKeys.homeVPNView() })
        await title("VPN server is being set up")
    })
})

describe("signing in once more", () => {
    const signedIn = (answers = {}) => {
        let run = homeRunNeedsLogin
        return open(viewNeedsLogin, () => run, { "POST /home-vpn/retry": () => (run = homeRunWorkingVPS), ...answers })
    }

    it("goes on with the password, and keeps it nowhere", async () => {
        const { user, sent, client } = await signedIn()
        await title("Sign in to the VPS once more")
        await user.click(await screen.findByRole("button", { name: "Sign in and go on" }))
        expect(await screen.findByText("Type the password.")).toBeVisible()
        expect(sent("POST /home-vpn/retry")).toHaveLength(0)

        await user.type(screen.getByLabelText("Password", { selector: "input" }), "invented-pass")
        await user.click(screen.getByRole("button", { name: "Sign in and go on" }))
        await title("VPN server is being set up")
        expect(sent("POST /home-vpn/retry")).toEqual([{ login: { user: "root", password: "invented-pass", key: "", key_passphrase: "" } }])
        expect(toast.success).toHaveBeenCalledWith("The setup goes on")
        expect(JSON.stringify([{ ...localStorage }, { ...sessionStorage }])).not.toContain("invented-pass")
        await waitFor(() => expect(JSON.stringify(client.getMutationCache().getAll().map((m) => m.state))).not.toContain("invented-pass"))
    })

    it("takes a key with its password", async () => {
        const { user, sent } = await signedIn()
        await title("Sign in to the VPS once more")
        await user.click(await screen.findByRole("radio", { name: "Key" }))
        await user.click(screen.getByRole("button", { name: "Sign in and go on" }))
        expect(await screen.findByText("Paste the private key.")).toBeVisible()
        await user.type(screen.getByLabelText("Private key"), "invented-key")
        await user.type(screen.getByLabelText("Key password"), "invented-pass")
        await user.click(screen.getByRole("button", { name: "Sign in and go on" }))
        await waitFor(() => expect(sent("POST /home-vpn/retry")).toEqual([{ login: { user: "root", password: "", key: "invented-key", key_passphrase: "invented-pass" } }]))
    })

    it("says a wrong password where it was typed", async () => {
        const { user } = await signedIn({ "POST /home-vpn/retry": new ApiError("The VPS refused the login.", undefined, 409, { code: "vps_login" }) })
        await title("Sign in to the VPS once more")
        await user.type(await screen.findByLabelText("Password", { selector: "input" }), "invented-pass")
        await user.click(screen.getByRole("button", { name: "Sign in and go on" }))
        await waitFor(() => expect(screen.getByLabelText("Password", { selector: "input" })).toHaveAccessibleDescription("The VPS didn’t accept the login"))
        expect(toast.error).toHaveBeenCalledWith("That didn’t work", { description: "The VPS didn’t accept the login" })
        expect(screen.getByLabelText("Password", { selector: "input" })).toHaveValue("invented-pass")
    })
})
