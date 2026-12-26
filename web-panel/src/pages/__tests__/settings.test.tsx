import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { act, render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { createMemoryRouter, RouterProvider } from "react-router"
import { ModeSwitchProvider } from "@/components/mode/mode-switch"
import { CARDS, EASY_CARDS, hiddenSettings } from "@/components/settings/catalog"
import { ConfirmDialogProvider } from "@/components/ui/confirm-dialog"
import i18n from "@/i18n"
import { ApiError } from "@/lib/api"
import { toast } from "@/lib/toast"
import type { SetupView } from "@/lib/types/setup"
import { answerApi } from "@/test/answers"
import {
    viewFailed, viewNoDomesticLine, viewNoRouterSetup, viewOn, viewSwitchedOff, viewVPS, viewVPSDown, vpnServerVerdicts,
} from "@/test/fixtures/home-vpn"
import { lan } from "@/test/fixtures/network"
import { routerAdvanced, routerEasy, serverEasy } from "@/test/fixtures/setup"
import SettingsRoute from "../settings"

const FAILOVER = "router_failover_domestic_to_vpn"
const saved = (values: Record<string, string>) => ({ "GET /settings": { all: Object.entries(values).map(([key, value]) => ({ key, value })) } })
const updates = { current: "v1.5.0", arch: "amd64", kind: { name: "systemd" }, channel: "stable", check_enabled: true, mirror_url: "", tested_xray: "", parts: { geofiles: {} }, history: [] }
const values = { telegram_bot_enabled: "true", backup_enabled: "true", backup_interval_hours: "24", [FAILOVER]: "true" }

async function open(path: string, view: SetupView, answers = {}) {
    const api = answerApi(view, { ...saved(values), "GET /updates": updates, ...answers })
    localStorage.setItem("nasnet-panel.mode", JSON.stringify(view))
    const router = createMemoryRouter([
        { path: "/settings/:section?", element: <ConfirmDialogProvider><ModeSwitchProvider><SettingsRoute /></ModeSwitchProvider></ConfirmDialogProvider> },
        { path: "*", element: <p>Another page</p> },
    ], { initialEntries: [path] })
    const { unmount } = render(
        <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
            <RouterProvider router={router} />
        </QueryClientProvider>,
    )
    await screen.findByRole("heading", { level: 1, name: "Settings" })
    return { ...api, router, unmount, user: userEvent.setup() }
}
const row = (title: string) => screen.getByRole("heading", { level: 3, name: title }).parentElement!

beforeEach(() => {
    localStorage.clear()
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} })
    vi.spyOn(toast, "success")
    vi.spyOn(toast, "error")
})
afterEach(async () => {
    await i18n.changeLanguage("en")
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
})

