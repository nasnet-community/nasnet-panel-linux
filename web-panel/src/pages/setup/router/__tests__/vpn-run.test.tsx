import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { act, cleanup, screen, waitFor, within } from "@testing-library/react"
import { ApiError } from "@/lib/api"
import * as apps from "@/lib/client-apps"
import { toast } from "@/lib/toast"
import type { HomeVPNErrorCode, HomeVPNRun, VPNServerRequest } from "@/lib/types/home-vpn"
import type { SetupRun } from "@/lib/types/setup"
import {
    PUBLIC_IP, VPS_IP, checkIdle, checkModemOpens, checkNoAnswer, checkReached, homeRunDone, homeRunDoneByHand, homeRunDoneVPS, homeRunFailed, homeRunHeld, homeRunIdle, homeRunNeedsLogin,
    homeRunWorking, homeRunWorkingVPS, publicIPRequest, viewByHand, viewNoModem, viewOn, viewVPS, vpnServerVerdicts,
    vpsLoginFailed, vpsReadyOtherPort, vpsRequest,
} from "@/test/fixtures/home-vpn"
import { HOME_URL, NOW, currentSetup, firstConnected, firstNothingArrives, firstWaiting, firstWrongCode, routerEasy, runKept } from "@/test/fixtures/setup"
import { openWizard } from "./open"

const READY = "Your home network is ready"
const SECRET = "sample-pass-22"
const page = (name: string) => screen.findByRole("heading", { level: 1, name })
const button = (name: string | RegExp) => screen.getByRole("button", { name })
const later = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))
const stages = () => screen.getByRole("heading", { level: 2, name: "VPN server" }).closest("section")!
const kept = (state: "held" | "started", way: "public_ip" | "vps" = "public_ip"): SetupRun => ({
    ...runKept, request: { ...currentSetup, vpn_server: way === "vps" ? vpsRequest : publicIPRequest }, vpn_server: { way, state },
})

/** The router's job, which the test moves along. */
function job(first: HomeVPNRun) {
    let now: unknown = first
    return { say: (next: unknown) => (now = next), run: () => (typeof now === "function" ? (now as () => unknown)() : now) }
}
const noAnswer = () => {
    throw new TypeError("Failed to fetch")
}
const open = (run: HomeVPNRun | (() => unknown), answers: Record<string, unknown> = {}, setup = kept("started", typeof run !== "function" && run.way === "vps" ? "vps" : "public_ip")) => openWizard({
    view: routerEasy, url: "/setup?step=done",
    answers: { "GET /network/setup/run": setup, "GET /network/setup/current": setup.request, "GET /home-vpn/run": run, "GET /home-vpn": viewOn, ...answers },
})

beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true, now: new Date(NOW) })
    sessionStorage.clear()
    localStorage.clear()
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} })
    vi.stubGlobal("scrollTo", vi.fn())
    vi.stubGlobal("isSecureContext", true)
    for (const kind of ["success", "error", "info"] as const) vi.spyOn(toast, kind)
})
afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
})

