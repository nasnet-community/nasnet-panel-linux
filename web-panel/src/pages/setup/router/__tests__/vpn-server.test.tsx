import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { screen, waitFor, within } from "@testing-library/react"
import { ApiError } from "@/lib/api"
import { toast } from "@/lib/toast"
import type { HomeVPNCheck } from "@/lib/types/home-vpn"
import type { SetupRequest } from "@/lib/types/setup"
import {
    PUBLIC_IP, VPS_IP, checkDirect, checkIdle, checkMaybeShared, checkModemOpens, checkNoAnswer, checkNoOutsideLine, checkNoPublicIP, checkNotReached, checkPortTaken, checkReached,
    checkRefused, checkRunning, publicIPRequest, vpnServerVerdicts, vpsCheckRequest, vpsCheckRunning, vpsForeign, vpsHasAgent, vpsHasXray, vpsHostKeyChanged, vpsLoginFailed,
    vpsMissingTool, vpsNeedsRoot, vpsNoSpace, vpsReady, vpsReadyOtherPort, vpsRequest, vpsUnreachable, vpsUnsupported,
} from "@/test/fixtures/home-vpn"
import { currentSetup, detectOneLine, domainElsewhere, domainHere, planGood, routerEasy } from "@/test/fixtures/setup"
import { NO_ANSWERS, type VPNServerAnswer } from "../answers"
import { PASSWORD, chosen, named, noAnswer, openWizard } from "./open"

const STEP = "How do phones reach this router?"
const REVIEW = "Check it, then apply"
const SECRET = "sample-pass-22"
const page = (name: string) => screen.findByRole("heading", { level: 1, name })
const button = (name: string | RegExp) => screen.getByRole("button", { name })
const card = (name: RegExp) => screen.getByRole("radio", { name })
/** The field, not the choice between a password and a key. */
const PASS = { selector: "input:not([type=radio])" }
const password = () => screen.getByLabelText("Password", PASS)
const row = (label: string) => screen.getByText(label, { selector: "dt" }).parentElement!
const server = (over: Partial<VPNServerAnswer> = {}) => ({ ...named(), vpnServer: { ...NO_ANSWERS.vpnServer, on: true, ...over } })
const signedIn: Partial<VPNServerAnswer> = {
    way: "vps", person: "Sara", loginId: "login-1", vps: { address: VPS_IP, sshPort: 22, user: "root", system: "Ubuntu 24.04", port: 443, port443By: "" },
}

/** The router's check: idle until somebody asks, then the answers in order. The last one stays. */
function checks(...after: (HomeVPNCheck | ApiError)[]) {
    let left: (HomeVPNCheck | ApiError)[] = [checkIdle]
    return {
        "GET /home-vpn/check": () => (left.length > 1 ? left.shift() : left[0]),
        "POST /home-vpn/check": () => {
            left = after.length > 1 ? [after.shift()!] : [after[0]]
            return { id: "c1" }
        },
    }
}
/** The Wi-Fi password is gone after a reload, and without it there is no plan yet. */
const noWifi = { "GET /network/wifi/radios": [] }
const openStep = (answers: Record<string, unknown>, over: Partial<VPNServerAnswer> = {}, more: Parameters<typeof openWizard>[0] = {}) =>
    openWizard({ url: "/setup?step=vpnServer", kept: server(over), answers, ...more })
/** Everything the browser keeps, and where it is. */
const kept = (w: ReturnType<typeof openWizard>) => JSON.stringify(sessionStorage) + JSON.stringify(localStorage) + JSON.stringify(w.router.state.location)

beforeEach(() => {
    sessionStorage.clear()
    localStorage.clear()
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} })
    vi.stubGlobal("scrollTo", vi.fn())
    for (const kind of ["success", "error", "info"] as const) vi.spyOn(toast, kind)
})
afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
})

