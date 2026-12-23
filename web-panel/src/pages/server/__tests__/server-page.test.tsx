import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { focusManager, QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { createMemoryRouter, RouterProvider } from "react-router"
import { fakeMotion, ghosts } from "@/components/motion/__tests__/fake"
import { ThemeProvider } from "@/components/providers/theme-provider"
import { ConfirmDialogProvider } from "@/components/ui/confirm-dialog"
import { ApiError } from "@/lib/api"
import { toast } from "@/lib/toast"
import type { Inbound, Node } from "@/lib/types"
import type { CoreInbound } from "@/lib/types/cores"
import { answerApi } from "@/test/answers"
import { domainElsewhere, domainHere, portDenied, portOpened, portUnreadable, SERVER_IP, serverAddress, serverEasy, serverOverviewBusy } from "@/test/fixtures/setup"
import ServerPage from ".."
import { buildConnection, TEMPLATES } from "../connections"

vi.mock("@/components/node/dep-install-dialog", () => ({
    DepInstallDialog: ({ cores, onComplete }: { cores: string[]; onComplete: () => void }) => <button onClick={onComplete}>Finish installing {cores.join()}</button>,
}))

const LINK = "tg://proxy?server=vpn.example.com&port=8444&secret=ee00000000000000000000000000000000"
const node = { id: 1, name: "This server", ip: "127.0.0.1", connect_mode: "local", is_active: true, is_online: true } as Node
const reality = { id: 1, node_id: 1, tag: "a", protocol: "vless", security: "reality", network: "tcp", port: 443, remark: "" } as Inbound
const wireguard = { ...reality, id: 2, tag: "b", protocol: "wireguard", security: "none", port: 51820 } as Inbound
const proxy = { id: 9, node_id: 1, protocol: "mtproto", listen: "0.0.0.0", port: 8444, egress_mode: "direct", settings: { tls_domain: "example.com" }, remark: "", is_disabled: false, created_at: "", updated_at: "" } satisfies CoreInbound
const account = (id: number, inbound_id: number) => ({ id, inbound_id, last_activity_at: new Date().toISOString() })
const certificate = { id: 3, domain: "vpn.example.com", expires_at: "2099-03-18T10:00:00Z" }

const ADD = "POST /nodes/1/inbounds"
const GIVE = "POST /admin/subscriptions/bulk-inbounds"
const PEOPLE = "GET /admin/subscriptions"
const PORT = "POST /setup/server/open-port"
const CERT = "POST /setup/server/certificate"
const OLD_CERT = "POST /sni/acme/http01"

const working: Record<string, unknown> = {
    "GET /nodes": [node],
    "GET /nodes/1/inbounds": [reality, wireguard],
    "GET /admin/accounts/nodes/1": [account(1, 1), account(2, 1), account(3, 2)],
    "GET /setup/server/address": { ...serverAddress, saved: "vpn.example.com", saved_kind: "domain" },
    "GET /sni": [certificate],
    "GET /cores/nodes/1/inbounds": { inbounds: [proxy] },
    "GET /cores/nodes/1/protocols": { protocols: [{ protocol: "mtproto", enabled: true, inbound_count: 1 }] },
    "GET /cores/nodes/1/deps": { reports: [{ core_type: "mtproto", ready: true, deps: [] }] },
    "GET /cores/inbounds/9/status": { running: true, version: "", live_sessions: 0, distinct_devices: 0, detail: "" },
    "GET /cores/inbounds/9/users": { users: [{ id: 4, subscription_id: 12, enabled: true }, { id: 5, enabled: true }] },
    "GET /cores/users/5/config": { protocol: "mtproto", kind: "link", content: LINK },
    [ADD]: { ...reality, id: 30 },
    [PEOPLE]: [{ id: 7 }, { id: 8 }],
    [GIVE]: { subscriptions_affected: 2, accounts_added: 2, accounts_marked_for_removal: 0, skipped: 0 },
}

function open(answers: Record<string, unknown> = {}) {
    const api = answerApi(serverEasy, { ...working, ...answers })
    const router = createMemoryRouter([{ path: "/server", element: <ServerPage /> }, { path: "*", element: <p>Another page</p> }], { initialEntries: ["/server"] })
    render(
        <ThemeProvider>
            <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
                <ConfirmDialogProvider><RouterProvider router={router} /></ConfirmDialogProvider>
            </QueryClientProvider>
        </ThemeProvider>,
    )
    return { api, router }
}

const press = async (name: string | RegExp) => userEvent.click(await screen.findByRole("button", { name }))
const fact = async (label: string) => (await screen.findByText(label, { selector: "dt" })).parentElement!
const card = (name: string) => screen.findByRole("region", { name })
const row = async (name: string) => (await screen.findByRole("switch", { name })).closest("li")!

beforeEach(() => {
    localStorage.clear()
    vi.stubGlobal("isSecureContext", true)
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} })
    for (const kind of ["success", "error", "warning"] as const) vi.spyOn(toast, kind).mockReturnValue(1)
})
afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
})