describe("while the VPN server is being set up", () => {
    it("shows the home network, the stages, and the code when it is done", async () => {
        const j = job(homeRunHeld)
        const w = open(j.run, {}, kept("held"))
        await page(READY)
        expect(screen.getByLabelText("Panel address to remember")).toHaveValue(HOME_URL)
        expect(screen.getByRole("link", { name: "VPN server tab" })).toHaveAttribute("href", "/vpn-server")
        expect(await within(stages()).findByText("0 of 4 done")).toBeInTheDocument()

        j.say(homeRunWorking)
        await later(1500)
        expect(within(stages()).getByText("2 of 4 done")).toBeInTheDocument()
        expect(within(stages()).getByText("Port 443 is open on your modem")).toBeInTheDocument()
        expect(within(stages()).getByText("Starting the connection")).toBeInTheDocument()

        j.say(homeRunDone)
        await later(1500)
        await page("Scan this with Sara’s phone")
        expect(w.sent("POST /home-vpn/set-up")).toEqual([])
    })

    it("goes on by itself after the connection was gone, and says so meanwhile", async () => {
        const j = job(homeRunWorking)
        open(j.run)
        await page(READY)
        j.say(noAnswer)
        await later(3000)
        await page(READY)
        expect(within(stages()).getByText(/The router doesn’t answer right now/)).toBeInTheDocument()
        j.say(homeRunDone)
        await later(3000)
        await page("Scan this with Sara’s phone")
    })

    it("shows how far the install on the VPS is", async () => {
        open(homeRunWorkingVPS, { "GET /home-vpn": viewVPS })
        await page(READY)
        expect(await screen.findByRole("progressbar", { name: "40% sent over Home fiber" })).toBeInTheDocument()
        expect(within(stages()).getByText("1 of 5 done")).toBeInTheDocument()
    })

    it("shows the words of a stage it doesn't know", async () => {
        open({ ...homeRunWorking, steps: [...homeRunWorking.steps, { id: "tidy_up", state: "next", detail: "Tidying up", percent: null }] })
        expect(await screen.findByText("Tidying up")).toBeInTheDocument()
    })

    it("asks to add the port on the modem when it said no", async () => {
        open({ ...homeRunWorking, steps: homeRunDoneByHand.steps.map((s) => (s.id === "test" ? { ...s, state: "working" } : s)) })
        expect(await screen.findByText(/^The modem didn’t open it\. You add the port forward there yourself/)).toBeInTheDocument()
    })

    it("doesn't talk about a modem that isn't there", async () => {
        open(homeRunWorking, { "GET /home-vpn": viewNoModem })
        expect(await screen.findByText("Port 443 is open")).toBeInTheDocument()
    })

    it("is the usual last page once the VPN server was removed", async () => {
        open(homeRunIdle)
        await page("Setup applied")
    })

    it("is the usual last page without a VPN server", async () => {
        const w = open(homeRunIdle, {}, { ...runKept, vpn_server: { way: "public_ip", state: "none" } })
        await page("Setup applied")
        expect(w.sent("GET /home-vpn/run")).toEqual([])
    })

    it("is the usual last page once the setup turned the VPN server off", async () => {
        // Without a home internet line the request leaves it out, and the router turns it off by itself.
        for (const asked of [{ ...publicIPRequest, on: false }, null]) {
            for (const state of ["held", "started"] as const) {
                const run = kept(state)
                const w = open(homeRunDone, {}, { ...run, request: { ...run.request!, vpn_server: asked } })
                await page("Setup applied")
                expect(w.sent("GET /home-vpn/run")).toEqual([])
                cleanup()
            }
        }
    })
})