describe("the switch on the first page", () => {
    const choosing = (setup: "two_lines" | "starlink_only") => openWizard({ url: "/setup?step=choose", kept: chosen({ setup }) })

    it("puts the step in, and takes it out again", async () => {
        const w = choosing("two_lines")
        const toggle = await screen.findByRole("switch", { name: "VPN server" })
        expect(toggle).toHaveAccessibleDescription(/People away from home connect to this router/)
        const steps = screen.getByRole("navigation", { name: "Setup steps" })
        expect(within(steps).queryByText("VPN server")).not.toBeInTheDocument()
        await w.user.click(toggle)
        expect(within(steps).getByText("VPN server")).toBeInTheDocument()
        await w.user.click(toggle)
        expect(within(steps).queryByText("VPN server")).not.toBeInTheDocument()
    })

    it("is there only with a domestic line, and comes back as it was", async () => {
        const w = choosing("two_lines")
        await w.user.click(await screen.findByRole("switch", { name: "VPN server" }))
        await w.user.click(card(/^Starlink only/))
        await waitFor(() => expect(screen.queryByRole("switch", { name: "VPN server" })).not.toBeInTheDocument())
        await w.user.click(card(/^Domestic line only/))
        expect(await screen.findByRole("switch", { name: "VPN server" })).toBeChecked()
    })
})

describe("a link that names the way", () => {
    it.each([["vps", /^VPS in Iran/], ["public_ip", /^Public IP/]])("has %s picked already", async (way, name) => {
        const w = openWizard({ url: `/setup?step=vpnServer&way=${way}`, kept: named(), answers: checks(checkModemOpens) })
        await page(STEP)
        expect(card(name)).toBeChecked()
        // Or a reload would undo what is picked next.
        await waitFor(() => expect(w.router.state.location.search).toBe("?step=vpnServer"))
    })

    it("picks nothing for a way it doesn't know", async () => {
        openWizard({ url: "/setup?step=vpnServer&way=balloon", kept: named() })
        await page(STEP)
        expect(card(/^Public IP/)).not.toBeChecked()
        expect(card(/^VPS in Iran/)).not.toBeChecked()
    })

    it("leaves the old domain behind on a router that has the other way", async () => {
        const answers = { "GET /network/setup/current": { ...currentSetup, vpn_server: { ...publicIPRequest, host: "home.example.com" } } }
        const first = openWizard({ view: routerEasy, url: "/setup?step=vpnServer&way=vps", answers })
        await page(STEP)
        expect(card(/^VPS in Iran/)).toBeChecked()
        await waitFor(() => expect(first.router.state.location.search).toBe("?step=vpnServer"))
        expect(JSON.parse(sessionStorage.getItem(sessionStorage.key(0)!)!)).toMatchObject({ vpnServer: { way: "vps", host: "" } })

        first.unmount()
        openWizard({ view: routerEasy, url: "/setup?step=vpnServer", answers })
        await page(STEP)
        expect(card(/^VPS in Iran/)).toBeChecked()
    })
})

