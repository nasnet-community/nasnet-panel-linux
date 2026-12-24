import { act, cleanup, render } from "@testing-library/react"
import { QueryClient, QueryClientProvider, QueryObserver } from "@tanstack/react-query"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { MemoryRouter } from "react-router"
import { EventsProvider } from "../events-provider"
import { queryKeys } from "@/lib/queries/keys"
import { toast } from "@/lib/toast"
import type { HomeVPNView } from "@/lib/types/home-vpn"
import { viewNotSetUp, viewOn, viewOwnDomain, viewSwitchedOff, viewVPS } from "@/test/fixtures/home-vpn"

vi.mock("@/lib/toast", () => ({ toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), dismiss: vi.fn(), custom: vi.fn() } }))

class MockEventSource {
    static OPEN = 1
    static instances: MockEventSource[] = []
    readyState = 0
    onopen: (() => void) | null = null
    onerror: (() => void) | null = null
    listeners = new Map<string, (event: { data: string }) => void>()
    close = vi.fn(() => { this.readyState = 2 })
    constructor() { MockEventSource.instances.push(this) }
    addEventListener(type: string, callback: (event: { data: string }) => void) { this.listeners.set(type, callback) }
    open() { this.readyState = MockEventSource.OPEN; this.onopen?.() }
    emit(type: string, payload: unknown) {
        this.listeners.get(type)?.({ data: JSON.stringify({ type, payload }) })
    }
}

let client: QueryClient
let unsubscribe: Array<() => void>

function observe(key: readonly unknown[]) {
    client.setQueryData(key, { value: 1 })
    const fetch = vi.fn(async () => ({ value: 2 }))
    const observer = new QueryObserver(client, { queryKey: key, queryFn: fetch, staleTime: Infinity })
    unsubscribe.push(observer.subscribe(() => {}))
    return fetch
}

beforeEach(() => {
    vi.useFakeTimers()
    vi.stubGlobal("EventSource", MockEventSource)
    MockEventSource.instances = []
    client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } })
    unsubscribe = []
})

afterEach(() => {
    cleanup()
    unsubscribe.forEach((stop) => stop())
    client.clear()
    vi.clearAllTimers()
    vi.useRealTimers()
    vi.unstubAllGlobals()
})

function mount() {
    return render(<MemoryRouter><QueryClientProvider client={client}><EventsProvider><div /></EventsProvider></QueryClientProvider></MemoryRouter>)
}

const stats = { node_id: 1, online_users: 4, cpu_percent: 23, total_uplink: 100, total_downlink: 200 }