describe("the server", () => {
    it("shows how it is doing", async () => {
        open()
        expect(await screen.findByText("Running for 19 days.")).toBeVisible()
        expect(screen.getByRole("heading", { name: "This server is working" })).toBeVisible()
        expect(await fact("Address")).toHaveTextContent("vpn.example.comCertificate good until March 18, 2099")
        expect(await fact("People")).toHaveTextContent("12 of 31 online now")
        expect(await fact("Load")).toHaveTextContent("LightProcessor 14%, memory 38%, disk 22%")
        expect(await row("VLESS with REALITY")).toHaveTextContent("2 online")
        expect(await row("WireGuard")).toHaveTextContent("1 online")
        expect(screen.getByRole("img", { name: /VLESS with REALITY, WireGuard, and Telegram proxy/ })).toBeVisible()
    })

    it("says what is too much", async () => {
        open({ "GET /setup/server/overview": serverOverviewBusy })
        expect(await screen.findByRole("heading", { name: "This server is busy" })).toBeVisible()
        expect(screen.getByText("The processor is at 93%. People may notice it.")).toBeVisible()
    })

    it("never shows an empty address", async () => {
        open({ "GET /setup/server/address": { ...serverAddress, ip: "" } })
        await waitFor(async () => expect(await fact("Address")).toHaveTextContent("Not found yet"))
    })

    it("keeps what it can read when the rest fails", async () => {
        const boom = new ApiError("boom", undefined, 500)
        open({ "GET /setup/server/overview": boom, "GET /nodes/1/inbounds": boom, "GET /cores/nodes/1/inbounds": boom })
        expect(await screen.findByText(/connections can’t be read now/)).toBeVisible()
        expect(await screen.findByText(/proxy can’t be read now/)).toBeVisible()
        await waitFor(async () => expect(await fact("People")).toHaveTextContent("Can’t be read now"))
        expect(screen.getAllByRole("button", { name: "Try again" })).toHaveLength(3)
    })

    it("restarts only after a yes, and says what it costs", async () => {
        const { api } = open()
        await screen.findByText("Running for 19 days.")
        await press("Restart")
        const dialog = await screen.findByRole("dialog", { name: "Restart the VPN?" })
        expect(dialog).toHaveTextContent("12 people are connected.")
        expect(api.sent("POST /nodes/1/agent/restart")).toEqual([])
        await userEvent.click(within(dialog).getByRole("button", { name: "Restart" }))
        await waitFor(() => expect(toast.success).toHaveBeenCalledWith("The VPN restarted"))
        expect(api.sent("POST /nodes/1/agent/restart")).toHaveLength(1)
    })

    it("can be started when it was stopped", async () => {
        const { api } = open({ "GET /nodes": [{ ...node, xray_stopped: true }] })
        await screen.findByRole("heading", { name: "The VPN is stopped" })
        await press("Start")
        await waitFor(() => expect(api.sent("POST /nodes/1/agent/start")).toHaveLength(1))
    })

    it("changes its address, and follows its own one by itself", async () => {
        const { api } = open()
        await press("Change: Address")
        const dialog = await screen.findByRole("dialog", { name: "Address" })
        await userEvent.click(within(dialog).getByRole("radio", { name: /This server’s address/ }))
        await userEvent.click(within(dialog).getByRole("button", { name: "Use this address" }))
        await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument())
        expect(api.sent("PUT /settings")).toEqual([[{ key: "public_address", value: "" }]])
        expect(toast.success).toHaveBeenCalledWith("Address changed", expect.anything())
    })

    it("keeps the dialog open when the address isn't saved", async () => {
        open({ "PUT /settings": new ApiError("boom", undefined, 500), "GET /setup/server/address": { ...serverAddress, ip: "" } })
        await waitFor(async () => expect(await fact("Address")).toHaveTextContent("Not found yet"))
        await press("Change: Address")
        await userEvent.type(await screen.findByRole("textbox", { name: "Public IPv4 address" }), `${SERVER_IP}{Enter}`)
        await waitFor(() => expect(toast.error).toHaveBeenCalledWith("The address wasn’t changed", { description: "boom" }))
        expect(screen.getByRole("dialog")).toBeVisible()
    })
})

describe("connections", () => {
    it("asks before it disconnects people", async () => {
        const { api } = open()
        await waitFor(async () => expect(await row("VLESS with REALITY")).toHaveTextContent("2 online"))
        await userEvent.click(screen.getByRole("switch", { name: "VLESS with REALITY" }))
        const dialog = await screen.findByRole("dialog", { name: "Turn off VLESS with REALITY?" })
        expect(dialog).toHaveTextContent("2 people are on it now")
        await userEvent.click(within(dialog).getByRole("button", { name: "Turn off" }))
        await waitFor(() => expect(toast.success).toHaveBeenCalledWith("VLESS with REALITY is off"))
        expect(api.sent("POST /inbounds/1/toggle")).toHaveLength(1)
    })

    it("turns an empty one on at once", async () => {
        const { api } = open({ "GET /nodes/1/inbounds": [{ ...wireguard, is_disabled: true }] })
        const toggle = await screen.findByRole("switch", { name: "WireGuard" })
        expect(toggle).not.toBeChecked()
        await userEvent.click(toggle)
        await waitFor(() => expect(api.sent("POST /inbounds/2/toggle")).toHaveLength(1))
        expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
    })

    it("leads to the setup while there is none", async () => {
        open({ "GET /nodes/1/inbounds": [] })
        expect(await screen.findByRole("link", { name: "Set up this server" })).toHaveAttribute("href", "/setup")
    })
})