describe("Settings in Easy", () => {
    // The router's address at the modem, from before its setup.
    const before = saved({ ...values, app_base_url: "http://192.0.2.7:9761", panel_base_path: "/panel" })

    it("shows the address a router's panel has now", async () => {
        await open("/settings", routerEasy, before)
        expect(row("Panel address").parentElement).toHaveTextContent(`${window.location.origin}/panel`)
        expect(screen.queryByText(/192\.0\.2\.7/)).not.toBeInTheDocument()
    })

    it("shows the saved address on a VPN server", async () => {
        await open("/settings", serverEasy, before)
        expect(await screen.findByText("http://192.0.2.7:9761/panel")).toBeVisible()
    })

    it("is one list, with no sections", async () => {
        await open("/settings", routerEasy)
        const rows = screen.getAllByRole("heading", { level: 3 }).map((h) => h.textContent)
        expect(rows).toEqual(["Panel address", "Password", "Telegram bot", "Alerts", "VPN server", "Backup", "Updates", "Setup"])
        expect(screen.queryByRole("tab")).not.toBeInTheDocument()
    })

    it("counts the settings it leaves out", async () => {
        await open("/settings", routerEasy)
        const count = hiddenSettings("router", values)
        expect(screen.getByText(new RegExp(`^${count} more settings are in Advanced`))).toBeVisible()
        // Adding a setting to the catalog moves the number.
        CARDS.push({ id: "extra", section: "data", title: "Extra", icon: CARDS[0].icon, description: "", fields: [{ key: "a_new_setting", label: "New", type: "bool" }] })
        expect(hiddenSettings("router", values)).toBe(count + 1)
        CARDS.pop()
        // A VPN server has no failover to hide.
        expect(hiddenSettings("server", values)).toBeLessThan(count)
    })

    it("only names cards that exist", () => {
        for (const id of Object.keys(EASY_CARDS)) expect(CARDS.map((c) => c.id)).toContain(id)
    })

    it("opens a card behind its button, and from a link to it", async () => {
        const { user, router } = await open("/settings", routerEasy)
        await user.click(within(row("Telegram bot")).getByRole("button", { name: "Change" }))
        expect(await screen.findByRole("dialog", { name: "Telegram bot" })).toBeVisible()
        await user.keyboard("{Escape}")
        await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument())
        await router.navigate("/settings#panel-password")
        expect(await screen.findByRole("dialog")).toBeVisible()
        expect(router.state.location.pathname).toBe("/settings")
    })

    it("sends a link to a hidden setting to its section", async () => {
        const { router } = await open("/settings#failover", routerEasy)
        await waitFor(() => expect(router.state.location.pathname).toBe("/settings/router"))
    })

    it("runs setup again and switches to Advanced", async () => {
        const { user, router, sent } = await open("/settings", serverEasy)
        await user.click(screen.getByRole("button", { name: "Switch to Advanced" }))
        await waitFor(() => expect(sent("PUT /setup/mode")).toEqual([{ mode: "advanced" }]))
        expect(await screen.findByRole("tab", { name: "Service" })).toBeVisible()
        expect(screen.queryByRole("tab", { name: "Router" })).not.toBeInTheDocument()
        await router.navigate("/settings")
        expect(router.state.location.pathname).toBe("/settings")
    })
})

describe("Settings, Router", () => {
    it("links to the tabs, Traffic flow and setup", async () => {
        await open("/settings/router", routerAdvanced)
        const link = (name: string) => screen.getByRole("link", { name })
        expect(link("Open WAN")).toHaveAttribute("href", "/wan")
        expect(link("Open VPN")).toHaveAttribute("href", "/wan#vpn")
        expect(link("Open LAN")).toHaveAttribute("href", "/lan#forwards")
        expect(link("Traffic flow")).toHaveAttribute("href", "/router/flow")
        expect(link("Run setup again")).toHaveAttribute("href", "/setup")
    })

    it("turns failover off and says so", async () => {
        const { user, sent } = await open("/settings/router", routerAdvanced)
        await user.click(within(row("Failover")).getByRole("button"))
        const dialog = await screen.findByRole("dialog", { name: "Failover" })
        const save = within(dialog).getByRole("button", { name: "Save" })
        expect(save).toBeDisabled()
        await user.click(within(dialog).getByRole("switch"))
        await user.click(save)
        await waitFor(() => expect(toast.success).toHaveBeenCalledOnce())
        expect(sent("PUT /settings")).toEqual([[expect.objectContaining({ key: FAILOVER, value: "false" })]])
        expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
    })
})

