import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { focusManager, QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { createMemoryRouter, RouterProvider } from "react-router"
import { ThemeProvider } from "@/components/providers/theme-provider"
import i18n from "@/i18n"
import { ApiError } from "@/lib/api"
import { toast } from "@/lib/toast"
import type { SetupView } from "@/lib/types/setup"
import { useSubscriptionsStore } from "@/store/subscriptions-store"
import { answerApi } from "@/test/answers"
import {
    domainElsewhere, domainHere, firewallUnreadable, firstConnected, firstNothingArrives, firstWaiting, firstWrongCode, SERVER_IP, serverAddress,
    serverEasy, serverNew, serverPlan, serverRunApplying, serverRunDone, serverRunFailed, serverRunIdle,
} from "@/test/fixtures/setup"
import type { Answers } from "../answers"
import ServerSetup from ".."

const KEY = "nasnet-panel.setup.server"
const addressed: Partial<Answers> = { kind: "ip", ip: SERVER_IP, addressDone: true, name: "Sara" }
const applied: Partial<Answers> = { ...addressed, run: "server-7", runPort: 443 }
const finished = { "GET /setup/server/run": serverRunDone }

let router: ReturnType<typeof createMemoryRouter>

function mount(path: string) {
    router = createMemoryRouter([
        { path: "/setup", element: <ServerSetup /> },
        { path: "/dashboard", element: <p>Dashboard page</p> },
        { path: "/subscriptions", element: <p>Subscriptions page</p> },
    ], { initialEntries: [path] })
    render(
        <ThemeProvider>
            <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
                <RouterProvider router={router} />
            </QueryClientProvider>
        </ThemeProvider>,
    )
}

function open(path: string, answers: Record<string, unknown> = {}, stored?: Partial<Answers>, view: SetupView = serverNew) {
    if (stored) localStorage.setItem(KEY, JSON.stringify(stored))
    const api = answerApi(view, answers)
    mount(path)
    return api
}

/** Holds back one kind of answer until it's let go. */
function hold(key: string) {
    const real = globalThis.fetch
    let release = () => {}
    const gate = new Promise<void>((resolve) => { release = resolve })
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
        const answer = real(url, init)
        if (`${init?.method ?? "GET"} ${url.replace(/^.*\/api\/v1/, "")}` === key) await gate
        return answer
    })
    return () => release()
}

const step = () => new URLSearchParams(router.state.location.search).get("step")
const title = (name: string | RegExp) => screen.findByRole("heading", { level: 1, name })
/** The new screen is up and its title has the focus. */
const focused = async (name: string) => {
    const heading = await screen.findByRole("heading", { level: 1, name }, { timeout: 4000 })
    await waitFor(() => expect(heading).toHaveFocus())
}
const press = async (name: string | RegExp) => userEvent.click(await screen.findByRole("button", { name }))
const asPhone = (agent: string) => {
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue(agent)
    vi.spyOn(window, "matchMedia").mockImplementation((media) => ({ matches: true, media, addEventListener() {}, removeEventListener() {} }) as never)
}

beforeEach(() => {
    localStorage.clear()
    vi.stubGlobal("isSecureContext", true)
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} })
    window.scrollTo = vi.fn() as never
    for (const kind of ["success", "error", "info"] as const) vi.spyOn(toast, kind).mockReturnValue(1)
})
afterEach(async () => {
    cleanup()
    await i18n.changeLanguage("en")
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    useSubscriptionsStore.setState(useSubscriptionsStore.getInitialState())
})