describe("telemetry event freshness", () => {
    it("patches node caches immediately and refreshes only live dashboard data once per burst", async () => {
        const dashboard = observe(queryKeys.dashboardStats())
        const online = observe(queryKeys.onlineUsers())
        const ips = observe(queryKeys.onlineUsersWithIPs())
        const history = observe(queryKeys.onlineUsersHistory(15))
        client.setQueryData(queryKeys.nodeStats(1), { online_users: 0 })
        client.setQueryData(queryKeys.nodeStatsBulk([1]), { "1": { stats: { online_users: 0 } } })
        mount()
        const stream = MockEventSource.instances[0]
        act(() => { stream.emit("node.stats_updated", stats); stream.emit("node.stats_updated", stats) })
        expect(client.getQueryData(queryKeys.nodeStats(1))).toMatchObject({ online_users: 4, cpu_percent: 23 })
        expect(client.getQueryData(queryKeys.nodeStatsBulk([1]))).toMatchObject({ "1": { stats: { online_users: 4 } } })
        expect(dashboard).not.toHaveBeenCalled()
        await act(async () => { await vi.advanceTimersByTimeAsync(3000) })
        expect(dashboard).toHaveBeenCalledOnce()
        expect(online).toHaveBeenCalledOnce()
        expect(ips).toHaveBeenCalledOnce()
        expect(history).not.toHaveBeenCalled()
    })

    it("does not starve dashboard refresh during continuous node events", async () => {
        const dashboard = observe(queryKeys.dashboardStats())
        mount()
        const stream = MockEventSource.instances[0]
        for (let i = 0; i < 6; i++) {
            act(() => stream.emit("node.stats_updated", stats))
            await act(async () => { await vi.advanceTimersByTimeAsync(1000) })
        }
        expect(dashboard).toHaveBeenCalledTimes(2)
    })

    it("catches up subscription and dashboard state after reconnect", async () => {
        const dashboard = observe(queryKeys.dashboardStats())
        const subs = observe(queryKeys.subscriptionCounts())
        mount()
        act(() => MockEventSource.instances[0].onerror?.())
        await act(async () => { await vi.advanceTimersByTimeAsync(5000) })
        await act(async () => MockEventSource.instances[1].open())
        expect(dashboard).toHaveBeenCalledOnce()
        expect(subs).toHaveBeenCalledOnce()
    })

    it("refreshes live state for server online/offline transitions", async () => {
        const dashboard = observe(queryKeys.dashboardStats())
        mount()
        const stream = MockEventSource.instances[0]
        await act(async () => stream.emit("node.offline", { node_id: 1, node_name: "node" }))
        await act(async () => stream.emit("node.online", { node_id: 1, node_name: "node" }))
        expect(dashboard).toHaveBeenCalledTimes(2)
    })

    it("keeps servers out of the messages in Easy mode of a router", async () => {
        mount()
        const stream = MockEventSource.instances[0]
        const comeAndGo = () => act(async () => {
            stream.emit("node.offline", { node_id: 2, node_name: "VPS in Iran" })
            stream.emit("node.online", { node_id: 2, node_name: "VPS in Iran" })
            stream.emit("system.alert", { level: "warning", title: "Reverse tunnel down", message: "" })
        })
        vi.mocked(toast.success).mockClear()
        vi.mocked(toast.error).mockClear()
        vi.mocked(toast.warning).mockClear()
        client.setQueryData(queryKeys.setupView(), { role: "router", mode: "easy" })
        await comeAndGo()
        expect(toast.success).not.toHaveBeenCalled()
        expect(toast.error).not.toHaveBeenCalled()
        expect(toast.warning).not.toHaveBeenCalled()
        for (const view of [{ role: "router", mode: "advanced" }, { role: "server", mode: "easy" }]) {
            client.setQueryData(queryKeys.setupView(), view)
            await comeAndGo()
        }
        expect(toast.success).toHaveBeenCalledTimes(2)
        expect(toast.error).toHaveBeenCalledTimes(2)
        expect(toast.warning).toHaveBeenCalledTimes(2)
    })

    it("tells the dashboard of people and nodes, once for many at a time", async () => {
        const overview = observe(queryKeys.serverOverview())
        const events = observe([...queryKeys.setup, "events-feed", 10])
        const routerEvents = observe([...queryKeys.network, "events-feed", 10])
        const setup = observe(queryKeys.setupView())
        mount()
        const stream = MockEventSource.instances[0]
        for (const type of ["subscription.created", "subscription.expired", "account.data_exhausted", "node.offline"]) act(() => stream.emit(type, { node_name: "node" }))
        await act(async () => { await vi.advanceTimersByTimeAsync(3000) })
        expect(overview).toHaveBeenCalledOnce()
        expect(events).toHaveBeenCalledOnce()
        expect(routerEvents).toHaveBeenCalledOnce()
        expect(setup).not.toHaveBeenCalled()
    })

    it("follows a mode or setup change made in another browser", async () => {
        const setup = observe(queryKeys.setupView())
        const network = observe(queryKeys.networkOverview())
        mount()
        const stream = MockEventSource.instances[0]
        await act(async () => stream.emit("setup.changed", {}))
        expect(setup).toHaveBeenCalledOnce()
        expect(network).not.toHaveBeenCalled()
        await act(async () => stream.emit("vpn.nasnet", {}))
        expect(network).toHaveBeenCalledOnce()
    })

    it("says when the public address changed, and reads the ports and the VPN server again", async () => {
        const ports = observe(queryKeys.networkPortMapStatus())
        const vpnServer = observe(queryKeys.homeVPNView())
        mount()
        await act(async () => MockEventSource.instances[0].emit("portmap.outside_changed", { if_name: "enp1s0", old: "203.0.113.57", external: "203.0.113.91" }))
        expect(toast.warning).toHaveBeenCalledWith("Your public address is now 203.0.113.91", expect.objectContaining({ description: "Links with the old address stop working." }))
        expect(ports).toHaveBeenCalledOnce()
        expect(vpnServer).toHaveBeenCalledOnce()
    })

    it("asks for new codes when the home got a new address, unless a domain follows it", async () => {
        const view = observe(queryKeys.homeVPNView())
        const run = observe(queryKeys.homeVPNRun())
        mount()
        const change = { from: "203.0.113.57", to: "203.0.113.91" }
        vi.mocked(toast.warning).mockClear()
        await act(async () => MockEventSource.instances[0].emit("home_vpn.address_changed", { ...change, own_domain: true }))
        expect(toast.warning).not.toHaveBeenCalled()
        expect(view).toHaveBeenCalledOnce()
        await act(async () => MockEventSource.instances[0].emit("home_vpn.address_changed", { ...change, own_domain: false }))
        expect(toast.warning).toHaveBeenCalledExactlyOnceWith("Your home got a new address", expect.objectContaining({ description: "Everyone needs a new QR code." }))
        expect(view).toHaveBeenCalledTimes(2)
        expect(run).toHaveBeenCalledTimes(2)
    })

    describe("one change of address, told twice", () => {
        const modem = { if_name: "enp1s0", old: "203.0.113.57", external: "203.0.113.91" }
        const home = { from: modem.old, to: modem.external, own_domain: false }
        const HOME = "Your home got a new address"
        const MODEM = "Your public address is now 203.0.113.91"
        const said = () => vi.mocked(toast.warning).mock.calls.map(([text]) => text)
        const emit = (type: string, payload: unknown) => act(async () => MockEventSource.instances[0].emit(type, payload))
        const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
        const open = (view: HomeVPNView = viewOn) => {
            vi.mocked(toast.warning).mockClear()
            vi.mocked(toast.dismiss).mockClear()
            client.setQueryData(queryKeys.homeVPNView(), view)
            return mount()
        }

        it("only the VPN server says it, though it looks twice first", async () => {
            open()
            await emit("portmap.outside_changed", modem)
            expect(said()).toEqual([])
            await wait(15_000)
            await emit("home_vpn.address_changed", home)
            await wait(120_000)
            expect(said()).toEqual([HOME])
        })

        it("only the VPN server says it when it was first", async () => {
            open()
            await emit("home_vpn.address_changed", home)
            await wait(100_000)
            await emit("portmap.outside_changed", modem)
            await wait(120_000)
            expect(said()).toEqual([HOME])
        })

        it("takes the other one back when the page didn't know of the VPN server", async () => {
            open(viewNotSetUp)
            await emit("portmap.outside_changed", modem)
            expect(said()).toEqual([MODEM])
            await emit("home_vpn.address_changed", home)
            expect(toast.dismiss).toHaveBeenCalledWith("portmap-outside-enp1s0")
        })

        it("still tells it when the VPN server has nothing to say", async () => {
            open()
            await emit("portmap.outside_changed", modem)
            await wait(45_000)
            expect(said()).toEqual([MODEM])
        })

        it.each<[string, HomeVPNView]>([["an own domain", viewOwnDomain], ["a VPS", viewVPS], ["one that is off", viewSwitchedOff], ["another line", { ...viewOn, line: { label: "Office", if_name: "enp2s0" } }]])(
            "tells it at once with %s", async (_, view) => {
                open(view)
                await emit("portmap.outside_changed", modem)
                expect(said()).toEqual([MODEM])
            })

        it("tells the next change, also back to the old address", async () => {
            open()
            await emit("home_vpn.address_changed", home)
            await emit("portmap.outside_changed", { ...modem, old: modem.external, external: modem.old })
            await wait(45_000)
            expect(said()).toEqual([HOME, "Your public address is now 203.0.113.57"])
        })

        it("says nothing any more after the page is closed", async () => {
            const page = open()
            await emit("portmap.outside_changed", modem)
            page.unmount()
            await wait(120_000)
            expect(said()).toEqual([])
        })
    })

    it("cancels a scheduled burst refresh on unmount", async () => {
        const dashboard = observe(queryKeys.dashboardStats())
        const view = mount()
        act(() => MockEventSource.instances[0].emit("node.stats_updated", stats))
        view.unmount()
        await act(async () => { await vi.advanceTimersByTimeAsync(10_000) })
        expect(dashboard).not.toHaveBeenCalled()
    })
})
