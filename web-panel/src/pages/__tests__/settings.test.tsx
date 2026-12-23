import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { createMemoryRouter, RouterProvider } from "react-router"
import { ModeSwitchProvider } from "@/components/mode/mode-switch"
import { CARDS, EASY_CARDS, hiddenSettings } from "@/components/settings/catalog"
import { ConfirmDialogProvider } from "@/components/ui/confirm-dialog"
import { toast } from "@/lib/toast"
import type { SetupView } from "@/lib/types/setup"
import { answerApi } from "@/test/answers"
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
    render(
        <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
            <RouterProvider router={router} />
        </QueryClientProvider>,
    )
    await screen.findByRole("heading", { level: 1, name: "Settings" })
    return { ...api, router, user: userEvent.setup() }
}
const row = (title: string) => screen.getByRole("heading", { level: 3, name: title }).parentElement!

beforeEach(() => {
    localStorage.clear()
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} })
    vi.spyOn(toast, "success")
    vi.spyOn(toast, "error")
})
afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
})

describe("Settings in Easy", () => {
    it("is one list, with no sections", async () => {
        await open("/settings", routerEasy)
        const rows = screen.getAllByRole("heading", { level: 3 }).map((h) => h.textContent)
        expect(rows).toEqual(["Panel address", "Password", "Telegram bot", "Alerts", "Backup", "Updates", "Setup"])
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
        expect(link("Open VPN")).toHaveAttribute("href", "/vpn")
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