describe("the address", () => {
    it("is found by itself, and the next step gets the focus", async () => {
        const api = open("/setup")
        expect(await title("Where will people connect?")).toBeVisible()
        expect(step()).toBe("address")
        expect(await screen.findByText(/found automatically/)).toHaveTextContent(SERVER_IP)

        await userEvent.keyboard("{Tab}")
        await press("Next")
        await focused("Who connects first?")
        await waitFor(() => expect(api.sent("PUT /setup/wizard")).toEqual([
            { wizard: "in_progress", step: "address" }, { wizard: "in_progress", step: "person" },
        ]))
    })

    it("can be answered with the keyboard alone", async () => {
        open("/setup", { "POST /setup/server/domain": domainHere })
        await screen.findByText(/found automatically/)
        screen.getByRole("radio", { name: /This server’s address/ }).focus()
        await userEvent.keyboard("{ArrowDown}")
        expect(screen.getByRole("radio", { name: /My own domain/ })).toBeChecked()
        await userEvent.tab()
        expect(screen.getByRole("textbox", { name: "Domain" })).toHaveFocus()
        await userEvent.keyboard("vpn.example.com{Enter}")
        await focused("Who connects first?")
        await userEvent.tab()
        await userEvent.keyboard("Sara{Enter}")
        await focused("Check it, then apply")
    })

    it("is asked for when it isn't found, with the error at its field", async () => {
        open("/setup", { "GET /setup/server/address": { ...serverAddress, ip: "" } })
        const field = await screen.findByRole("textbox", { name: "Public IPv4 address" })
        await press("Next")
        expect(field).toHaveFocus()
        expect(field).toBeInvalid()
        expect(field).toHaveAccessibleDescription("Type the address first.")

        await userEvent.type(field, "203.0.113{Enter}")
        expect(field).toHaveAccessibleDescription(/isn’t an IPv4 address/)
        expect(step()).toBe("address")
        await userEvent.type(field, ".99{Enter}")
        await title("Who connects first?")
        expect(JSON.parse(localStorage.getItem(KEY)!)).toMatchObject({ kind: "ip", ip: "203.0.113.99" })
    })

    it("can still be typed when looking for it fails", async () => {
        open("/setup", { "GET /setup/server/address": new ApiError("boom", undefined, 500) })
        expect(await screen.findByRole("textbox", { name: "Public IPv4 address" })).toBeVisible()
        expect(screen.getByText("Couldn’t look for it, so type it below.")).toBeVisible()
        expect(screen.getByRole("button", { name: "Try again" })).toBeEnabled()
    })
})

describe("a domain", () => {
    const DOMAIN = "POST /setup/server/domain"

    it("is checked after a pause, and only the last answer counts", async () => {
        const api = open("/setup", { [DOMAIN]: (body: unknown) => ((body as { domain: string }).domain === "vpn.example.com" ? domainHere : { ...domainElsewhere, domain: "vpn.example.co" }) })
        await userEvent.click(await screen.findByRole("radio", { name: /My own domain/ }))
        const field = screen.getByRole("textbox", { name: "Domain" })
        await userEvent.type(field, "https://vpn.example.co")
        await waitFor(() => expect(api.sent(DOMAIN)).toEqual([{ domain: "vpn.example.co" }]))
        const letGo = hold(DOMAIN)
        await userEvent.type(field, "m")
        expect(screen.queryByText(/198\.51\.100\.7/)).not.toBeInTheDocument()
        expect(await screen.findByText("Checking where it points")).toBeVisible()
        await waitFor(() => expect(api.sent(DOMAIN)).toHaveLength(2))
        letGo()
        expect(await screen.findByText("Points to this server")).toBeVisible()
        expect(api.sent(DOMAIN)[1]).toEqual({ domain: "vpn.example.com" })
    })

    it("goes on by itself when Next was pressed before the check was through", async () => {
        open("/setup?step=address", { [DOMAIN]: domainHere }, { kind: "domain", domain: "" })
        await userEvent.type(await screen.findByRole("textbox", { name: "Domain" }), "vpn.example.com{Enter}")
        await title("Who connects first?")
    })

    it("that leads elsewhere shows the record to change, and comes back once it's right", async () => {
        const writeText = vi.fn(async () => {})
        let answer: unknown = domainElsewhere
        open("/setup?step=address", { [DOMAIN]: () => answer }, { kind: "domain", domain: "vpn.example.com" })
        const user = userEvent.setup()
        vi.spyOn(navigator.clipboard, "writeText").mockImplementation(writeText)
        const field = await screen.findByRole("textbox", { name: "Domain" })
        await waitFor(() => expect(field).toHaveAccessibleDescription("Points to 198.51.100.7, not to this server."))
        await user.click(screen.getByRole("button", { name: "Next" }))

        await focused("This domain leads somewhere else")
        expect(step()).toBe("domain")
        expect(screen.getByText("Value now").nextSibling).toHaveTextContent("198.51.100.7")
        expect(screen.getByText("Change it to").nextSibling).toHaveTextContent(SERVER_IP)
        await user.click(screen.getByRole("button", { name: `Copy ${SERVER_IP}` }))
        await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Copied"))
        expect(writeText).toHaveBeenCalledWith(SERVER_IP)

        answer = domainHere
        await user.click(screen.getByRole("button", { name: "Check again" }))
        await title("Where will people connect?")
        expect(await screen.findByText("Points to this server")).toBeVisible()
    })

    it("can be given up for the server's own address", async () => {
        open("/setup?step=domain", { [DOMAIN]: domainElsewhere }, { kind: "domain", domain: "vpn.example.com" })
        await press(`Use ${SERVER_IP}`)
        await title("Where will people connect?")
        expect(screen.getByRole("radio", { name: /This server’s address/ })).toBeChecked()
    })

    it("can be checked again when the check failed", async () => {
        let answer: unknown = new ApiError("boom", undefined, 500)
        open("/setup?step=address", { [DOMAIN]: () => answer }, { kind: "domain", domain: "vpn.example.com" })
        const field = await screen.findByRole("textbox", { name: "Domain" })
        await waitFor(() => expect(field).toHaveAccessibleDescription("Couldn’t check the domain."))
        answer = domainHere
        await press("Check again")
        expect(await screen.findByText("Points to this server")).toBeVisible()
    })
})