describe("templates", () => {
    it("adds one with everything filled in and gives it to everybody", async () => {
        const { api } = open()
        await press("Add Shadowsocks 2022")
        const dialog = await screen.findByRole("dialog", { name: "Add Shadowsocks 2022" })
        expect(dialog).toHaveTextContent("8388TCP and UDP")
        expect(dialog).not.toHaveTextContent(/firewall/i)
        await userEvent.dblClick(within(dialog).getByRole("button", { name: "Add" }))
        await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Shadowsocks 2022 added", { description: "2 people have it now." }))
        expect(api.sent(ADD)).toEqual([expect.objectContaining({ protocol: "shadowsocks", port: 8388, remark: "Shadowsocks 2022" })])
        expect(api.sent(GIVE)).toEqual([{ subscription_ids: [7, 8], add_inbound_ids: [30], remove_inbound_ids: [] }])
        expect(api.sent(PORT)).toEqual([{ inbound_id: 30 }])
        await waitFor(() => expect(screen.getByRole("heading", { name: "Connections" })).toHaveFocus())
    })

    it("can keep it from people", async () => {
        const { api } = open()
        await press("Add Shadowsocks 2022")
        await userEvent.click(await screen.findByRole("checkbox", { name: /Give it to everyone/ }))
        await press("Add")
        await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Shadowsocks 2022 added", undefined))
        expect(api.sent(GIVE)).toEqual([])
    })

    it("says so when some people didn't get it", async () => {
        open({ [GIVE]: { accounts_added: 1 } })
        await press("Add Shadowsocks 2022")
        await press("Add")
        await waitFor(() => expect(toast.warning).toHaveBeenCalledWith("Shadowsocks 2022 added", { description: expect.stringContaining("1 person didn’t get it") }))
    })

    it("offers the next port when one is taken", async () => {
        const { api } = open({ [ADD]: (body: unknown) => ((body as Inbound).port === 8388 ? new ApiError("port 8388 is used by nginx", undefined, 400) : { ...reality, id: 30 }) })
        await press("Add Shadowsocks 2022")
        await press("Add")
        expect(await screen.findByRole("alert")).toHaveTextContent("port 8388 is used by nginx")
        await press("Try port 8389")
        await waitFor(() => expect(toast.success).toHaveBeenCalled())
        expect(api.sent(ADD)).toMatchObject([{ port: 8388 }, { port: 8389 }])
    })

    it("needs a domain for some of them", async () => {
        open({ "GET /setup/server/address": serverAddress })
        expect(await screen.findByRole("button", { name: "Add Shadowsocks 2022" })).toBeEnabled()
        const button = screen.getByRole("button", { name: "Add Hysteria2" })
        expect(button).toBeDisabled()
        expect(button).toHaveAccessibleDescription(/Needs a domain/)
    })

    it("makes the certificate the old way on an older panel, and adds nothing without it", async () => {
        let made: unknown = new ApiError("port 80 is in use", undefined, 500)
        const { api } = open({ "GET /sni": [], [CERT]: () => new Response("<!doctype html>"), [OLD_CERT]: () => made })
        await waitFor(() => expect(screen.getByRole("button", { name: "Add Trojan with TLS" })).toBeEnabled())
        await press("Add Trojan with TLS")
        await press("Add")
        expect(await screen.findByRole("alert")).toHaveTextContent("The certificate wasn’t made")
        expect(api.sent(ADD)).toEqual([])
        made = certificate
        await press("Add")
        await waitFor(() => expect(api.sent(ADD)).toMatchObject([{ port: 2053, tls_settings: { certificates: [{ sniId: 3 }] } }]))
    })
})

