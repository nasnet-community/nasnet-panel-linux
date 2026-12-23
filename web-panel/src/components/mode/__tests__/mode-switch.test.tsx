import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { ApiError } from "@/lib/api"
import { toast } from "@/lib/toast"
import type { SetupView } from "@/lib/types/setup"
import { answerApi } from "@/test/answers"
import { routerAdvanced, routerEasy, serverAdvanced } from "@/test/fixtures/setup"
import { ModePicker, ModeSwitchProvider } from "../mode-switch"

const pinned = {
    "GET /network/interfaces": [{ id: 1, if_name: "enp1s0", key: "k1", role: "wan", slot: "domestic", label: "Home fiber", wan: { method: "dhcp4", mtu: 1492 } }],
}

async function mount(view: SetupView, answers = {}) {
    const api = answerApi(view, answers)
    render(
        <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
            <ModeSwitchProvider><ModePicker /></ModeSwitchProvider>
        </QueryClientProvider>,
    )
    const current = view.mode === "easy" ? "Easy" : "Advanced"
    await waitFor(() => expect(screen.getByRole("radio", { name: current })).toBeChecked())
    return { ...api, user: userEvent.setup() }
}

beforeEach(() => {
    localStorage.clear()
    vi.spyOn(toast, "success")
    vi.spyOn(toast, "error")
})
afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
})

describe("switching mode", () => {
    it("goes to Advanced at once", async () => {
        const { user, sent } = await mount(routerEasy, pinned)
        await user.click(screen.getByRole("radio", { name: "Advanced" }))
        await waitFor(() => expect(screen.getByRole("radio", { name: "Advanced" })).toBeChecked())
        expect(sent("PUT /setup/mode")).toEqual([{ mode: "advanced" }])
        expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
        expect(toast.success).toHaveBeenCalledOnce()
    })

    it("goes to Easy at once when Easy shows all that is set", async () => {
        const { user, sent } = await mount(routerAdvanced)
        await user.click(screen.getByRole("radio", { name: "Easy" }))
        await waitFor(() => expect(sent("PUT /setup/mode")).toEqual([{ mode: "easy" }]))
        expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
    })

    it("says first what stays on, and changes nothing until told", async () => {
        const { user, sent } = await mount(routerAdvanced, pinned)
        await user.click(screen.getByRole("radio", { name: "Easy" }))
        const dialog = await screen.findByRole("dialog", { name: "1 setting from Advanced stays on" })
        expect(within(dialog).getByText("Home fiber has its own packet size")).toBeVisible()
        expect(sent("PUT /setup/mode")).toEqual([])

        await user.click(within(dialog).getByRole("button", { name: "Stay in Advanced" }))
        await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument())
        expect(sent("PUT /setup/mode")).toEqual([])

        await user.click(screen.getByRole("radio", { name: "Easy" }))
        await user.click(await screen.findByRole("button", { name: "Switch to Easy" }))
        await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument())
        expect(sent("PUT /setup/mode")).toEqual([{ mode: "easy" }])
        expect(screen.getByRole("radio", { name: "Easy" })).toBeChecked()
    })

    it("says what it couldn't read, and lets the person decide", async () => {
        const { user, sent } = await mount(routerAdvanced, { "GET /network/interfaces": new ApiError("no", undefined, 500), "GET /network/vpn/status": new ApiError("no", undefined, 500) })
        await user.click(screen.getByRole("radio", { name: "Easy" }))
        const dialog = await screen.findByRole("dialog", { name: "Some settings couldn’t be checked" })
        expect(dialog).toHaveTextContent("Couldn’t read: WAN, VPN. What is set there stays on in Easy too.")
        expect(sent("PUT /setup/mode")).toEqual([])
        await user.click(within(dialog).getByRole("button", { name: "Switch to Easy" }))
        await waitFor(() => expect(sent("PUT /setup/mode")).toEqual([{ mode: "easy" }]))
    })

    it("says it next to what it did find", async () => {
        const { user } = await mount(routerAdvanced, { ...pinned, "GET /settings": new ApiError("no", undefined, 500) })
        await user.click(screen.getByRole("radio", { name: "Easy" }))
        const dialog = await screen.findByRole("dialog", { name: "1 setting from Advanced stays on" })
        expect(within(dialog).getByText("Home fiber has its own packet size")).toBeVisible()
        expect(dialog).toHaveTextContent("Couldn’t read: WAN, Settings.")
    })

    it("doesn't look for lines on a VPN server", async () => {
        const { user, sent, calls } = await mount(serverAdvanced, pinned)
        await user.click(screen.getByRole("radio", { name: "Easy" }))
        await waitFor(() => expect(sent("PUT /setup/mode")).toEqual([{ mode: "easy" }]))
        expect(calls.map((c) => c.key)).not.toContain("GET /network/interfaces")
    })

    it("stays where it was when the panel says no", async () => {
        const { user } = await mount(routerEasy, { "PUT /setup/mode": new ApiError("no", undefined, 500) })
        await user.click(screen.getByRole("radio", { name: "Advanced" }))
        await waitFor(() => expect(toast.error).toHaveBeenCalledOnce())
        expect(screen.getByRole("radio", { name: "Easy" })).toBeChecked()
    })
})