describe("the first person", () => {
    it("needs no name", async () => {
        open("/setup?step=person", {}, { ...addressed, name: "" })
        await press("Next")
        await title("Check it, then apply")
        expect(screen.getByRole("button", { name: "Change: First person" }).closest("div")).toHaveTextContent("My phoneNo limits")
    })

    it("can get a limit and an end date, which survive a reload and going back", async () => {
        open("/setup?step=person", {}, addressed)
        await press("Change: Limits")
        const dialog = await screen.findByRole("dialog", { name: "Limits" })
        const data = within(dialog).getByRole("textbox", { name: /Data limit/ })
        await userEvent.type(data, "-5{Enter}")
        expect(data).toHaveFocus()
        expect(data).toHaveAccessibleDescription(/number above 0/)
        await userEvent.clear(data)
        await userEvent.type(data, "50")
        await userEvent.type(within(dialog).getByRole("textbox", { name: /End date/ }), "30{Enter}")
        await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument())
        expect(screen.getByText(/50 GB, until/)).toBeVisible()

        cleanup()
        mount("/setup?step=person")
        expect(await screen.findByText(/50 GB, until/)).toBeVisible()
        expect(screen.getByRole("textbox", { name: "Name" })).toHaveValue("Sara")
        await press("Next")
        await title("Check it, then apply")
        await router.navigate(-1)
        await title("Who connects first?")
        expect(screen.getByRole("textbox", { name: "Name" })).toHaveValue("Sara")
    })
})

