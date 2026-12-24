import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { MemoryRouter } from "react-router"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { FlowGraph } from "@/components/flow/flow-graph"
import { PEOPLE_AWAY, withPeopleAway } from "@/components/flow/people-away"
import i18n from "@/i18n"
import { ApiError } from "@/lib/api"
import type { FlowView } from "@/lib/types/flow"
import type { HomeVPNView } from "@/lib/types/home-vpn"
import TrafficFlowPage from "@/pages/router/flow"
import { answerApi } from "@/test/answers"
import {
    viewAddressChanged, viewFailed, viewLineDown, viewNotSetUp, viewOn, viewPortClosed, viewSettingUp, viewSwitchedOff, viewVPNDown, viewVPS, viewVPSDown,
} from "@/test/fixtures/home-vpn"
import { routerAdvanced } from "@/test/fixtures/setup"

const flow: FlowView = {
    generated_unix: 1_800_000_000,
    nodes: [
        { id: "src-lan", kind: "source", label: "LAN clients", status: "ok" },
        { id: "src-xray", kind: "source", label: "xray clients", status: "ok" },
    ],
    edges: [],
    mismatches: [],
    counters: {},
}
const added = (view: HomeVPNView) => {
    const all = withPeopleAway(flow, view)
    return { node: all.nodes.find((n) => n.id === PEOPLE_AWAY)!, edge: all.edges.find((e) => e.from === PEOPLE_AWAY)! }
}

beforeEach(() => vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} }))
afterEach(async () => {
    await i18n.changeLanguage("en")
    vi.unstubAllGlobals()
})

describe("people away, on the network map", () => {
    it("come in before Xray, over their way", () => {
        const { node, edge } = added(viewOn)
        expect(node).toMatchObject({ label: "People away", sublabel: "2 of 3 connected", status: "ok" })
        expect(node.hint).toBeUndefined()
        expect(edge).toMatchObject({ to: "src-xray", status: "ok", label: "public IP" })
        expect(node.detail![0].lines).toEqual(["203.0.113.57:443", "line enp1s0", "modem panel, outside reached", "site www.example.org"])

        const vps = added(viewVPS)
        expect(vps.edge.label).toBe("VPS")
        expect(vps.node.detail![0].lines).toContain("vps 192.0.2.45, node 12, connected since 2026-12-20T08:00:00Z")
    })

    it.each<[string, HomeVPNView, string, string]>([
        ["a VPN that is down", viewVPNDown, "warn", "ok"],
        ["an address that changed", viewAddressChanged, "warn", "ok"],
        ["a line that is down", viewLineDown, "down", "down"],
        ["a VPS that is silent", viewVPSDown, "down", "down"],
        ["a closed port", viewPortClosed, "down", "down"],
        ["a VPN server that is off", viewSwitchedOff, "off", "ghost"],
    ])("show %s, and say why", (_, view, status, edge) => {
        const seen = added(view)
        expect(seen.node.status).toBe(status)
        expect(seen.edge.status).toBe(edge)
        expect(seen.node.hint).toBeTruthy()
    })

    it("read from right to left in Persian, on a map that runs from left to right", async () => {
        await i18n.changeLanguage("fa")
        const { node, edge } = added({ ...viewOn, connected: 12, people: Array.from({ length: 14 }, () => viewOn.people[0]) })
        for (const text of [node.label, node.sublabel!, edge.label!]) expect(text).toMatch(/^\u2067.+\u2069$/)
        // the map cuts anything longer
        expect(node.sublabel!.length).toBeLessThanOrEqual(21)
    })

    it("aren't there before the VPN server is, or without Xray to come in on", () => {
        for (const view of [undefined, viewNotSetUp, viewSettingUp, viewFailed]) expect(withPeopleAway(flow, view)).toBe(flow)
        const bare = { ...flow, nodes: flow.nodes.slice(0, 1) }
        expect(withPeopleAway(bare, viewOn)).toBe(bare)
    })

    it("make the picture wider only when they are in it", () => {
        const box = (shown: FlowView) => {
            const { container, unmount } = render(<FlowGraph flow={shown} rates={{}} selected={null} onSelect={() => {}} trace={null} showDNS={false} />)
            const [x, , width] = container.querySelector("svg[role=group]")!.getAttribute("viewBox")!.split(" ").map(Number)
            const names = screen.getAllByRole("button").map((b) => b.getAttribute("aria-label"))
            unmount()
            return { x, right: x + width, names }
        }
        const without = box(flow), withThem = box(withPeopleAway(flow, viewOn))
        expect(without.x).toBe(0)
        expect(withThem.x).toBeLessThan(0)
        expect(withThem.right).toBe(without.right)
        expect(withThem.names).toContain("People away")
    })
})

describe("the network map page", () => {
    const open = (home: unknown) => {
        const api = answerApi(routerAdvanced, { "GET /network/flow": flow, "GET /network/flow/conns": { flows: [], total: 0, acct_enabled: true }, "GET /network/flow/events": [], "GET /home-vpn": home })
        render(
            <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
                <MemoryRouter><TrafficFlowPage /></MemoryRouter>
            </QueryClientProvider>,
        )
        return api
    }

    it("opens what is known about people away", async () => {
        open(viewPortClosed)
        await userEvent.click(await screen.findByRole("button", { name: "People away" }))
        const panel = await screen.findByRole("dialog", { name: "People away" })
        expect(within(panel).getByText(/203\.0\.113\.57:443/)).toBeVisible()
        expect(within(panel).getByText(/closed/)).toBeVisible()
    })

    it("stays as it was when the VPN server can't be read", async () => {
        const { calls } = open(new ApiError("Not found", undefined, 404))
        expect(await screen.findByRole("button", { name: "xray clients" })).toBeVisible()
        await waitFor(() => expect(calls.map((c) => c.key)).toContain("GET /home-vpn"))
        expect(screen.queryByRole("button", { name: "People away" })).not.toBeInTheDocument()
    })
})