describe("the public IP", () => {
    it("starts with nothing picked, and what the router already knows", async () => {
        const w = openStep(checks(checkModemOpens))
        await page(STEP)
        expect(card(/^Public IP/)).not.toBeChecked()
        expect(card(/^VPS in Iran/)).not.toBeChecked()
        expect(card(/^Public IP/)).toHaveAccessibleDescription(/Home fiber has one, 192\.0\.2\.77/)
        expect(button("Next")).toHaveAccessibleDescription("Choose one first")
        expect(w.sent("POST /home-vpn/check")).toEqual([])
    })

    it("asks once it is picked, and lets the modem open the port", async () => {
        const w = openStep({ ...checks(checkModemOpens), ...noWifi })
        await page(STEP)
        await w.user.click(card(/^Public IP/))
        expect(await screen.findByText("The modem can open port 443")).toBeInTheDocument()
        // The drawing says it too.
        expect(screen.getByText(PUBLIC_IP, { selector: ".font-mono" })).toBeInTheDocument()
        expect(w.sent("POST /home-vpn/check")).toEqual([{ kind: "public_ip", interface_id: 1, outside_interface_id: 2, port: 443, call: false }])
        expect(button("Next")).toHaveAccessibleDescription("Name the first person")

        await w.user.type(screen.getByLabelText("Who connects first?"), "Sara")
        await w.user.click(button("Next"))
        await page(REVIEW)
        await waitFor(() => expect((w.sent("POST /network/setup/plan").at(-1) as SetupRequest).vpn_server).toEqual(publicIPRequest))
    })

    it("keeps the way on closed while it checks", async () => {
        openStep(checks(checkRunning), { way: "public_ip", person: "Sara" })
        await page(STEP)
        await waitFor(() => expect(button("Next")).toHaveAccessibleDescription("Checking Home fiber"))
        expect(button("Next")).toBeDisabled()
    })

    it.each([
        ["direct", checkDirect, "No modem to set up"],
        ["reached", checkReached, "Port 443 is open"],
        ["modem_opens", checkModemOpens, "The modem can open port 443"],
        ["not_reached", checkNotReached, "The check didn’t get through"],
    ])("goes on with %s", async (_, answer, said) => {
        openStep(checks(answer), { way: "public_ip", person: "Sara" })
        expect(await screen.findByText(said)).toBeInTheDocument()
        expect(button("Next")).toBeEnabled()
    })

    it("asks for the port forward, and goes on after one more check", async () => {
        const w = openStep(checks(checkMaybeShared), { way: "public_ip", person: "Sara" })
        expect(await screen.findByRole("heading", { name: "Add this port forward on your modem" })).toBeInTheDocument()
        expect(screen.getByText(/The modem didn’t answer/)).toHaveTextContent("192.168.1.1")
        expect(screen.getByRole("link", { name: "Open the modem’s page" })).toHaveAttribute("href", "http://192.168.1.1")
        expect(screen.getByText(/may share this address/)).toBeInTheDocument()
        expect(button("Next")).toBeDisabled()
        expect(button("Next")).toHaveAccessibleDescription("Check the modem first")

        await w.user.click(button("Check again"))
        await waitFor(() => expect(button("Next")).toBeEnabled())
        expect(w.sent("POST /home-vpn/check")).toHaveLength(2)
        expect(w.sent("POST /home-vpn/check").at(-1)).toMatchObject({ call: true })
        expect(toast.info).toHaveBeenCalledWith("The modem still needs this port forward")
    })

    it("asks only the modem again when there is no second line", async () => {
        const domestic = { ...server({ way: "public_ip", person: "Sara" }), setup: "domestic_only" as const }
        const w = openStep({ ...checks(checkNoAnswer, checkNoOutsideLine), "POST /network/setup/detect": detectOneLine }, {}, { kept: domestic })
        await w.user.click(await screen.findByRole("button", { name: "Check again" }))
        expect(await screen.findByText(/can’t be tested from here/)).toBeInTheDocument()
        expect(button("Next")).toBeEnabled()
        expect(w.sent("POST /home-vpn/check").at(-1)).not.toHaveProperty("outside_interface_id")
    })

    it("says what the modem did with the port", async () => {
        openStep(checks(checkRefused), { way: "public_ip" })
        expect(await screen.findByText(/doesn’t let the router open ports/)).toBeInTheDocument()
    })

    it("takes another port when the modem gave this one away", async () => {
        const w = openStep(checks(checkPortTaken), { way: "public_ip" })
        expect(await screen.findByText(/already sends port 443 to/)).toHaveTextContent("192.168.1.50")
        await w.user.click(button("Use port 8443 instead"))
        await waitFor(() => expect(w.sent("POST /home-vpn/check").at(-1)).toMatchObject({ port: 8443, call: false }))
    })

    it("sends a home without a public IP to a VPS, or on anyway", async () => {
        const w = openStep(checks(checkNoPublicIP), { way: "public_ip", person: "Sara" })
        expect(await screen.findByText("Phones can’t find this home from outside")).toBeInTheDocument()
        expect(card(/^Public IP/)).toHaveAccessibleDescription(/Not on this line/)
        expect(button("Next")).toHaveAccessibleDescription("This line needs a VPS")
        await w.user.click(button("Use it anyway"))
        expect(await screen.findByText(/Two modems in a row each need/)).toBeInTheDocument()
        await w.user.click(button("Check again"))
        await waitFor(() => expect(button("Next")).toBeEnabled())

        await w.user.click(card(/^VPS in Iran/))
        expect(await screen.findByLabelText("VPS address")).toBeInTheDocument()
    })

    it("shows the port forward for a call that got no answer", async () => {
        const w = openStep(checks(checkNotReached), { way: "public_ip", person: "Sara" })
        await w.user.click(await screen.findByRole("button", { name: "See the port forward" }))
        expect(await screen.findByRole("heading", { name: "Add this port forward on your modem" })).toBeInTheDocument()
        expect(button("Next")).toBeEnabled()
    })

    it.each([
        ["the router refuses to ask", { ...checks(checkIdle), "POST /home-vpn/check": new ApiError("Another check runs.", undefined, 409) }],
        ["the network is away", { ...checks(checkIdle), "POST /home-vpn/check": noAnswer }],
        ["the check itself fails", checks({ ...checkIdle, state: "done", error: { step: "", code: "internal", message: "Something went wrong here.", params: null } })],
    ])("doesn't stand in the way when %s", async (_, answers) => {
        openStep(answers, { way: "public_ip", person: "Sara" })
        expect(await screen.findByText("Home fiber couldn’t be checked")).toBeInTheDocument()
        expect(button("Next")).toBeEnabled()
    })

    it("asks nothing again after a reload, but does for another line", async () => {
        const first = openStep(checks(checkModemOpens), { way: "public_ip", person: "Sara" })
        await screen.findByText("The modem can open port 443")
        first.unmount()
        const second = openWizard({ url: "/setup?step=vpnServer", answers: { "GET /home-vpn/check": checkModemOpens } })
        await screen.findByText("The modem can open port 443")
        expect(second.sent("POST /home-vpn/check")).toEqual([])
        second.unmount()
        const third = openWizard({
            url: "/setup?step=vpnServer", answers: { "GET /home-vpn/check": checkModemOpens },
            kept: { ...server({ way: "public_ip", person: "Sara", checked: "1 2 443" }), domestic: { ...NO_ANSWERS.domestic, port: 4 } },
        })
        await waitFor(() => expect(third.sent("POST /home-vpn/check")).toEqual([expect.objectContaining({ interface_id: 4 })]))
    })
})