describe("the review", () => {
    it("offers Hysteria2 only with a domain, and checks again after a change", async () => {
        const api = open("/setup?step=review", {}, addressed)
        await screen.findByText("Port 443, chosen for you")
        await press("Change: Connection")
        const dialog = await screen.findByRole("dialog", { name: "Connection type" })
        expect(within(dialog).getByRole("radio", { name: /Hysteria2/ })).toBeDisabled()
        await userEvent.click(within(dialog).getByRole("radio", { name: /WireGuard/ }))
        await userEvent.click(within(dialog).getByRole("button", { name: "Use this type" }))
        await waitFor(() => expect(api.sent("POST /setup/server/plan").at(-1)).toMatchObject({ connection: { type: "wireguard", port: 0 } }))
    })

    it("lets Hysteria2 be picked with a domain", async () => {
        open("/setup?step=review", {}, { ...addressed, kind: "domain", domain: "vpn.example.com" })
        await press("Change: Connection")
        expect(within(await screen.findByRole("dialog")).getByRole("radio", { name: /Hysteria2/ })).toBeEnabled()
    })

    it("says what is wrong at the thing itself and doesn't apply it", async () => {
        const verdicts = [{ rule: "port_80", level: "reject", field: "address.value", message: "Port 80 is used by nginx." }]
        const api = open("/setup?step=review", { "POST /setup/server/plan": { ...serverPlan, verdicts } }, addressed)
        const problem = await screen.findByText("Port 80 is used by nginx.")
        expect(problem.closest("dd")).toHaveTextContent(SERVER_IP)
        expect(screen.getByRole("button", { name: "Apply setup" })).toBeDisabled()
        await press("Check again")
        await waitFor(() => expect(api.sent("POST /setup/server/plan")).toHaveLength(2))
        expect(api.sent("POST /setup/server/apply")).toEqual([])
    })

    it.each([
        ["en", /^The panel couldn’t read this server’s firewall/, "Copy the command", "Apply setup"],
        ["fa", /^پنل نتوانست فایروال این سرور را بخواند/, "کپی دستور", "اعمال تنظیمات"],
    ])("gives the command for a firewall it can't read (%s)", async (lng, text, copy, go) => {
        await act(async () => void (await i18n.changeLanguage(lng)))
        userEvent.setup() // brings a clipboard
        const writeText = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue()
        open("/setup?step=review", { "POST /setup/server/plan": { ...serverPlan, verdicts: [firewallUnreadable] } }, addressed)
        expect(await screen.findByText(text)).toBeVisible()
        const command = screen.getByRole("code")
        expect(command).toHaveTextContent("sudo ufw allow 443/tcp")
        expect(command).toHaveAttribute("dir", "ltr")
        await press(copy)
        expect(writeText).toHaveBeenCalledWith("sudo ufw allow 443/tcp")
        expect(screen.getByRole("button", { name: go })).toBeEnabled()
    })

    it("doesn't say it opened a port in a firewall it can't read", async () => {
        let run: unknown = serverRunIdle
        const done = { ...serverRunApplying, steps: serverRunApplying.steps.map((s) => ({ ...s, state: "ok" as const })) }
        open("/setup?step=review", {
            "POST /setup/server/plan": { ...serverPlan, verdicts: [firewallUnreadable] },
            "GET /setup/server/run": () => run, "POST /setup/server/apply": () => (run = done),
        }, addressed)
        await screen.findByRole("code")
        await press("Apply setup")
        await title("Applying setup")
        expect(await screen.findByText("Port 443 is free")).toBeVisible()
        expect(screen.queryByText("Port 443 opened")).not.toBeInTheDocument()
    })

    it("can apply although the check failed", async () => {
        const api = open("/setup?step=review", { "POST /setup/server/plan": new ApiError("boom", undefined, 500) }, addressed)
        expect(await screen.findByRole("alert")).toHaveTextContent("Couldn’t check this server")
        await press("Apply setup")
        await waitFor(() => expect(api.sent("POST /setup/server/apply")).toHaveLength(1))
    })

    it("applies once, however often it's pressed", async () => {
        let run: unknown = serverRunIdle
        const api = open("/setup?step=review", { "GET /setup/server/run": () => run, "POST /setup/server/apply": () => (run = serverRunApplying) }, addressed)
        await screen.findByText("Port 443, chosen for you")
        const letGo = hold("POST /setup/server/apply")
        await userEvent.dblClick(screen.getByRole("button", { name: "Apply setup" }))
        expect(screen.getByRole("button", { name: "Back" })).toBeDisabled()
        letGo()
        await focused("Applying setup")
        expect(api.sent("POST /setup/server/apply")).toEqual([
            { address: { kind: "ip", value: SERVER_IP }, person: { name: "Sara", data_limit_bytes: 0, days: 0 }, connection: { type: "vless_reality", port: 443 } },
        ])
    })

    it("follows a setup that started although its answer got lost", async () => {
        let run: unknown = serverRunIdle
        open("/setup?step=review", {
            "GET /setup/server/run": () => run,
            "POST /setup/server/apply": () => { run = serverRunApplying; return new ApiError("timeout", undefined, 504) },
        }, addressed)
        await screen.findByText("Port 443, chosen for you")
        await press("Apply setup")
        await title("Applying setup")
        expect(toast.error).not.toHaveBeenCalled()
    })

    it("says why it was refused although the check was fine, until the next check", async () => {
        const verdicts = [{ rule: "port_80", level: "reject", field: "address.value", message: "Port 80 is used by nginx." }]
        open("/setup?step=review", { "POST /setup/server/apply": new ApiError("some answers need to change first", undefined, 400, { verdicts }) }, addressed)
        await screen.findByText("Port 443, chosen for you")
        await press("Apply setup")
        expect((await screen.findByText("Port 80 is used by nginx.")).closest("dd")).toHaveTextContent(SERVER_IP)
        expect(screen.getByRole("button", { name: "Apply setup" })).toBeDisabled()
        await press("Check again")
        await waitFor(() => expect(screen.queryByText("Port 80 is used by nginx.")).not.toBeInTheDocument())
        expect(screen.getByRole("button", { name: "Apply setup" })).toBeEnabled()
    })

    it("stays with the answers when the setup is refused", async () => {
        open("/setup?step=review", { "POST /setup/server/apply": new ApiError("busy", undefined, 409) }, addressed)
        await screen.findByText("Port 443, chosen for you")
        await press("Apply setup")
        await waitFor(() => expect(toast.error).toHaveBeenCalledWith("The setup didn’t start", { description: "busy" }))
        expect(step()).toBe("review")
        expect(screen.getByRole("button", { name: "Apply setup" })).toBeEnabled()
    })
})