describe("a certificate", () => {
    const made = { certificate_id: 4, expires_at: "2099-03-18T00:00:00Z" }
    const refused = (key: string) => new ApiError("Port 80 is closed.", undefined, 400, { key, params: key ? { port: 80, domain: "vpn.example.com" } : {} })
    const busy = new ApiError("a certificate is being made right now", undefined, 409)
    const TRIES = "nasnet-panel.server.certificate-tries"
    const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))

    async function openDialog(answers: Record<string, unknown>) {
        const { api, router } = open({ "GET /sni": [], ...answers })
        await waitFor(() => expect(screen.getByRole("button", { name: "Add Trojan with TLS" })).toBeEnabled())
        await press("Add Trojan with TLS")
        return { api, router, dialog: await screen.findByRole("dialog"), add: await screen.findByRole("button", { name: "Add" }) }
    }

    beforeEach(() => { vi.useFakeTimers({ shouldAdvanceTime: true }) })
    afterEach(() => { vi.useRealTimers() })

    it("that ran out is made anew, with port 80 opened for it", async () => {
        const { api, add, dialog } = await openDialog({ "GET /sni": [{ ...certificate, expires_at: "2020-01-01T00:00:00Z" }], [CERT]: made })
        expect(dialog).toHaveTextContent("Its certificate is made first")
        await userEvent.click(add)
        await waitFor(() => expect(api.sent(ADD)).toMatchObject([{ tls_settings: { certificates: [{ sniId: 4 }] } }]))
        expect(api.sent(CERT)).toEqual([{ domain: "vpn.example.com" }])
        expect(api.sent(OLD_CERT)).toEqual([])
    })

    it("says what to do when it fails, and waits after the second time", async () => {
        const { api, add, dialog } = await openDialog({ [CERT]: refused("") })
        await userEvent.click(add)
        expect(await within(dialog).findByRole("alert")).toHaveTextContent(/Port 80 is closed.*Check that vpn.example.com leads to this server/)
        expect(add).toBeEnabled()
        await userEvent.click(add)
        expect(await within(dialog).findByText(/Wait until \d\d:\d\d/)).toBeVisible()
        expect(add).toBeDisabled()
        expect(api.sent(CERT)).toHaveLength(2)
        expect(api.sent(ADD)).toEqual([])

        cleanup()
        const later = await openDialog({ [CERT]: made })
        expect(later.add).toBeDisabled()
        await pass(20 * 60_000)
        expect(later.add).toBeEnabled()
    })

    it("isn't counted when nobody was asked for one", async () => {
        const { api, add, dialog } = await openDialog({ [CERT]: refused("portDeniedCertificate") })
        for (let n = 1; n <= 3; n++) {
            await waitFor(() => expect(add).toBeEnabled())
            await userEvent.click(add)
            await waitFor(() => expect(api.sent(CERT)).toHaveLength(n))
        }
        await waitFor(() => expect(within(dialog).getByRole("alert")).toHaveTextContent("a rule that blocks port 80, and the certificate for vpn.example.com needs it"))
        expect(add).toBeEnabled()
    })

    it("that is under way is waited for", async () => {
        let answer: unknown = busy
        const { api, add, dialog } = await openDialog({ [CERT]: () => answer })
        await userEvent.click(add)
        expect(await within(dialog).findByText(/still busy with a certificate or its setup/)).toBeVisible()
        expect(within(dialog).queryByRole("alert")).not.toBeInTheDocument()
        answer = made
        await pass(5000)
        await waitFor(() => expect(api.sent(ADD)).toHaveLength(1))
        expect(api.sent(CERT)).toHaveLength(2)
    })

    it("goes on after the page was left, and can't be started twice", async () => {
        let finish = (_: unknown) => {}
        const { api, router, add, dialog } = await openDialog({ [CERT]: () => new Promise((resolve) => { finish = resolve }) })
        await userEvent.click(add)
        await waitFor(() => expect(api.sent(CERT)).toHaveLength(1))
        // Counted already, in case of a reload.
        expect(JSON.parse(localStorage.getItem(TRIES)!)).toEqual({ "vpn.example.com": [expect.any(Number)] })
        expect(dialog).not.toHaveTextContent("a few minutes")
        await pass(31_000)
        expect(dialog).toHaveTextContent("It can take a few minutes")

        await userEvent.click(within(dialog).getAllByRole("button", { name: "Close" }).at(-1)!)
        await act(() => router.navigate("/elsewhere"))
        await act(() => router.navigate("/server"))
        const button = await screen.findByRole("button", { name: "Add Trojan with TLS" })
        expect(button).toBeDisabled()
        expect(button).toHaveAccessibleDescription(/Being added/)

        finish(made)
        await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Trojan added", expect.anything()))
        expect(api.sent(ADD)).toHaveLength(1)
        expect(JSON.parse(localStorage.getItem(TRIES)!)).toEqual({ "vpn.example.com": [] })
    })

    it("is said to have failed when the dialog is closed", async () => {
        let finish = (_: unknown) => {}
        const { api, add, dialog } = await openDialog({ [CERT]: () => new Promise((resolve) => { finish = resolve }) })
        await userEvent.click(add)
        await waitFor(() => expect(api.sent(CERT)).toHaveLength(1))
        await userEvent.click(within(dialog).getAllByRole("button", { name: "Close" }).at(-1)!)
        finish(refused(""))
        await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Trojan wasn’t added", { description: expect.stringContaining("Check that vpn.example.com") }))
        await waitFor(() => expect(screen.getByRole("button", { name: "Add Trojan with TLS" })).toBeEnabled())
    })
})

