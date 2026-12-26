import { render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { createMemoryRouter, RouterProvider } from "react-router"
import { ConfirmDialogProvider } from "@/components/ui/confirm-dialog"
import type { ApiError } from "@/lib/api"
import type { SetupView } from "@/lib/types/setup"
import { VpnRedirect } from "@/components/router/router-redirect"
import DNSPage from "@/pages/dns"
import LANPage from "@/pages/lan"
import VPNServerPage from "@/pages/vpn-server"
import WANPage from "@/pages/wan"
import WIFIPage from "@/pages/wifi"
import { answerApi } from "./answers"
import { networkAnswers } from "./fixtures/network"

const PAGES = { "/wan": WANPage, "/lan": LANPage, "/dns": DNSPage, "/wifi": WIFIPage, "/vpn": VpnRedirect, "/vpn-server": VPNServerPage }

/** Opens WAN, LAN, DNS, WIFI or the VPN server over a router that answers what the test says. */
export async function openRouterPage(path: string, view: SetupView | ApiError, answers: Record<string, unknown> = {}) {
    localStorage.setItem("nasnet-panel.mode", JSON.stringify(view))
    const api = answerApi(view, { ...networkAnswers, ...answers })
    const router = createMemoryRouter([
        ...Object.entries(PAGES).map(([at, Page]) => ({ path: at, element: <ConfirmDialogProvider><Page /></ConfirmDialogProvider> })),
        { path: "*", element: <p>Another page</p> },
    ], { initialEntries: [path] })
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(
        <QueryClientProvider client={client}>
            <RouterProvider router={router} />
        </QueryClientProvider>,
    )
    await screen.findByRole("heading", { level: 1 })
    return { ...api, router, client, user: userEvent.setup() }
}