describe("applying", () => {
    it("says how far it is and moves on to the code", async () => {
        let run: unknown = serverRunApplying
        open("/setup?step=apply", { "GET /setup/server/run": () => run }, applied)
        await title("Applying setup")
        const rows = screen.getAllByRole("listitem").map((row) => row.textContent)
        expect(rows).toEqual(expect.arrayContaining([expect.stringContaining("Keys made"), expect.stringContaining("Sara added"), expect.stringContaining("Opening port 443")]))
        expect(screen.getAllByRole("status")[0]).toHaveTextContent("Opening port 443")

        run = serverRunDone
        await focused("Scan this to connect Sara")
        expect(toast.success).toHaveBeenCalledWith("Setup applied")
    })

    it("names the program that holds the port and takes the free one", async () => {
        const api = open("/setup?step=apply", { "GET /setup/server/run": serverRunFailed }, applied)
        await title("Nothing was changed")
        expect(screen.getByText("Port 443 is already used by another program on this server: nginx.")).toBeVisible()
        await press("Use port 8444 instead")
        await waitFor(() => expect(api.sent("POST /setup/server/apply")).toMatchObject([{ connection: { port: 8444 } }]))
    })

    it("tries the same port again once the program is stopped", async () => {
        const api = open("/setup?step=apply", { "GET /setup/server/run": serverRunFailed }, applied)
        await press("Try again")
        await waitFor(() => expect(api.sent("POST /setup/server/apply")).toMatchObject([{ connection: { port: 443 } }]))
    })

    it("keeps the answers when they have to change", async () => {
        open("/setup?step=apply", { "GET /setup/server/run": serverRunFailed }, applied)
        await press("Change answers")
        await title("Check it, then apply")
        expect(screen.getByRole("button", { name: "Change: First person" }).closest("div")).toHaveTextContent("Sara")
    })

    it("offers to apply again when the panel restarted halfway", async () => {
        const api = open("/setup?step=apply", { "GET /setup/server/run": serverRunIdle }, applied)
        await title("The setup stopped halfway")
        await press("Apply setup")
        await waitFor(() => expect(api.sent("POST /setup/server/apply")).toHaveLength(1))
    })
})