describe("a port that stays closed", () => {
    const shadowsocks = { ...reality, id: 30, protocol: "shadowsocks", security: "none", port: 8388, remark: "Shadowsocks 2022" } as Inbound
    const CLOSED = "Port 8388 couldn’t be opened. Allow it for TCP and UDP in this server’s firewall, or try again."

    /** A server that lists what was added. */
    function openAndAdd(port: unknown) {
        const inbounds = [reality]
        return open({ "GET /nodes/1/inbounds": () => [...inbounds], [ADD]: () => { inbounds.push(shadowsocks); return shadowsocks }, [PORT]: port })
    }
    const add = async () => {
        await press("Add Shadowsocks 2022")
        await press("Add")
        return row("Shadowsocks 2022")
    }

    it("is said on its row, and the port can be tried again", async () => {
        let answer: unknown = portDenied
        const { api } = openAndAdd(() => answer)
        const added = await add()
        expect(toast.warning).toHaveBeenCalledWith("Shadowsocks 2022 added", { description: CLOSED })
        const again = within(added).getByRole("button", { name: "Open the port" })
        expect(again).toHaveAccessibleDescription(CLOSED)

        await userEvent.click(again)
        await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Port 8388 wasn’t opened", { description: portDenied.detail }))
        expect(added).toHaveTextContent(CLOSED)

        answer = { ...portOpened, state: "already_open" }
        await userEvent.dblClick(within(added).getByRole("button", { name: "Open the port" }))
        await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Port 8388 is open"))
        expect(added).not.toHaveTextContent(/firewall/)
        expect(screen.getByRole("heading", { name: "Connections" })).toHaveFocus()
        expect(api.sent(PORT)).toEqual([{ inbound_id: 30 }, { inbound_id: 30 }, { inbound_id: 30 }])
    })

    it("gives the command when the firewall can't be read, until it was run", async () => {
        openAndAdd(portUnreadable)
        const added = await add()
        userEvent.setup() // brings a clipboard
        const writeText = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue()
        const text = "Port 8388 may still be closed. The panel couldn’t read this server’s firewall."
        expect(toast.warning).toHaveBeenCalledWith("Shadowsocks 2022 added", { description: text })
        expect(added).toHaveTextContent(text)
        const command = within(added).getByRole("code")
        expect(command).toHaveTextContent("sudo ufw allow 8388/tcp && sudo ufw allow 8388/udp")
        expect(command).toHaveAttribute("dir", "ltr")
        expect(within(added).queryByRole("button", { name: "Open the port" })).not.toBeInTheDocument()
        await userEvent.click(within(added).getByRole("button", { name: "Copy the command" }))
        expect(writeText).toHaveBeenCalledWith("sudo ufw allow 8388/tcp && sudo ufw allow 8388/udp")

        cleanup()
        open({ "GET /nodes/1/inbounds": [shadowsocks] })
        const again = await row("Shadowsocks 2022")
        expect(again).toHaveTextContent("sudo ufw allow 8388/tcp")
        await userEvent.click(within(again).getByRole("button", { name: "I ran it" }))
        expect(toast.success).toHaveBeenCalledWith("Port 8388 counts as open now")
        await waitFor(() => expect(again).not.toHaveTextContent(/firewall/))
        expect(screen.getByRole("heading", { name: "Connections" })).toHaveFocus()
    })

    it("asks once at a time", async () => {
        let finish = (_: unknown) => {}
        let slow = false
        const { api } = openAndAdd(() => (slow ? new Promise((resolve) => { finish = resolve }) : portDenied))
        const added = await add()
        slow = true
        await userEvent.click(within(added).getByRole("button", { name: "Open the port" }))
        await userEvent.click(await within(added).findByRole("button", { name: "Opening the port" }))
        expect(api.sent(PORT)).toHaveLength(2)
        finish(portOpened)
        await waitFor(() => expect(added).not.toHaveTextContent(/firewall/))
    })

    it("is still said after a reload, until the connection has another port", async () => {
        openAndAdd(portDenied)
        await add()
        cleanup()
        open({ "GET /nodes/1/inbounds": [shadowsocks] })
        expect(await row("Shadowsocks 2022")).toHaveTextContent(CLOSED)
        cleanup()
        open({ "GET /nodes/1/inbounds": [{ ...shadowsocks, port: 8389 }] })
        expect(await row("Shadowsocks 2022")).not.toHaveTextContent(/firewall/)
    })

    it("counts as closed when the answer never comes", async () => {
        openAndAdd(new ApiError("boom", undefined, 500))
        expect(await add()).toHaveTextContent(CLOSED)
    })

    it("leaves the hint when this panel can't open ports", async () => {
        openAndAdd(new ApiError("not found", undefined, 404))
        const added = await add()
        expect(added).toHaveTextContent("If a firewall protects this server, open port 8388 for TCP and UDP there.")
        expect(within(added).queryByRole("button", { name: "Open the port" })).not.toBeInTheDocument()
        expect(toast.success).toHaveBeenCalledWith("Shadowsocks 2022 added", { description: "2 people have it now." })
    })

    it("says nothing without a firewall", async () => {
        openAndAdd({ ...portOpened, state: "no_firewall" })
        expect(await add()).not.toHaveTextContent(/firewall/)
        expect(toast.warning).not.toHaveBeenCalled()
    })
})