describe("when it stops", () => {
    it.each(Object.entries(homeRunFailed).filter(([code]) => code !== "vps_login"))("says why, and what to do: %s", async (code, run) => {
        const w = open(run, { "GET /home-vpn": run.way === "vps" ? viewVPS : viewOn })
        await screen.findByText(/^Your home network keeps working/)
        const title = screen.getByRole("heading", { level: 1 }).textContent!
        // A text of its own, not the router's sentence or the name of a key.
        expect(title).not.toContain("vpnServer.")
        expect(title).not.toBe(run.error!.message)
        expect(screen.getByText("Stopped")).toBeInTheDocument()
        expect(document.body.textContent).not.toMatch(/vpnServer\.|\{\{/)
        if (code !== "port_taken") {
            await w.user.click(button("Try again"))
            await waitFor(() => expect(w.sent("POST /home-vpn/retry")).toHaveLength(1))
            expect(toast.success).toHaveBeenCalledWith("Going on with the VPN server")
        }
    })

    it("shows the router's own words for a code it doesn't know", async () => {
        const run: HomeVPNRun = { ...homeRunFailed.internal, error: { step: "start", code: "too_new" as HomeVPNErrorCode, message: "The moon is in the way.", params: null } }
        open(run)
        await page("The VPN server isn’t finished")
        expect(screen.getByText("The moon is in the way.")).toBeInTheDocument()
    })

    it("takes the free port instead", async () => {
        const w = open(homeRunFailed.port_taken)
        await page("Port 443 is taken")
        expect(screen.getByText("It is used by nginx. Port 8443 is free.")).toBeInTheDocument()
        await w.user.click(button("Use port 8443"))
        await waitFor(() => expect(w.sent("POST /home-vpn/set-up")).toEqual([{ ...publicIPRequest, port: 8443 }]))
    })

    it("asks for the login when a new try finds it gone", async () => {
        const gone = new ApiError("The panel restarted. Sign in to the VPS again.", undefined, 409, { code: "vps_login_gone" })
        const w = open(homeRunFailed.vps_unreachable, { "GET /home-vpn": viewVPS, "POST /home-vpn/retry": gone })
        await page("The VPS stopped answering")
        await w.user.click(button("Try again"))
        await page("Sign in to the VPS once more")
        expect(toast.error).not.toHaveBeenCalled()
    })

    it("offers no port when none is free", async () => {
        const { port_taken } = homeRunFailed
        open({ ...port_taken, error: { ...port_taken.error!, params: { port: 443, holder: "nginx", free: 0 } } })
        await page("Port 443 is taken")
        expect(screen.getByText("It is used by nginx, and no other port is free. Make one free, then try again.")).toBeInTheDocument()
        expect(button("Try again")).toBeEnabled()
        expect(document.body).not.toHaveTextContent(/port 0/i)
    })

    describe("on a VPS where the port was taken", () => {
        const taken: HomeVPNRun = { ...homeRunFailed.vps_unreachable, error: { ...homeRunFailed.port_taken.error!, step: "install" } }
        const refused = new ApiError("Sign in to the VPS again.", undefined, 400, { verdicts: [vpnServerVerdicts.signInAgain] })
        const gone = new ApiError("The panel restarted. Sign in to the VPS again.", undefined, 409, { code: "vps_login_gone" })
        const pass = () => screen.getByLabelText("Password", { selector: "input:not([type=radio])" })
        const another = (refusal: ApiError, check: unknown) => {
            const j = job(taken)
            const w = open(j.run, {
                "GET /home-vpn": viewVPS,
                "GET /home-vpn/check": check,
                "POST /home-vpn/set-up": (body: unknown) => {
                    if ((body as VPNServerRequest).vps?.login_id !== "login-2") return refusal
                    j.say(homeRunWorkingVPS)
                    return homeRunWorkingVPS
                },
            }, kept("started", "vps"))
            return { ...w, say: j.say }
        }
        const ready = { ...vpsReadyOtherPort, vps: { ...vpsReadyOtherPort.vps!, login_id: "login-2" } }

        it.each([["by its field", refused], ["by its code", gone]])("asks for the login when the router dropped it, told %s, and takes the port with it", async (_, refusal) => {
            const w = another(refusal, ready)
            await page("Port 443 is taken")
            await w.user.click(button("Use port 8443"))
            await page("Sign in to the VPS once more")
            expect(toast.error).not.toHaveBeenCalled()

            await w.user.type(pass(), `${SECRET}{Enter}`)
            await page(READY)
            expect(w.sent("POST /home-vpn/check")).toEqual([expect.objectContaining({ kind: "vps", address: VPS_IP, ssh_port: 22, user: "root", password: SECRET })])
            expect(w.sent("POST /home-vpn/set-up").at(-1)).toEqual({ ...vpsRequest, port: 8443, vps: { ...vpsRequest.vps, login_id: "login-2" } })
            // The old request would only find the same port taken.
            expect(w.sent("POST /home-vpn/retry")).toEqual([])
            expect(toast.success).toHaveBeenCalledWith("Going on with the VPN server")
            expect(JSON.stringify(sessionStorage) + JSON.stringify(localStorage) + document.body.innerHTML).not.toContain(SECRET)

            // The router has that login now, so the next port needs no password.
            w.say(taken)
            await later(1500)
            await page("Port 443 is taken")
            await w.user.click(button("Use port 8443"))
            await page(READY)
            expect(w.sent("POST /home-vpn/check")).toHaveLength(1)
        })

        it.each([
            ["a wrong password", vpsLoginFailed, /didn’t accept this password for root/],
            ["a check that was lost", checkIdle, "The VPS couldn’t be checked. Try again."],
        ])("stays there after %s", async (_, check, says) => {
            const w = another(refused, check)
            await page("Port 443 is taken")
            await w.user.click(button("Use port 8443"))
            await page("Sign in to the VPS once more")
            await w.user.type(pass(), `${SECRET}{Enter}`)
            expect(await screen.findByText(says)).toBeInTheDocument()
            expect(toast.error).toHaveBeenCalledWith("Couldn’t start again")
            expect(w.sent("POST /home-vpn/set-up")).toHaveLength(1)
            expect(button("Sign in and go on")).toBeEnabled()
        })
    })

    it("tells how far a stage got, and where to choose a site by hand", async () => {
        const run = homeRunFailed.no_site
        open({ ...run, steps: run.steps.map((s) => (s.state === "failed" ? { ...s, detail: "It looked at 40 sites." } : s)) })
        expect(await screen.findByText("It looked at 40 sites.")).toBeInTheDocument()
        expect(screen.getByRole("link", { name: "Choose a site" })).toHaveAttribute("href", "/vpn-server")
    })

    it("says why it stopped the next time, after signing in", async () => {
        const gone = new ApiError("The panel restarted. Sign in to the VPS again.", undefined, 409, { code: "vps_login_gone" })
        const j = job(homeRunFailed.vps_unreachable)
        const tries = [() => gone, () => (j.say(homeRunWorkingVPS), homeRunWorkingVPS)]
        const w = open(j.run, { "GET /home-vpn": viewVPS, "POST /home-vpn/retry": () => tries.shift()!() }, kept("started", "vps"))
        await page("The VPS stopped answering")
        await w.user.click(button("Try again"))
        await page("Sign in to the VPS once more")
        await w.user.type(screen.getByLabelText("Password", { selector: "input:not([type=radio])" }), `${SECRET}{Enter}`)
        await page(READY)
        j.say(homeRunFailed.vps_in_use)
        await later(1500)
        await waitFor(() => expect(screen.getByText("Stopped")).toBeInTheDocument())
        expect(screen.queryByText("Sign in to the VPS once more")).not.toBeInTheDocument()
    })

    it("says so when the new try doesn't start", async () => {
        const w = open(homeRunFailed.start_failed, { "POST /home-vpn/retry": noAnswer })
        await page("The VPN server didn’t start")
        await w.user.click(button("Try again"))
        await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Couldn’t start again", { description: "The router didn’t answer. Try again." }))
    })
})

describe("signing in again", () => {
    const pass = () => screen.getByLabelText("Password", { selector: "input:not([type=radio])" })

    it("sends the login once and keeps it nowhere", async () => {
        const w = open(homeRunNeedsLogin, { "GET /home-vpn": viewVPS, "POST /home-vpn/retry": homeRunWorkingVPS })
        await page("Sign in to the VPS once more")
        // The drawing says it too.
        expect(screen.getByText(VPS_IP, { selector: ".font-mono" })).toBeInTheDocument()
        expect(screen.getByText("4 steps left")).toBeInTheDocument()
        await w.user.click(button("Sign in and go on"))
        expect(await screen.findByText("Type the password.")).toBeInTheDocument()
        await w.user.type(pass(), `${SECRET}{Enter}`)
        await waitFor(() => expect(w.sent("POST /home-vpn/retry")).toEqual([{ login: { user: "root", password: SECRET, key: "", key_passphrase: "" } }]))
        await page(READY)
        expect(JSON.stringify(sessionStorage) + JSON.stringify(localStorage) + JSON.stringify(w.router.state.location) + document.body.innerHTML).not.toContain(SECRET)
    })

    it("asks again after a wrong password", async () => {
        const w = open(homeRunFailed.vps_login, { "GET /home-vpn": viewVPS, "POST /home-vpn/retry": new ApiError("Another try is running.", undefined, 409) })
        await page("The VPS didn’t accept the login")
        await w.user.type(pass(), SECRET)
        await w.user.click(button("Sign in and go on"))
        expect(await screen.findByText("Another try is running.")).toBeInTheDocument()
        expect(toast.error).toHaveBeenCalledWith("Couldn’t start again")
    })
})

describe("the first phone", () => {
    it("shows the code, then who came in", async () => {
        const j = job(firstWaiting as never)
        const w = open(homeRunDone, { "GET /home-vpn/first": j.run })
        await page("Scan this with Sara’s phone")
        expect(screen.getByRole("link", { name: "v2rayNG" })).toBeInTheDocument()
        await w.user.click(button("Copy link"))
        await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Link copied"))

        j.say(firstConnected)
        await later(2500)
        await page("Sara’s phone is connected")
        expect(screen.getByText("Through port 443 on your modem")).toBeInTheDocument()
        expect(screen.getByRole("link", { name: /Add another person/ })).toHaveAttribute("href", "/vpn-server")
        await w.user.click(button("Open the dashboard"))
        await screen.findByText("Another page")
    })

    it("can be left for later", async () => {
        const w = open(homeRunDone)
        await page("Scan this with Sara’s phone")
        await w.user.click(button("I’ll do this later"))
        await screen.findByText("Another page")
        expect(toast.success).toHaveBeenCalledWith("Sara’s code stays in the VPN server tab")
    })

    it("opens the app on the phone itself", async () => {
        vi.spyOn(apps, "detectPlatform").mockReturnValue("android")
        open(homeRunDone)
        await page("Connect this phone")
        expect(screen.getByRole("link", { name: "Open in v2rayNG" })).toBeInTheDocument()
        expect(screen.getByRole("link", { name: "Get v2rayNG" })).toBeInTheDocument()
        expect(screen.getByRole("heading", { name: "For another phone" })).toBeInTheDocument()
    })

    it("asks about the phone, the app and the modem after two minutes", async () => {
        const w = open(homeRunDoneByHand, { "GET /home-vpn": viewByHand, "GET /home-vpn/first": firstNothingArrives, "GET /home-vpn/check": checkNoAnswer })
        await page("Sara’s phone hasn’t connected")
        expect(screen.getByText("Nothing arrived on port 443 in 2 minutes. Check these three, from the top.")).toBeInTheDocument()
        expect(await screen.findByRole("link", { name: "Open the modem’s page" })).toHaveAttribute("href", "http://192.168.1.1")
        expect(within(screen.getByText("Send to").parentElement!).getByText("192.168.1.34")).toBeInTheDocument()
        expect(screen.getByRole("link", { name: "Use a VPS instead" })).toBeInTheDocument()

        await w.user.click(button("Check again"))
        await waitFor(() => expect(toast.info).toHaveBeenCalledWith("Still no connection"))
        await w.user.click(button("Show the code"))
        await page("Scan this with Sara’s phone")
        await later(3000)
        await page("Scan this with Sara’s phone")
    })

    it("leaves the modem out when the port is known to be open", async () => {
        open(homeRunDone, { "GET /home-vpn/first": firstNothingArrives, "GET /home-vpn/check": checkReached })
        await page("Sara’s phone hasn’t connected")
        expect(screen.queryByText("Does the modem let it in?")).not.toBeInTheDocument()
        expect(screen.getByText(/The port is open/)).toBeInTheDocument()
    })

    it("looks at the code when something did arrive", async () => {
        open(homeRunDone, { "GET /home-vpn/first": firstWrongCode })
        await page("Sara’s phone hasn’t connected")
        expect(screen.getByText(/^Something arrived on port 443, but nobody got in/)).toBeInTheDocument()
        expect(screen.getByText("Does the app have the whole code?")).toBeInTheDocument()
        expect(screen.queryByText("Is Wi-Fi off on the phone?")).not.toBeInTheDocument()
    })

    it("asks about the provider's firewall for a VPS", async () => {
        const w = open(homeRunDoneVPS, { "GET /home-vpn": viewVPS, "GET /home-vpn/first": firstNothingArrives })
        await page("Sara’s phone hasn’t connected")
        expect(screen.getByText("Nothing reached the VPS in 2 minutes. Check these two, from the top.")).toBeInTheDocument()
        expect(screen.getByText("Does the VPS provider let it in?")).toBeInTheDocument()
        expect(screen.queryByText("Does the modem let it in?")).not.toBeInTheDocument()
        expect(w.sent("GET /home-vpn/check")).toEqual([])
    })

    it("can be asked for help sooner", async () => {
        const w = open(homeRunDone, { "GET /home-vpn": { ...viewOn, modem: { ...viewOn.modem!, outside: "unknown" } }, "GET /home-vpn/check": checkModemOpens })
        await page("Scan this with Sara’s phone")
        await w.user.click(button("Not connecting?"))
        await page("Sara’s phone hasn’t connected")
        expect(screen.getByText("Nothing has arrived on port 443 yet. Check these three, from the top.")).toBeInTheDocument()
    })

    it("is the usual last page once the person was removed", async () => {
        open(homeRunDone, { "GET /home-vpn/first": new ApiError("No such person.", undefined, 404) })
        await page("Setup applied")
    })

    it("opens again after a reload, from the router alone", async () => {
        const first = open(homeRunDone)
        await page("Scan this with Sara’s phone")
        first.unmount()
        sessionStorage.clear()
        open(homeRunDone)
        await page("Scan this with Sara’s phone")
        expect(JSON.stringify(sessionStorage)).not.toContain("vless://")
        expect(PUBLIC_IP).toBe(homeRunDone.result!.host)
    })
})