describe("the code", () => {
    const FIRST = "GET /setup/server/first"

    it("is the real link, and connected comes by itself", async () => {
        let first: unknown = firstWaiting
        open("/setup?step=scan", { ...finished, [FIRST]: () => first }, applied, serverEasy)
        const user = userEvent.setup()
        const writeText = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue()
        await title("Scan this to connect Sara")
        expect(screen.getByRole("img", { name: "Sara’s QR code" })).toBeVisible()
        expect(screen.getByText("Android").nextSibling).toHaveTextContent("v2rayNG")
        await user.click(screen.getByRole("button", { name: "Copy link" }))
        await waitFor(() => expect(writeText).toHaveBeenCalledWith(serverRunDone.result!.link))
        await waitFor(() => expect(screen.getByRole("button", { name: "Copy link" }).querySelector(".lucide-check")).toBeInTheDocument())

        first = firstConnected
        await focused("Sara is connected")
        expect(step()).toBe("connected")
        // The code isn't one step back any more.
        await user.click(screen.getByRole("button", { name: /Add another person/ }))
        await screen.findByText("Subscriptions page")
        expect(useSubscriptionsStore.getState().createManualDialog.open).toBe(true)
        expect(localStorage.getItem(KEY)).toBeNull()
    })

    it.each([
        ["nothing arrives", firstNothingArrives, /Nothing reached port 443 in 2 minutes/, true, false],
        ["the code is wrong", firstWrongCode, /nobody got in/, false, true],
        ["it can't tell", { ...firstNothingArrives, packets: -1 }, /can’t see what reaches port 443/, true, true],
    ])("gives up after two minutes and says why when %s", async (_, first, lead, firewall, code) => {
        open("/setup?step=scan", { ...finished, [FIRST]: first }, applied, serverEasy)
        expect(await title("Sara hasn’t connected")).toBeVisible()
        expect(step()).toBe("no-connection")
        expect(screen.getByText(lead)).toBeVisible()
        expect(!!screen.queryByText("Allow this in your provider’s control panel")).toBe(firewall)
        expect(!!screen.queryByText("Scan the code once more")).toBe(code)
    })

    it.each([["scan", firstWaiting], ["no-connection", firstNothingArrives]])("says on %s what couldn't be tested", async (at, first) => {
        const warning = "The connection is ready, but www.example.com doesn't answer this server right now. Phones can only connect while that site answers."
        const run = { ...serverRunDone, result: { ...serverRunDone.result!, warning } }
        open(`/setup?step=${at}`, { ...finished, "GET /setup/server/run": run, [FIRST]: first }, applied, serverEasy)
        expect(await screen.findByText(warning)).toBeVisible()
    })

    it("has the command to copy next to the code when the port is still closed", async () => {
        const warning = "ufw on this server couldn't be read, so the panel can't open the port. Open it by hand: sudo ufw allow 443/tcp"
        const run = { ...serverRunDone, result: { ...serverRunDone.result!, warning } }
        open("/setup?step=scan", { ...finished, "GET /setup/server/run": run, [FIRST]: firstWaiting }, applied, serverEasy)
        expect(await screen.findByText(/^The panel couldn’t read this server’s firewall/)).toBeVisible()
        expect(screen.getByRole("code")).toHaveTextContent(/^sudo ufw allow 443\/tcp$/)
        expect(screen.getByRole("button", { name: "Copy the command" })).toBeVisible()
    })

    it("shows the code again and gives it two more minutes", async () => {
        const api = open("/setup?step=no-connection", { ...finished, [FIRST]: firstNothingArrives }, applied, serverEasy)
        await press("Show the code")
        await title("Scan this to connect Sara")
        const asked = api.sent(FIRST).length
        await waitFor(() => expect(api.sent(FIRST).length).toBeGreaterThan(asked), { timeout: 4000 })
        expect(step()).toBe("scan")
    })

    it("says so when nothing changed, or when it can't look", async () => {
        let first: unknown = firstNothingArrives
        open("/setup?step=no-connection", { ...finished, [FIRST]: () => first }, applied, serverEasy)
        await press("Check again")
        await waitFor(() => expect(toast.info).toHaveBeenCalledWith("Still no connection"))
        first = new ApiError("boom", undefined, 500)
        await press("Check again")
        await waitFor(() => expect(toast.error).toHaveBeenCalledWith("The panel doesn’t answer right now. Trying again."))
    })

    it("can try another type of connection from there", async () => {
        open("/setup?step=no-connection", { ...finished, [FIRST]: firstNothingArrives }, applied, serverEasy)
        await press("Try another connection type")
        expect(await screen.findByRole("dialog", { name: "Connection type" })).toBeVisible()
        expect(step()).toBe("review")
    })

    it("can wait", async () => {
        open("/setup?step=scan", { ...finished, [FIRST]: firstWaiting }, applied, serverEasy)
        await press("I’ll do this later")
        await screen.findByText("Dashboard page")
        expect(toast.success).toHaveBeenCalledWith("Setup is done", expect.anything())
    })

    it("opens in the app on the phone itself", async () => {
        asPhone("Mozilla/5.0 (Linux; Android 14; Pixel 8)")
        open("/setup?step=scan", { ...finished, [FIRST]: firstWaiting }, applied, serverEasy)
        await title("Connect this phone")
        expect(screen.getByRole("link", { name: "Open in v2rayNG" })).toHaveAttribute("href", expect.stringMatching(/^v2rayng:\/\/install-config\?url=vless%3A%2F%2F/))
        expect(screen.getByRole("link", { name: "Get the app" })).toHaveAttribute("href", expect.stringContaining("v2rayNG"))
        expect(screen.queryByRole("button", { name: "Share" })).not.toBeInTheDocument()
        expect(screen.getByRole("button", { name: "Copy link" })).toBeEnabled()
    })

    it("waits for the first site, but not in a hidden tab", async () => {
        vi.useFakeTimers({ shouldAdvanceTime: true })
        try {
            let first = { ...firstConnected, bytes: 0 }
            const api = open("/setup?step=connected", { ...finished, [FIRST]: () => first }, applied, serverEasy)
            await screen.findByText("Waiting for the first site")
            const asked = () => api.sent(FIRST).length
            focusManager.setFocused(false)
            const before = asked()
            await act(() => vi.advanceTimersByTimeAsync(10_000))
            expect(asked()).toBe(before)

            first = firstConnected
            focusManager.setFocused(true)
            await waitFor(() => expect(screen.queryByText("Waiting for the first site")).not.toBeInTheDocument())
            const last = asked()
            await act(() => vi.advanceTimersByTimeAsync(10_000))
            expect(asked()).toBe(last)
        } finally {
            focusManager.setFocused(undefined)
            vi.useRealTimers()
        }
    })
})