describe("the VPN server in the settings", () => {
    const vpnServer = async () => {
        await waitFor(() => expect(row("VPN server")).not.toHaveTextContent("…"))
        return row("VPN server")
    }

    it("can be set up from both modes", async () => {
        for (const [path, view] of [["/settings", routerEasy], ["/settings/router", routerAdvanced]] as const) {
            const { unmount } = await open(path, view)
            expect(await vpnServer()).toHaveTextContent("Not set upPeople away from home connect to this router and use its internet.")
            expect(within(await vpnServer()).getByRole("link", { name: "Set up" })).toHaveAttribute("href", "/setup?step=vpnServer")
            unmount()
        }
        // Easy has it in a group of its own.
        await open("/settings", routerEasy)
        expect(screen.getByRole("heading", { level: 2, name: "Away from home" })).toBeVisible()
    })

    it("says what is missing before it can be set up", async () => {
        for (const [view, why] of [[viewNoDomesticLine, "It needs a home internet line."], [viewNoRouterSetup, "Set up this router first."]] as const) {
            const { unmount } = await open("/settings", routerEasy, { "GET /home-vpn": view })
            expect(await vpnServer()).toHaveTextContent(why)
            expect(within(await vpnServer()).queryByRole("link")).not.toBeInTheDocument()
            unmount()
        }
    })

    it("tells in Easy how it is", async () => {
        for (const [view, words] of [
            [viewOn, "Working2 of 3 people connected"], [viewVPSDown, "Can’t connectWaiting for the VPS"], [viewSwitchedOff, "OffNobody can connect from outside"],
            [viewFailed, "Not finishedSetup stopped before the end"],
        ] as const) {
            const { unmount } = await open("/settings", routerEasy, { "GET /home-vpn": view })
            expect(await vpnServer()).toHaveTextContent(words)
            expect(within(await vpnServer()).getByRole("link", { name: "Open" })).toHaveAttribute("href", "/vpn-server")
            unmount()
        }
    })

    it("tells in Advanced which way people come in", async () => {
        for (const [view, words] of [
            [viewOn, "On, through the public IPVLESS with REALITY and XHTTP on port 443."], [viewVPS, "On, through a VPS in IranVLESS with REALITY and XHTTP on port 443."],
            [viewVPSDown, "On, through a VPS in IranWaiting for the VPS"], [viewSwitchedOff, "OffNobody can connect from outside"],
        ] as const) {
            const { unmount } = await open("/settings/router", routerAdvanced, { "GET /home-vpn": view })
            expect(await vpnServer()).toHaveTextContent(words)
            expect(within(await vpnServer()).getByRole("link", { name: "Open VPN server" })).toHaveAttribute("href", "/vpn-server")
            unmount()
        }
    })

    it("isn't there with an older panel, and says so when it can't be read", async () => {
        const { unmount } = await open("/settings", routerEasy, { "GET /home-vpn": new ApiError("Not found", undefined, 404) })
        await waitFor(() => expect(screen.queryByText("VPN server")).not.toBeInTheDocument())
        expect(screen.queryByText("Away from home")).not.toBeInTheDocument()
        unmount()
        await open("/settings", routerEasy, { "GET /home-vpn": new ApiError("Broken", undefined, 500) })
        expect(await vpnServer()).toHaveTextContent("Didn’t load")
    })

    it("isn't there on a VPN server", async () => {
        const { calls } = await open("/settings", serverEasy)
        expect(screen.queryByText("Away from home")).not.toBeInTheDocument()
        expect(calls.some((c) => c.key === "GET /home-vpn")).toBe(false)
    })
})