describe("changing a connection", () => {
    const office = { id: 2, node_id: 1, is_disabled: false, address: "", ...buildConnection(TEMPLATES[1], 8388, ""), remark: "Office" } as Inbound
    const GET = "GET /inbounds/2"
    const PUT = "PUT /inbounds/2"
    const CHECK = "POST /setup/server/domain"

    async function change(answers: Record<string, unknown> = {}) {
        const { api } = open({
            "GET /nodes/1/inbounds": [reality, office],
            "GET /admin/accounts/nodes/1": [account(1, 1), { ...account(2, 2), subscription_id: 5 }, { ...account(3, 2), subscription_id: 6 }],
            [GET]: office,
            [PUT]: office,
            ...answers,
        })
        await screen.findByText("2 online")
        await press("Change Office")
        const dialog = await screen.findByRole("dialog", { name: "Change Office" })
        const type = async (field: string, value: string) => {
            const input = within(dialog).getByLabelText(field)
            await userEvent.clear(input)
            if (value) await userEvent.type(input, value)
        }
        const save = () => userEvent.click(within(dialog).getByRole("button", { name: "Save" }))
        return { api, dialog, type, save }
    }
    const closed = () => waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument())

    it("sends only the new name, on top of what the server has by now", async () => {
        const now = { ...office, tag: "changed-meanwhile" }
        const { api, dialog, type, save } = await change({ [GET]: now })
        await type("Name", "Home")
        expect(within(dialog).queryByRole("status")).not.toBeInTheDocument()
        await save()
        await closed()
        expect(api.sent(PUT)).toEqual([{ ...now, remark: "Home" }])
        expect(toast.success).toHaveBeenCalledWith("Connection saved")
        expect(api.sent(PORT)).toEqual([])
    })

    it("moves the port, says who is cut off, and opens the new one", async () => {
        const { api, dialog, type, save } = await change({ [PORT]: portDenied })
        await type("Port", "8390")
        expect(within(dialog).getByRole("status")).toHaveTextContent("The old port closes right away. 2 people have this connection and are cut off until the new link is in their app.")
        await save()
        await closed()
        expect(api.sent(PUT)).toEqual([{ ...office, port: 8390 }])
        expect(api.sent(PORT)).toEqual([{ inbound_id: 2 }])
        expect(toast.warning).toHaveBeenCalledWith("Connection saved", { description: expect.stringContaining("Port 8390 couldn’t be opened") })
    })

    it("takes the digits of a Persian keyboard", async () => {
        const { api, type, save } = await change()
        await type("Port", "۸۳۹۰")
        await save()
        await closed()
        expect(api.sent(PUT)).toEqual([{ ...office, port: 8390 }])
    })

    it("scares nobody while no one has it", async () => {
        const { api, dialog, type, save } = await change({ "GET /admin/accounts/nodes/1": [account(1, 1), account(2, 1)] })
        await type("Port", "8390")
        expect(within(dialog).queryByRole("status")).not.toBeInTheDocument()
        await save()
        await closed()
        expect(api.sent(PORT)).toHaveLength(1)
    })

    it.each([
        ["443", "VLESS with REALITY already uses port 443."],
        ["8444", "Telegram proxy already uses port 8444."],
        ["70000", "Type a number from 1 to 65535."],
        ["", "Type a number from 1 to 65535."],
    ])("doesn't send port %j", async (port, text) => {
        const { api, dialog, type, save } = await change()
        await type("Port", port)
        await save()
        expect(within(dialog).getByRole("alert")).toHaveTextContent(text)
        expect(within(dialog).getByLabelText("Port")).toBeInvalid()
        expect(api.sent(PUT)).toEqual([])
    })

    it("stays open when another program has the port", async () => {
        const boom = new ApiError("inbound reverted: failed to apply config on node: xray failed to start after config push (port may be in use)", undefined, 500)
        const { api, dialog, type, save } = await change({ [PUT]: boom })
        await type("Port", "22")
        await save()
        const text = "The VPN couldn’t start with port 22. Another program may be using it. Nothing was changed."
        await waitFor(() => expect(toast.error).toHaveBeenCalledWith("The connection wasn’t saved", { description: text }))
        expect(within(dialog).getByRole("alert")).toHaveTextContent(text)
        expect(api.sent(PORT)).toEqual([])
    })

    it("names the program that has the port", async () => {
        const text = "Port 22 is already used by another program on this server: sshd."
        const { dialog, type, save } = await change({ [PUT]: new ApiError(text, undefined, 500) })
        await type("Port", "22")
        await save()
        await waitFor(() => expect(within(dialog).getByRole("alert")).toHaveTextContent(text))
        expect(within(dialog).getByLabelText("Port")).toBeInvalid()
    })

    it("says what did happen when only turning it off worked", async () => {
        const { api, dialog, type, save } = await change({ [PUT]: new ApiError("database is locked", undefined, 500) })
        await userEvent.click(within(dialog).getByRole("switch"))
        await type("Port", "2053")
        await save()
        await waitFor(() => expect(toast.error).toHaveBeenCalledWith("The connection wasn’t saved", { description: "It’s off now, but the other changes weren’t saved. Try them again." }))
        await waitFor(() => expect(api.sent("GET /nodes/1/inbounds").length).toBeGreaterThan(1))
    })

    it("can have a domain of its own, once that leads here", async () => {
        let check = domainElsewhere
        const { api, dialog, type, save } = await change({ [CHECK]: () => check })
        await userEvent.click(within(dialog).getByRole("radio", { name: /^Another address/ }))
        await save()
        expect(within(dialog).getByRole("alert")).toHaveTextContent("Type the address first.")
        await type("Domain or IP address", "office.example.com")
        expect(await within(dialog).findByText(/^Points to 198.51.100.7, not to this server/)).toBeVisible()
        expect(within(dialog).getByRole("button", { name: "Save" })).toBeDisabled()

        check = domainHere
        await userEvent.click(within(dialog).getByRole("button", { name: "Check again" }))
        expect(await within(dialog).findByText("Points to this server")).toBeVisible()
        expect(within(dialog).getAllByRole("status").at(-1)).toHaveTextContent("Links you gave before keep the old address.")
        await save()
        await closed()
        expect(api.sent(PUT)).toEqual([{ ...office, address: "office.example.com" }])
        expect(api.sent(PORT)).toEqual([])
    })

    it("goes back to the server's address, and never questions the one it has", async () => {
        const relay = { ...office, address: "relay.example.com" }
        const { api, dialog, save } = await change({ "GET /nodes/1/inbounds": [relay], [GET]: relay })
        expect(within(dialog).getByLabelText("Domain or IP address")).toHaveValue("relay.example.com")
        expect(api.sent(CHECK)).toEqual([])
        await userEvent.click(within(dialog).getByRole("radio", { name: /^Same as the server/ }))
        await save()
        await closed()
        expect(api.sent(PUT)).toEqual([{ ...relay, address: "" }])
    })

    it("turns off without touching the rest", async () => {
        const { api, dialog, save } = await change({ "POST /inbounds/2/toggle": { ...office, is_disabled: true } })
        await userEvent.click(within(dialog).getByRole("switch", { name: "On" }))
        expect(within(dialog).getByRole("status")).toHaveTextContent("2 people are on it now and will be disconnected.")
        await save()
        await closed()
        expect(api.sent("POST /inbounds/2/toggle")).toHaveLength(1)
        expect(api.sent(PUT)).toEqual([])
    })

    it("sends nothing when nothing was changed", async () => {
        const { api, save } = await change()
        await save()
        await closed()
        expect(api.sent(PUT)).toEqual([])
        expect(toast.success).not.toHaveBeenCalled()
    })

    it("leaves a range of ports to all settings", async () => {
        const { dialog } = await change({ "GET /nodes/1/inbounds": [{ ...office, port_range: "2000-3000" }] })
        expect(dialog).toHaveTextContent("It uses the ports 2000-3000.")
        expect(within(dialog).queryByLabelText("Port")).not.toBeInTheDocument()
    })

    it("leads to every setting, and opens a port that was changed there", async () => {
        const { api } = await change({ [PORT]: portDenied })
        await press("All settings")
        const input = await within(await screen.findByRole("dialog")).findByLabelText("Port *")
        await userEvent.clear(input)
        await userEvent.type(input, "8390")
        await press(/^Save changes/)
        await closed()
        expect(api.sent(PUT)).toEqual([expect.objectContaining({ port: 8390 })])
        expect(api.sent(PORT)).toEqual([{ inbound_id: 2 }])
        expect(toast.warning).toHaveBeenCalledWith("Connection saved", { description: expect.stringContaining("Port 8390 couldn’t be opened") })
    })

    describe("deleting it", () => {
        const DELETE = "DELETE /inbounds/2"

        async function ask(answers: Record<string, unknown> = {}) {
            const { api, dialog } = await change(answers)
            await userEvent.click(within(dialog).getByRole("button", { name: "Delete" }))
            const question = await screen.findByRole("dialog", { name: "Delete Office?" })
            return { api, question, yes: () => userEvent.click(within(question).getByRole("button", { name: "Delete" })) }
        }

        it("says who loses what first", async () => {
            let list = [reality, office]
            const { api, question, yes } = await ask({
                "GET /nodes/1/inbounds": () => list,
                "GET /admin/accounts/nodes/1": [{ ...account(1, 1), subscription_id: 5 }, { ...account(2, 2), subscription_id: 5 }, { ...account(3, 2), subscription_id: 6 }],
                [DELETE]: () => { list = [reality]; return null },
            })
            expect(question).toHaveTextContent("2 people have it and lose it for good.")
            expect(question).toHaveTextContent("For 1 of them it’s the only connection")
            expect(question).not.toHaveTextContent("No other connection is on.")
            expect(api.sent(DELETE)).toEqual([])
            await yes()
            await closed()
            expect(api.sent(DELETE)).toHaveLength(1)
            expect(toast.success).toHaveBeenCalledWith("Office deleted")
            expect(screen.queryByRole("switch", { name: "Office" })).not.toBeInTheDocument()
            await waitFor(() => expect(screen.getByRole("heading", { name: "Connections" })).toHaveFocus())
        })

        it("warns when nothing else is on", async () => {
            const { question } = await ask({ "GET /nodes/1/inbounds": [{ ...reality, is_disabled: true }, office] })
            expect(question).toHaveTextContent("No other connection is on. Nobody can connect to this server until you turn one on or add one.")
        })

        it("goes back to the form, with what was typed", async () => {
            const { api, dialog, type } = await change()
            await type("Name", "Home")
            await userEvent.click(within(dialog).getByRole("button", { name: "Delete" }))
            await userEvent.click(within(await screen.findByRole("dialog", { name: "Delete Office?" })).getByRole("button", { name: "Cancel" }))
            expect(within(await screen.findByRole("dialog", { name: "Change Office" })).getByLabelText("Name")).toHaveValue("Home")
            expect(api.sent(DELETE)).toEqual([])
        })

        it("says in plain words why it can't", async () => {
            const { question, yes } = await ask({ [DELETE]: new ApiError("cannot delete: inbound 'ss' is referenced by reverse proxy 'home'", undefined, 500) })
            await yes()
            await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Office wasn’t deleted", { description: "Something in Advanced still needs this connection. Remove it there first." }))
            expect(question).toBeVisible()
        })
    })
})

