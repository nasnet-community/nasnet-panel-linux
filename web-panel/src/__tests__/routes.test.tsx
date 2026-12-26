import { act } from "react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { cleanup, configure, render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { RouterProvider, useNavigate } from "react-router"
import { ThemeProvider } from "@/components/providers/theme-provider"
import { ApiError } from "@/lib/api"
import { useSetWizard } from "@/lib/queries"
import type { SetupView } from "@/lib/types/setup"
import { router } from "@/routes"
import { useAuthStore } from "@/store/auth-store"
import { answerApi } from "@/test/answers"
import { viewOn } from "@/test/fixtures/home-vpn"
import {
    routerAdvanced, routerEasy, routerInProgress, routerNew, routerSkipped, serverAdvanced, serverEasy, serverNew,
} from "@/test/fixtures/setup"

// The first page of each kind loads its code, which can be slow on a busy machine.
configure({ asyncUtilTimeout: 5000 })
vi.setConfig({ testTimeout: 15000 })

vi.mock("@/pages/dashboard", () => ({ default: () => <p>Dashboard page</p> }))
vi.mock("@/pages/wan", () => ({ default: () => <p>WAN page</p> }))
vi.mock("@/pages/lan", () => ({ default: () => <p>LAN page</p> }))
vi.mock("@/pages/wifi", () => ({ default: () => <p>WIFI page</p> }))
vi.mock("@/pages/vpn", () => ({ default: () => <p>VPN page</p> }))
vi.mock("@/pages/vpn-server", () => ({ default: () => <p>VPN server page</p> }))
vi.mock("@/pages/router/flow", () => ({ default: () => <p>Flow page</p> }))
vi.mock("@/pages/nodes", () => ({ default: () => <p>Nodes page</p> }))
vi.mock("@/pages/nodes/[id]", () => ({ default: () => <p>Node page</p> }))
vi.mock("@/pages/server", () => ({ default: () => <p>Server page</p> }))
vi.mock("@/pages/setup/router", () => ({ default: () => <Wizard name="Router wizard" /> }))
vi.mock("@/pages/setup/server", () => ({ default: () => <Wizard name="Server wizard" /> }))

/** Ends the way the real ones do: saves, then leaves for the dashboard. */
function Wizard({ name }: { name: string }) {
    const navigate = useNavigate()
    const save = useSetWizard()
    const end = (wizard: "skipped" | "done") => save.mutate({ wizard }, { onSuccess: () => navigate("/dashboard") })
    return <><p>{name}</p><button onClick={() => end("skipped")}>Skip</button><button onClick={() => end("done")}>Finish</button></>
}

const nodes = { "GET /nodes": [{ id: 4, name: "Berlin", connect_mode: "direct" }, { id: 7, name: "This router", connect_mode: "local" }] }

function mount() {
    render(
        <ThemeProvider>
            <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
                <RouterProvider router={router} />
            </QueryClientProvider>
        </ThemeProvider>,
    )
}

async function open(path: string, view: SetupView | ApiError = routerEasy, state?: unknown, answers: Record<string, unknown> = {}) {
    const api = answerApi(view, { ...nodes, ...answers })
    await act(() => router.navigate(path, { state }))
    mount()
    return api
}
const at = () => { const { pathname, search, hash } = router.state.location; return pathname + search + hash }

beforeEach(() => {
    localStorage.clear()
    vi.stubGlobal("EventSource", class { static OPEN = 1; close() {} addEventListener() {} })
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} })
    useAuthStore.setState({ user: { id: 1, username: "admin" } as never, isAuthenticated: true, isLoading: false })
})
afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
})

describe("the wizard", () => {
    it.each([
        ["not started", routerNew, "Router wizard"], ["in progress", routerInProgress, "Router wizard"], ["not started, VPN server", serverNew, "Server wizard"],
    ])("opens instead of the dashboard while %s", async (_, view, wizard) => {
        await open("/dashboard", view)
        expect(await screen.findByText(wizard)).toBeVisible()
        expect(at()).toBe("/setup")
        expect(screen.queryByRole("navigation")).not.toBeInTheDocument()
    })

    it.each([["skipped", routerSkipped], ["done", routerEasy]])("never opens when %s", async (_, view) => {
        await open("/dashboard", view)
        expect(await screen.findByText("Dashboard page")).toBeVisible()
        expect(at()).toBe("/dashboard")
    })

    it.each(["Skip", "Finish"])("isn't opened again after %s", async (button) => {
        await open("/dashboard", routerNew)
        await userEvent.click(await screen.findByRole("button", { name: button }))
        expect(await screen.findByText("Dashboard page")).toBeVisible()
        expect(at()).toBe("/dashboard")
    })

    it("leaves the other pages alone", async () => {
        await open("/wan", routerNew)
        expect(await screen.findByText("WAN page")).toBeVisible()
    })

    it("opens after login, whatever page the login was for", async () => {
        await open("/wan", routerNew, { afterLogin: true })
        expect(await screen.findByText("Router wizard")).toBeVisible()
    })

    it("can be run again when it is done", async () => {
        await open("/setup", routerEasy)
        expect(await screen.findByText("Router wizard")).toBeVisible()
        expect(at()).toBe("/setup")
    })

    it("doesn't exist on an older backend, which looks like Advanced", async () => {
        await open("/setup", new ApiError("not found", undefined, 404))
        expect(await screen.findByText("Dashboard page")).toBeVisible()
        expect(at()).toBe("/dashboard")
        expect(screen.getByRole("link", { name: "Certificates" })).toBeVisible()
    })
})