describe("the VPS", () => {
    async function signIn(w: ReturnType<typeof openWizard>, address = VPS_IP) {
        await w.user.type(await screen.findByLabelText("VPS address"), address)
        await w.user.type(password(), `${SECRET}{Enter}`)
    }

    it("signs in once with Enter, and keeps no password anywhere", async () => {
        const w = openStep({ ...checks(vpsReady), ...noWifi }, { way: "vps", person: "Sara" })
        await page(STEP)
        expect(button("Next")).toHaveAccessibleDescription("Check the VPS first")
        await signIn(w)
        expect(await screen.findByText("The address is in Iran")).toBeInTheDocument()
        expect(screen.getByText("Port 443 is free")).toBeInTheDocument()
        expect(w.sent("POST /home-vpn/check")).toEqual([vpsCheckRequest])
        expect(toast.success).toHaveBeenCalledWith("The VPS is ready")
        expect(kept(w)).not.toContain(SECRET)
        expect(kept(w)).toContain("login-1")
        expect(document.body.innerHTML).not.toContain(SECRET)

        await w.user.click(button("Next"))
        await page(REVIEW)
        await waitFor(() => expect((w.sent("POST /network/setup/plan").at(-1) as SetupRequest).vpn_server).toEqual(vpsRequest))
        expect(kept(w)).not.toContain(SECRET)
    })

    it("takes a key with its password, and another SSH port", async () => {
        const w = openStep(checks(vpsReady), { way: "vps", person: "Sara" })
        await w.user.type(await screen.findByLabelText("Password", PASS), "typed-before")
        await w.user.click(card(/^Key$/))
        await w.user.type(await screen.findByLabelText("Private key"), "SAMPLE KEY")
        await w.user.type(screen.getByLabelText("Password of the key"), "phrase-7")
        await w.user.type(screen.getByLabelText("VPS address"), `${VPS_IP}:2222`)
        await w.user.click(button("Check the VPS"))
        await screen.findByText("The address is in Iran")
        expect(w.sent("POST /home-vpn/check")).toEqual([{ ...vpsCheckRequest, ssh_port: 2222, password: "", key: "SAMPLE KEY\n", key_passphrase: "phrase-7" }])
        for (const secret of ["typed-before", "SAMPLE KEY", "phrase-7"]) expect(kept(w)).not.toContain(secret)
    })

    it("keeps nothing of a login that was only typed", async () => {
        const w = openStep(checks(vpsReady), { way: "vps", person: "Sara" })
        await w.user.type(await screen.findByLabelText("Password", PASS), SECRET)
        expect(kept(w)).not.toContain(SECRET)
        w.unmount()
        openWizard({ url: "/setup?step=vpnServer" })
        expect(await screen.findByLabelText("Password", PASS)).toHaveValue("")
    })

    it("says what is missing before it asks", async () => {
        const w = openStep(checks(vpsReady), { way: "vps", person: "Sara" })
        await w.user.click(await screen.findByRole("button", { name: "Check the VPS" }))
        expect(await screen.findByText(/Type an address like/)).toBeInTheDocument()
        await w.user.type(screen.getByLabelText("VPS address"), VPS_IP)
        await w.user.click(button("Check the VPS"))
        expect(await screen.findByText("Type the password.")).toBeInTheDocument()
        expect(w.sent("POST /home-vpn/check")).toEqual([])
    })

    it.each([
        ["foreign", vpsForeign, "VPS address", /isn’t in Iran/],
        ["unreachable", vpsUnreachable, "VPS address", /Nothing answers there on SSH port 22/],
        ["login_failed", vpsLoginFailed, "Password", /didn’t accept this password for root/],
        ["needs_root", vpsNeedsRoot, "User", /Sign in as root/],
    ])("puts %s at the field it is about", async (_, answer, field, said) => {
        const w = openStep(checks(answer), { way: "vps", person: "Sara" })
        await signIn(w)
        const input = screen.getByLabelText(field, PASS)
        await waitFor(() => expect(input).toBeInvalid())
        expect(input).toHaveAccessibleDescription(said)
        expect(button("Next")).toBeDisabled()
        expect(w.sent("POST /home-vpn/check")).toHaveLength(1)
        // What was refused goes away once somebody types.
        await w.user.type(input, "1")
        expect(input).toBeValid()
    })

    it("is closed for an address elsewhere until there is another one", async () => {
        const w = openStep(checks(vpsForeign), { way: "vps", person: "Sara" })
        await signIn(w)
        await waitFor(() => expect(button("Next")).toHaveAccessibleDescription("Needs a VPS in Iran"))
        expect(button("Check the VPS")).toBeDisabled()
        await w.user.type(screen.getByLabelText("VPS address"), "1")
        expect(button("Check the VPS")).toBeEnabled()
    })

    it.each([
        ["host_key_changed", vpsHostKeyChanged, /isn’t the same VPS as before/],
        ["unsupported", vpsUnsupported, /doesn’t work on Alpine Linux 3\.20/],
        ["has_agent", vpsHasAgent, /Another panel uses this VPS/],
        ["has_xray", vpsHasXray, /Xray runs on this VPS already/],
        ["no_space", vpsNoSpace, /too little free space/],
        ["missing_tool", vpsMissingTool, /lacks a program/],
        ["a check that broke off", { ...vpsCheckRunning, state: "done" as const }, /couldn’t be checked/],
    ])("says it for %s", async (_, answer, said) => {
        const w = openStep(checks(answer), { way: "vps", person: "Sara" })
        await signIn(w)
        expect(await screen.findByText(said)).toBeInTheDocument()
        expect(toast.error).toHaveBeenCalled()
        expect(button("Next")).toBeDisabled()
    })

    it("says so when the router doesn't answer", async () => {
        const w = openStep({ ...checks(checkIdle), "POST /home-vpn/check": noAnswer }, { way: "vps", person: "Sara" })
        await signIn(w)
        expect(await screen.findByText("The router didn’t answer. Try again.")).toBeInTheDocument()
        expect(toast.error).toHaveBeenCalledWith("The VPS couldn’t be checked. Try again.")
        expect(password()).toHaveValue(SECRET)
    })

    it("follows a check that ran on through a reload", async () => {
        const w = openStep({ "GET /home-vpn/check": vpsCheckRunning }, { way: "vps", person: "Sara", vps: { ...signedIn.vps!, system: "", port: 0 } })
        await waitFor(() => expect(button("Next")).toHaveAccessibleDescription("Checking the VPS"))
        expect(w.sent("POST /home-vpn/check")).toEqual([])
    })

    it("names the port when something else has 443", async () => {
        const w = openStep(checks(vpsReadyOtherPort), { way: "vps", person: "Sara" })
        await signIn(w)
        expect(await screen.findByText("Phones will use port 8443")).toBeInTheDocument()
        expect(screen.getByText(/nginx uses port 443 there/)).toBeInTheDocument()
    })

    it("asks for the login again after a change", async () => {
        const w = openStep(checks(vpsReady), signedIn)
        await w.user.click(await screen.findByRole("button", { name: "Change VPS in Iran" }))
        expect(await screen.findByLabelText("VPS address")).toHaveValue(VPS_IP)
        expect(button("Next")).toBeDisabled()
        expect(w.sent("DELETE /home-vpn/check")).toHaveLength(1)
    })
})

