import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { MemoryRouter, useLocation } from "react-router"
import { ThemeProvider } from "@/components/providers/theme-provider"
import { useCommandPalette } from "@/store/command-palette-store"
import type { SetupView } from "@/lib/types/setup"
import { answerApi } from "@/test/answers"
import { routerAdvanced, routerEasy, serverEasy } from "@/test/fixtures/setup"
import { CommandPalette } from "../command-palette"

function Address() {
    const { pathname, search, hash } = useLocation()
    return <output>{pathname + search + hash}</output>
}

async function search(view: SetupView, text: string) {
    answerApi(view)
    localStorage.setItem("nasnet-panel.mode", JSON.stringify(view))
    useCommandPalette.setState({ open: true })
    render(
        <ThemeProvider>
            <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
                <MemoryRouter initialEntries={["/dashboard"]}><CommandPalette onLogout={() => {}} /><Address /></MemoryRouter>
            </QueryClientProvider>
        </ThemeProvider>,
    )
    await userEvent.type(screen.getByRole("combobox"), text)
}

beforeEach(() => {
    localStorage.clear()
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} })
})
afterEach(() => vi.unstubAllGlobals())

describe("the search in Easy", () => {
    it("finds Traffic flow by flow, marks it Advanced and opens it", async () => {
        await search(routerEasy, "flow")
        await userEvent.click(screen.getByRole("option", { name: /^Traffic flow\s*Advanced$/ }))
        await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("/router/flow"))
    })

    it("doesn't mark what Easy shows", async () => {
        await search(routerEasy, "wifi")
        expect(screen.getByRole("option", { name: "WIFI" })).toBeInTheDocument()
    })

    it("marks the settings Easy leaves out", async () => {
        await search(routerEasy, "password")
        const names = screen.getAllByRole("option").map((o) => o.textContent)
        expect(names).toContain("Panel passwordsecurity")
        expect(names).toContain("Subscription pageAdvancedservice")
    })

    it.each([
        ["a row Easy has", routerEasy, "panel password", /^Panel password/, "/settings#panel-password"],
        ["a setting Easy leaves out", routerEasy, "outbound proxy", /^Outbound proxy/, "/settings/panel#outbound-proxy"],
        ["any setting in Advanced", routerAdvanced, "panel password", /^Panel password/, "/settings/security#panel-password"],
    ])("goes straight to %s", async (_, view, text, name, to) => {
        await search(view, text)
        await userEvent.click(screen.getByRole("option", { name }))
        await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent(to))
    })
})

describe("the search elsewhere", () => {
    it("marks nothing in Advanced", async () => {
        await search(routerAdvanced, "flow")
        expect(screen.getByRole("option", { name: "Traffic flow" })).toBeInTheDocument()
        expect(screen.queryByText("Advanced")).not.toBeInTheDocument()
    })

    it("has no router settings on a VPN server", async () => {
        await search(serverEasy, "failover")
        expect(screen.queryByRole("option", { name: /failover/i })).not.toBeInTheDocument()
    })
})