describe("signing in", () => {
    it("leads a new panel to its wizard", async () => {
        useAuthStore.setState({ user: null, isAuthenticated: false, isLoading: false })
        answerApi(routerNew, { "POST /auth/admin-login": { user: { id: 1, username: "admin" }, expires_at: "" } })
        await act(() => router.navigate("/login?callbackUrl=%2Fwan"))
        mount()
        await userEvent.type(await screen.findByLabelText("Username"), "admin")
        await userEvent.type(screen.getByLabelText("Password"), "secret-pass")
        await userEvent.click(screen.getByRole("button", { name: "Sign in" }))
        expect(await screen.findByText("Router wizard")).toBeVisible()
    })
})

describe("old addresses", () => {
    it.each([
        ["/router", "/wan"], ["/router?tab=ports", "/wan"], ["/router?tab=lan", "/lan"], ["/router?tab=wifi", "/wifi"],
        ["/router?tab=vpn", "/wan#vpn"], ["/vpn", "/wan#vpn"], ["/vpn?add=1", "/wan?add=vpn#vpn"], ["/router?tab=forwards", "/lan#forwards"], ["/router?tab=lan&q=tv", "/lan?q=tv"],
        ["/router?tab=gone", "/wan"], ["/network", "/wan"], ["/network?tab=vpn", "/wan#vpn"], ["/network/flow?dst=1.1.1.1", "/router/flow?dst=1.1.1.1"],
    ])("%s goes to %s", async (from, to) => {
        await open(from)
        await waitFor(() => expect(at()).toBe(to))
    })
})

describe("/server", () => {
    it.each([
        ["the Server page in Easy on a VPN server", "/server", serverEasy, "/server", "Server page"],
        ["the built-in node when a tab is named", "/server?tab=network", serverEasy, "/nodes/7?tab=network", "Node page"],
        ["the built-in node in Advanced on a VPN server", "/server", serverAdvanced, "/nodes/7", "Node page"],
        ["the built-in node in Easy on a router", "/server?tab=logs", routerEasy, "/nodes/7?tab=logs", "Node page"],
        ["the built-in node in Advanced on a router", "/server", routerAdvanced, "/nodes/7", "Node page"],
    ])("is %s", async (_, from, view, to, page) => {
        await open(from, view)
        expect(await screen.findByText(page)).toBeVisible()
        expect(at()).toBe(to)
    })
})

describe("/vpn-server", () => {
    it.each([["Easy", routerEasy], ["Advanced", routerAdvanced]])("has its tab in %s while there is one", async (_, view) => {
        await open("/vpn-server", view, undefined, { "GET /home-vpn": viewOn })
        expect(await screen.findByText("VPN server page")).toBeVisible()
        expect(await screen.findByRole("link", { name: "VPN server" })).toHaveAttribute("aria-current", "page")
        expect(screen.queryByRole("note")).not.toBeInTheDocument()
    })

    it("opens without a tab before it is set up", async () => {
        const { sent } = await open("/vpn-server")
        expect(await screen.findByText("VPN server page")).toBeVisible()
        await waitFor(() => expect(sent("GET /home-vpn")).toHaveLength(1))
        expect(screen.queryByRole("link", { name: "VPN server" })).not.toBeInTheDocument()
    })
})

describe("an Advanced page opened in Easy", () => {
    it("works, and says what it is", async () => {
        const { sent } = await open("/nodes", routerEasy)
        expect(await screen.findByText("Nodes page")).toBeVisible()
        expect(screen.getByRole("note")).toHaveTextContent("NodesThis is an Advanced page.")
        await userEvent.click(screen.getByRole("button", { name: "Switch to Advanced" }))
        await waitFor(() => expect(screen.queryByRole("note")).not.toBeInTheDocument())
        expect(sent("PUT /setup/mode")).toEqual([{ mode: "advanced" }])
        expect(screen.getByText("Nodes page")).toBeVisible()
        expect(screen.getByRole("link", { name: "Nodes" })).toHaveAttribute("aria-current", "page")
    })

    it("has no line in Advanced, nor on an Easy page", async () => {
        await open("/nodes", routerAdvanced)
        expect(await screen.findByText("Nodes page")).toBeVisible()
        expect(screen.queryByRole("note")).not.toBeInTheDocument()
        cleanup()
        await open("/wan", routerEasy)
        expect(await screen.findByText("WAN page")).toBeVisible()
        expect(screen.queryByRole("note")).not.toBeInTheDocument()
    })
})