it("keeps one drawing on the page from step to step", async () => {
    let run: unknown = serverRunIdle
    open("/setup?step=address", { "GET /setup/server/run": () => run, "POST /setup/server/apply": () => (run = serverRunApplying) })
    await screen.findByText(/found automatically/)
    const drawing = screen.getByRole("img", { name: /Nobody is added yet/ })
    await press("Next")
    await focused("Who connects first?")
    expect(screen.getByRole("img", { name: /My phone is added below/ })).toBe(drawing)
    await press("Next")
    await screen.findByText("Port 443, chosen for you")
    await press("Apply setup")
    await focused("Applying setup")
    const keys = screen.getByText("Keys made").closest("li")
    run = serverRunFailed
    await focused("Nothing was changed")
    expect(screen.getByRole("img", { name: /used by nginx/ })).toBe(drawing)
    expect(screen.getByText("Keys made").closest("li")).toBe(keys)
})

describe("skipping", () => {
    it("ends the setup and keeps nothing half done", async () => {
        const api = open("/setup?step=person", {}, addressed)
        await press("Skip setup")
        await screen.findByText("Dashboard page")
        expect(api.sent("PUT /setup/wizard").at(-1)).toEqual({ wizard: "skipped" })
    })

    it("stays when that fails", async () => {
        open("/setup?step=person", { "PUT /setup/wizard": new ApiError("boom", undefined, 500) }, addressed)
        await press("Skip setup")
        await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Couldn’t skip the setup"))
        expect(step()).toBe("person")
    })
})
