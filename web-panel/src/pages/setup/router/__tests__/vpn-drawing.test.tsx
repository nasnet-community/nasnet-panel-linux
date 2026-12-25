import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { render, screen, waitFor } from "@testing-library/react"
import type { ReactNode } from "react"
import * as apps from "@/lib/client-apps"
import type { HomeVPNCheck, HomeVPNRun } from "@/lib/types/home-vpn"
import {
    PUBLIC_IP, VPS_IP, checkDirect, checkModemOpens, checkNoAnswer, checkNoPublicIP, checkNotReached, homeRunDone, homeRunDoneByHand, homeRunDoneVPS, homeRunFailed, homeRunNeedsLogin,
    homeRunWorking, homeRunWorkingVPS, publicIPRequest, viewByHand, viewOn, viewVPS, vpsForeign, vpsLoginFailed, vpsReady, vpsRequest, vpsUnreachable,
} from "@/test/fixtures/home-vpn"
import { currentSetup, firstConnected, firstNothingArrives, firstWrongCode, routerEasy, runKept } from "@/test/fixtures/setup"
import { NO_ANSWERS, type VPNServerAnswer } from "../answers"
import type { Away } from "../shown"
import { chosen, named, openWizard } from "./open"

type Drawn = Away & { code?: { width: number; height: number; node: ReactNode } }
const drawn = vi.hoisted(() => ({ away: undefined as unknown, wifiState: undefined as unknown }))
// Only what the pages ask of it. How it looks is tested where it is drawn.
vi.mock("@/components/machine", async (actual) => ({
    ...(await actual<object>()),
    RouterDrawing: ({ away, wifiState }: { away?: unknown; wifiState?: unknown }) => {
        Object.assign(drawn, { away, wifiState })
        return null
    },
}))
const away = () => {
    const { code, ...rest } = (drawn.away ?? {}) as Drawn
    return { code, rest: JSON.parse(JSON.stringify(rest)) as Away }
}
const shows = (want: Away) => waitFor(() => expect(away().rest).toEqual(want))

beforeEach(() => {
    sessionStorage.clear()
    localStorage.clear()
    drawn.away = undefined
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} })
    vi.stubGlobal("scrollTo", vi.fn())
})
afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
})

const MODEM = { via: "modem", state: "idle", address: PUBLIC_IP } as const
const VPS = { via: "vps", state: "idle", address: VPS_IP } as const

describe("the way in, before anything is applied", () => {
    const step = (over: Partial<VPNServerAnswer>, check?: HomeVPNCheck) => openWizard({
        url: "/setup?step=vpnServer", kept: { ...named(), vpnServer: { ...NO_ANSWERS.vpnServer, on: true, person: "Sara", ...over } },
        answers: check && { "GET /home-vpn/check": check, "POST /home-vpn/check": { id: "c1" } },
    })

    it("isn't chosen yet", async () => {
        step({})
        await shows({ via: "direct", state: "idle", sub: "way not chosen yet" })
    })

    it.each<[string, HomeVPNCheck, Away]>([
        ["the modem opens the port", checkModemOpens, MODEM],
        ["the modem needs a port forward", checkNoAnswer, { ...MODEM, viaState: "wait", note: "needs a port forward" }],
        ["the call from abroad got no answer", checkNotReached, { ...MODEM, viaState: "wait", note: "no answer from abroad" }],
        ["this router has the address itself", checkDirect, { via: "direct", state: "idle" }],
    ])("shows that %s", async (_, check, want) => {
        step({ way: "public_ip" }, check)
        await shows(want)
    })

    it("shows that nobody can get in without a public IP", async () => {
        step({ way: "public_ip" }, checkNoPublicIP)
        await waitFor(() => expect(away().rest).toMatchObject({ via: "modem", state: "down", sub: "can’t get in", viaState: "wait", note: "no public IP" }))
    })

    it.each<[string, HomeVPNCheck, Away]>([
        ["isn't in Iran", vpsForeign, { ...VPS, viaName: "Your VPS", note: "not in Iran" }],
        ["doesn't answer", vpsUnreachable, { ...VPS, viaState: "down", note: "doesn’t answer" }],
        ["didn't take the password", vpsLoginFailed, { ...VPS, answers: true, note: "password not accepted" }],
        ["is ready", vpsReady, { ...VPS, answers: true }],
    ])("shows the VPS as it is typed, then that it %s", async (_, check, want) => {
        const w = step({ way: "vps" }, check)
        await w.user.type(await screen.findByLabelText("VPS address"), VPS_IP)
        await shows(VPS)
        await w.user.type(screen.getByLabelText("Password", { selector: "input:not([type=radio])" }), "sample-pass-22{Enter}")
        await shows(want)
    })

    it("names the first person on the review", async () => {
        openWizard({ url: "/setup?step=review", kept: { ...named(), vpnServer: { ...NO_ANSWERS.vpnServer, on: true, way: "public_ip", person: "Sara", found: PUBLIC_IP } } })
        await shows({ ...MODEM, sub: "Sara connects first" })
    })

    it("keeps the light of a checked VPS on for the review", async () => {
        const server = { ...NO_ANSWERS.vpnServer, on: true, way: "vps" as const, person: "Sara", vps: { ...NO_ANSWERS.vpnServer.vps, address: VPS_IP } }
        openWizard({ url: "/setup?step=review", kept: { ...named(), vpnServer: { ...server, loginId: "login-1" } } })
        await shows({ ...VPS, sub: "Sara connects first", answers: true })
    })

    it("leaves people out without a VPN server", async () => {
        openWizard({ url: "/setup?step=choose", kept: chosen() })
        await screen.findByRole("switch", { name: "VPN server" })
        expect(drawn.away).toBeUndefined()
    })
})