describe("the review", () => {
    const openReview = (over: Partial<VPNServerAnswer>, answers: Record<string, unknown> = {}) => openWizard({
        url: "/setup?step=wifi", kept: { ...server(over), typed: NO_ANSWERS.typed }, answers,
    })
    async function toReview(w: ReturnType<typeof openWizard>) {
        await page("Name the home Wi-Fi")
        await w.user.clear(screen.getByLabelText("Password"))
        await w.user.type(screen.getByLabelText("Password"), PASSWORD)
        await w.user.click(button("Next"))
        await page(STEP)
        await waitFor(() => expect(button("Next")).toBeEnabled())
        await w.user.click(button("Next"))
        await page(REVIEW)
        return w
    }
    const direct: Partial<VPNServerAnswer> = { way: "public_ip", person: "Sara", checked: "1 2 443" }

    it("has a row for the way in, and changes the address there", async () => {
        const w = await toReview(openReview(direct, { "GET /home-vpn/check": checkModemOpens, "POST /setup/server/domain": { ...domainHere, addresses: [PUBLIC_IP] } }))
        const line = within(row("VPN server"))
        expect(line.getByText("Public IP")).toBeInTheDocument()
        expect(row("VPN server")).toHaveTextContent(`${PUBLIC_IP}, port 443`)
        expect(line.getByText("Sara connects first")).toBeInTheDocument()
        expect(screen.getByText(/The VPN server is set up after that/)).toBeInTheDocument()

        await w.user.click(line.getByRole("button", { name: "Change VPN server" }))
        const dialog = within(await screen.findByRole("dialog", { name: "Which address do phones use?" }))
        await w.user.click(dialog.getByRole("radio", { name: /My own domain/ }))
        expect(dialog.getByRole("button", { name: "Use this domain" })).toBeDisabled()
        await w.user.type(dialog.getByLabelText("Domain"), "home.example.com")
        expect(await dialog.findByText(`Leads to ${PUBLIC_IP}`)).toBeInTheDocument()
        await w.user.click(dialog.getByRole("button", { name: "Use this domain" }))
        await waitFor(() => expect(row("VPN server")).toHaveTextContent("home.example.com"))
        expect((w.sent("POST /network/setup/plan").at(-1) as SetupRequest).vpn_server?.host).toBe("home.example.com")
    })

    it("doesn't take a domain that leads elsewhere, whatever the router thinks of it", async () => {
        // The router asks through its VPN, so its own idea of "here" is another address.
        const w = await toReview(openReview(direct, { "GET /home-vpn/check": checkModemOpens, "POST /setup/server/domain": { ...domainElsewhere, state: "here" } }))
        await w.user.click(button("Change VPN server"))
        const dialog = within(await screen.findByRole("dialog"))
        await w.user.click(dialog.getByRole("radio", { name: /My own domain/ }))
        await w.user.type(dialog.getByLabelText("Domain"), "home.example.com")
        expect(await dialog.findByText(/not to this home/)).toBeInTheDocument()
        expect(dialog.getAllByText(PUBLIC_IP).length).toBeGreaterThan(0)
        expect(dialog.getByRole("button", { name: "Use this domain" })).toBeDisabled()
    })

    it("puts what the router says about it at its own row", async () => {
        await toReview(openReview(direct, { "GET /home-vpn/check": checkModemOpens, "POST /network/setup/plan": { ...planGood, verdicts: [vpnServerVerdicts.badPort] } }))
        expect(await within(row("VPN server")).findByText("Choose a port from 1 to 65535.")).toBeInTheDocument()
        expect(within(row("VPN")).queryByText("Choose a port from 1 to 65535.")).not.toBeInTheDocument()
        expect(button("Apply setup")).toBeDisabled()
    })

    it("asks for the login again when the router lost it", async () => {
        const w = await toReview(openReview(signedIn, { "GET /home-vpn/check": vpsReady, "POST /network/setup/plan": { ...planGood, verdicts: [vpnServerVerdicts.signInAgain] } }))
        expect(await within(row("VPN server")).findByText(/Sign in to the VPS again/)).toBeInTheDocument()
        expect(button("Apply setup")).toHaveAccessibleDescription("Check the VPS first")
        await w.user.click(button("Change VPN server"))
        expect(await screen.findByLabelText("VPS address")).toHaveValue(VPS_IP)
        expect(kept(w)).not.toContain("login-1")
    })

    it("says that Starlink alone turns off the one this router has", async () => {
        const request: SetupRequest = { ...currentSetup, setup: "starlink_only", domestic: null, vpn_server: publicIPRequest }
        openWizard({
            view: routerEasy, url: "/setup?step=review&from=settings",
            answers: { "GET /network/setup/current": request, "POST /network/setup/plan": { ...planGood, verdicts: [vpnServerVerdicts.turnsOff] } },
        })
        await page(REVIEW)
        expect(within(row("VPN server")).getByText("Turned off")).toBeInTheDocument()
    })
})