describe("the panel login", () => {
    const LAN = "GET /network/lan"
    const PUT = "PUT /network/panel-access"
    const NAME = "Open the panel only from home"
    const away = new ApiError("refused", undefined, 409, { verdicts: [vpnServerVerdicts.homeOnly] })
    const show = async (home: boolean, put: unknown = { home_only: !home }) => {
        let stored = home
        const page = await open("/settings/router", routerAdvanced, {
            [LAN]: () => ({ ...lan, panel_home_only: stored }),
            [PUT]: (body: { home_only: boolean; confirmed: boolean }) => {
                const answer = typeof put === "function" ? put(body) : put
                if (!(answer instanceof ApiError)) stored = body.home_only
                return answer
            },
        })
        return { ...page, toggle: await screen.findByRole("switch", { name: NAME }) }
    }

    it("says who can open the page, and what else that closes", async () => {
        const { toggle, unmount } = await show(true)
        expect(toggle).toBeChecked()
        expect(row("Panel login")).toHaveTextContent("Only from homeNobody on the internet can open this page. Turn this off to sign in from anywhere. Subscription links open only at home while this is on.")
        unmount()
        expect((await show(false)).toggle).not.toBeChecked()
        expect(row("Panel login")).toHaveTextContent("From anywhereAnyone on the internet can reach the login page.")
        expect(row("Panel login")).toHaveTextContent("Subscription links then open only at home too.")
    })

    it("opens again with one press", async () => {
        const { toggle, user, sent } = await show(true)
        await user.click(toggle)
        await waitFor(() => expect(toast.success).toHaveBeenCalledWith("The panel opens from anywhere now"))
        expect(sent(PUT)).toEqual([{ home_only: false, confirmed: false }])
        expect(toggle).not.toBeChecked()
        expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
    })

    it("closes without a question from home", async () => {
        const { toggle, user, sent } = await show(false)
        await user.click(toggle)
        await waitFor(() => expect(toast.success).toHaveBeenCalledWith("The panel opens only from home now"))
        expect(sent(PUT)).toEqual([{ home_only: true, confirmed: false }])
        expect(toggle).toBeChecked()
    })

    it("asks first when it would shut this browser out", async () => {
        const { toggle, user, sent } = await show(false, (body: { confirmed: boolean }) => (body.confirmed ? { home_only: true } : away))
        await user.click(toggle)
        const ask = await screen.findByRole("dialog", { name: "Open the panel only from home?" })
        expect(ask).toHaveTextContent("After this the panel opens only from home. Connect to the home network to go on.")
        expect(toast.error).not.toHaveBeenCalled()
        await user.click(within(ask).getByRole("button", { name: "Cancel" }))
        await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument())
        expect(sent(PUT)).toHaveLength(1)
        expect(toggle).not.toBeChecked()

        await user.click(toggle)
        await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Only from home" }))
        await waitFor(() => expect(toast.success).toHaveBeenCalledWith("The panel opens only from home now"))
        expect(sent(PUT)).toEqual([{ home_only: true, confirmed: false }, { home_only: true, confirmed: false }, { home_only: true, confirmed: true }])
        await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument())
        expect(toggle).toBeChecked()
    })

    it("doesn't take a busy router for a question", async () => {
        const { toggle, user } = await show(false, new ApiError("the network is being changed right now", undefined, 409))
        await user.click(toggle)
        await waitFor(() => expect(toast.error).toHaveBeenCalledWith("The panel login wasn’t changed", { description: "the network is being changed right now" }))
        expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
        expect(toggle).not.toBeChecked()
        expect(toggle).toBeEnabled()
    })

    it("says why it can't be closed", async () => {
        const message = "There is no home network to open the panel from. Set one up first."
        const { toggle, user } = await show(false, new ApiError("refused", undefined, 400, { verdicts: [{ ...vpnServerVerdicts.homeOnly, level: "reject", message }] }))
        await user.click(toggle)
        await waitFor(() => expect(toast.error).toHaveBeenCalledWith("The panel login wasn’t changed", { description: message }))
        expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
    })

    it("keeps the question open when the yes fails", async () => {
        const { toggle, user } = await show(false, (body: { confirmed: boolean }) => (body.confirmed ? new ApiError("Broken", undefined, 500) : away))
        await user.click(toggle)
        await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Only from home" }))
        await waitFor(() => expect(toast.error).toHaveBeenCalledWith("The panel login wasn’t changed", { description: "Broken" }))
        expect(screen.getByRole("dialog")).toBeVisible()
    })

    it("isn't there with an older panel, and says so when it can't be read", async () => {
        const { unmount, calls } = await open("/settings/router", routerAdvanced, { [LAN]: lan })
        await waitFor(() => expect(calls.some((c) => c.key === LAN)).toBe(true))
        expect(screen.queryByText("Panel login")).not.toBeInTheDocument()
        unmount()
        await open("/settings/router", routerAdvanced, { [LAN]: new ApiError("Broken", undefined, 500) })
        expect(await screen.findByRole("heading", { level: 3, name: "Panel login" })).toBeVisible()
        expect(row("Panel login")).toHaveTextContent("Didn’t load")
        expect(within(row("Panel login")).queryByRole("switch")).not.toBeInTheDocument()
    })

    it("speaks Persian", async () => {
        const { toggle, user } = await show(false, away)
        await act(async () => { await i18n.changeLanguage("fa") })
        expect(row("ورود به پنل")).toHaveTextContent("از همه جا")
        await user.click(toggle)
        expect(await screen.findByRole("dialog", { name: "پنل فقط از خانه باز شود؟" })).toBeVisible()
    })
})