describe("the way in, after the setup", () => {
    const after = (run: HomeVPNRun, answers: Record<string, unknown> = {}) => {
        const request = { ...currentSetup, vpn_server: run.way === "vps" ? vpsRequest : publicIPRequest }
        return openWizard({
            view: routerEasy, url: "/setup?step=done",
            answers: {
                "GET /network/setup/run": { ...runKept, request, vpn_server: { way: run.way, state: "started" } }, "GET /network/setup/current": request,
                "GET /home-vpn/run": run, "GET /home-vpn": run.way === "vps" ? viewVPS : viewOn, ...answers,
            },
        })
    }
    const SARA = { name: "Sara" }

    it.each<[string, HomeVPNRun, Record<string, unknown>, Away]>([
        ["the modem opened the port", homeRunWorking, {}, { ...MODEM, state: "wait", sub: "not yet", viaState: "live", note: "port 443 is open" }],
        ["the VPS is being set up", homeRunWorkingVPS, {}, { ...VPS, state: "wait", sub: "not yet", viaState: "wait" }],
        ["the phone came in", homeRunDone, { "GET /home-vpn/first": firstConnected }, { ...MODEM, ...SARA, state: "live", count: 1, sub: "connected" }],
        [
            "the port may be closed", homeRunDoneByHand, { "GET /home-vpn": viewByHand, "GET /home-vpn/first": firstNothingArrives, "GET /home-vpn/check": checkNoAnswer },
            { ...MODEM, ...SARA, state: "down", sub: "hasn’t connected", viaState: "wait", note: "port 443 may be closed" },
        ],
        ["something came in with a wrong code", homeRunDone, { "GET /home-vpn/first": firstWrongCode }, { ...MODEM, ...SARA, state: "down", sub: "hasn’t connected", viaState: "live" }],
        [
            "the provider's firewall may be closed", homeRunDoneVPS, { "GET /home-vpn/first": firstNothingArrives },
            { ...VPS, ...SARA, state: "down", sub: "hasn’t connected", viaState: "live", block: { label: "Provider’s firewall", detail: "probably closed" } },
        ],
        ["the VPS went silent", homeRunFailed.vps_unreachable, {}, { ...VPS, sub: "not yet", viaState: "down", note: "doesn’t answer" }],
        ["it stopped for another reason", homeRunFailed.start_failed, {}, { ...MODEM, sub: "not yet" }],
        ["the login is needed again", homeRunNeedsLogin, {}, { ...VPS, sub: "not yet", answers: true }],
    ])("shows that %s", async (_, run, answers, want) => {
        after(run, answers)
        await shows(want)
    })

    it("puts the code where the phone will be", async () => {
        after(homeRunDone)
        await shows({ ...MODEM, name: "Sara’s phone", state: "wait", sub: "waiting for the scan", viaState: "live" })
        const { code } = away()
        expect(code?.width).toBeLessThan(330)
        render(code!.node)
        expect(screen.getByRole("img", { name: "Sara’s QR code" })).toBeInTheDocument()
    })

    it("has no code to scan on the phone itself", async () => {
        vi.spyOn(apps, "detectPlatform").mockReturnValue("android")
        after(homeRunDone)
        await shows({ ...MODEM, name: "This phone", phone: true, state: "wait", sub: "not connected", viaState: "live" })
        expect(away().code).toBeUndefined()
    })

    it("leaves the home side out on a phone, but not that its Wi-Fi is on", async () => {
        vi.spyOn(apps, "detectPlatform").mockReturnValue("android")
        vi.spyOn(window, "matchMedia").mockImplementation((media) => ({ matches: media.includes("max-width"), media, addEventListener() {}, removeEventListener() {} }) as never)
        after(homeRunDone)
        await waitFor(() => expect(away().rest.name).toBe("This phone"))
        expect(drawn.wifiState).toBe("live")
    })
})