describe("the Telegram proxy", () => {
    it("copies the link that belongs to nobody", async () => {
        open()
        const user = userEvent.setup()
        const writeText = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue()
        const button = await within(await card("Telegram proxy")).findByRole("button", { name: "Copy link" })
        await waitFor(() => expect(button).toBeEnabled())
        await user.click(button)
        await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Link copied"))
        expect(writeText).toHaveBeenCalledWith(LINK)
    })

    it("makes a link when there is none", async () => {
        const { api } = open({ "GET /cores/inbounds/9/users": { users: [{ id: 4, subscription_id: 12, enabled: true }] }, "POST /cores/inbounds/9/users": { user: {}, reconcile_warning: "" } })
        await press("Make a link")
        await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Link ready"))
        expect(api.sent("POST /cores/inbounds/9/users")).toEqual([expect.objectContaining({ email: "telegram-proxy" })])
    })

    it("says why it doesn't run", async () => {
        open({ "GET /cores/inbounds/9/status": { running: false, detail: "address already in use" } })
        await waitFor(async () => expect(await fact("State")).toHaveTextContent("Not runningaddress already in use"))
    })

    it("turns off after a yes and keeps its settings", async () => {
        const { api } = open({ "PUT /cores/inbounds/9": { inbound: proxy, reconcile_warning: "" } })
        await userEvent.click(await screen.findByRole("switch", { name: "Telegram proxy" }))
        await userEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Turn off" }))
        await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Telegram proxy is off"))
        expect(api.sent("PUT /cores/inbounds/9")).toEqual([expect.objectContaining({ port: 8444, settings: proxy.settings, is_disabled: true })])
    })

    it("is made on the first turn on, with a link for everybody", async () => {
        const { api } = open({
            "GET /cores/nodes/1/inbounds": { inbounds: [] },
            "POST /cores/inbounds": { inbound: proxy, reconcile_warning: "" },
            "POST /cores/inbounds/9/users": { user: {}, reconcile_warning: "" },
        })
        const toggle = await screen.findByRole("switch", { name: "Telegram proxy" })
        expect(toggle).not.toBeChecked()
        await userEvent.click(toggle)
        await press("Turn on")
        await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Telegram proxy is on"))
        expect(api.sent("POST /cores/inbounds")).toEqual([expect.objectContaining({ protocol: "mtproto", port: 8444, is_disabled: false })])
        expect(api.sent("POST /cores/inbounds/9/users")).toHaveLength(1)
        expect(api.sent(PORT)).toEqual([{ tunnel_id: 9 }])
    })

    it("says when its port stays closed, and tries it again", async () => {
        let answer: unknown = { ...portDenied, port: 8444, protos: ["tcp"] }
        let current: CoreInbound = { ...proxy, is_disabled: true }
        const { api } = open({
            "GET /cores/nodes/1/inbounds": () => ({ inbounds: [current] }),
            "PUT /cores/inbounds/9": (body: unknown) => { current = { ...proxy, ...(body as Partial<CoreInbound>) }; return { inbound: current, reconcile_warning: "" } },
            [PORT]: () => answer,
        })
        const toggle = await screen.findByRole("switch", { name: "Telegram proxy" })
        await userEvent.click(toggle)
        const telegram = await card("Telegram proxy")
        const button = await within(telegram).findByRole("button", { name: "Open the port" })
        expect(telegram).toHaveTextContent("Port 8444 couldn’t be opened. Allow it for TCP in this server’s firewall")
        expect(toast.warning).toHaveBeenCalledWith("Telegram proxy is on", { description: expect.stringContaining("Port 8444") })

        answer = portOpened
        await userEvent.click(button)
        await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Port 8444 is open"))
        expect(telegram).not.toHaveTextContent(/firewall/)
        expect(screen.getByRole("heading", { name: "Telegram proxy" })).toHaveFocus()

        await userEvent.click(toggle)
        await userEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Turn off" }))
        await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Telegram proxy is off"))
        expect(api.sent(PORT)).toEqual([{ tunnel_id: 9 }, { tunnel_id: 9 }])
    })

    it("installs its program first", async () => {
        let ready = false
        const { api } = open({
            "GET /cores/nodes/1/inbounds": { inbounds: [] },
            "GET /cores/nodes/1/deps": () => ({ reports: [{ core_type: "mtproto", ready, deps: [] }] }),
            "POST /cores/inbounds": { inbound: proxy, reconcile_warning: "" },
        })
        await waitFor(() => expect(api.sent("GET /cores/nodes/1/deps")).toHaveLength(1))
        await userEvent.click(await screen.findByRole("switch", { name: "Telegram proxy" }))
        await press("Install and turn on")
        expect(api.sent("POST /cores/inbounds")).toEqual([])
        ready = true
        await press("Finish installing mtproto")
        await waitFor(() => expect(api.sent("POST /cores/inbounds")).toHaveLength(1))
    })

    it("warns when the server couldn't start it", async () => {
        open({
            "GET /cores/nodes/1/inbounds": { inbounds: [{ ...proxy, is_disabled: true }] },
            "PUT /cores/inbounds/9": { inbound: proxy, reconcile_warning: "not reachable" },
        })
        await userEvent.click(await screen.findByRole("switch", { name: "Telegram proxy" }))
        await waitFor(() => expect(toast.warning).toHaveBeenCalledWith("Telegram proxy is on", { description: expect.stringContaining("not reachable") }))
    })
})

it("leads to the nodes when no server is built in", async () => {
    const { router } = open({ "GET /nodes": [{ ...node, connect_mode: "direct" }] })
    await screen.findByText("Another page")
    expect(router.state.location.pathname).toBe("/nodes")
})

it("turns a template into a connection in one move", async () => {
    const motion = fakeMotion()
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} })
    let inbounds = [reality, wireguard]
    open({ "GET /nodes/1/inbounds": () => inbounds })
    const template = (await screen.findByRole("button", { name: "Add Shadowsocks 2022" })).closest("li")!
    inbounds = [...inbounds, { ...reality, id: 3, tag: "c", protocol: "shadowsocks", security: "none", port: 8388 } as Inbound]
    act(() => { focusManager.setFocused(false); focusManager.setFocused(true) })

    const opened = await row("Shadowsocks 2022")
    expect(template).not.toBeInTheDocument()
    expect(screen.queryByRole("button", { name: "Add Shadowsocks 2022" })).not.toBeInTheDocument()
    // both take the same time, so the card doesn't grow and shrink
    const room = (el: Element) => motion.of(el).filter((p) => p.frames[0].overflow === "clip").map(({ pace, ease }) => ({ pace, ease }))
    const ghost = ghosts().find((g) => g.textContent?.includes("Shadowsocks 2022"))!
    expect(room(opened)).toHaveLength(1)
    expect(room(ghost)).toEqual(room(opened))
    focusManager.setFocused(undefined)
    motion.stop()
})
