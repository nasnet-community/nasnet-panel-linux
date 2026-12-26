import { QueryClientProvider } from "@tanstack/react-query"
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { MemoryRouter } from "react-router"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import i18n from "@/i18n"
import { fakeMotion, ghosts } from "@/components/motion/__tests__/fake"
import { ApiError } from "@/lib/api"
import { toast } from "@/lib/toast"
import DashboardPage from "@/pages/dashboard"
import { answerApi } from "@/test/answers"
import {
    viewAddressChanged, viewFailed, viewNeedsLogin, viewOn, viewPortClosed, viewSettingUp, viewSwitchedOff, viewVPS,
} from "@/test/fixtures/home-vpn"
import { networkState } from "@/test/fixtures/network"
import {
    NOW, blockedSites, historyVPNDown, overviewNotSetUp, overviewTwoVPNs, overviewVPNDown, overviewWorking, routerAdvanced, routerEasy, routerSkipped, serverOverviewGood,
} from "@/test/fixtures/setup"
import { show } from "./render"

const missing = new ApiError("Not found", undefined, 404)
const down = { "GET /network/overview": overviewVPNDown, "GET /network/history": historyVPNDown }

beforeEach(() => {
    localStorage.clear()
    // Only the date: the page ticks on by itself.
    vi.useFakeTimers({ now: Date.parse(NOW), toFake: ["Date"] })
    vi.spyOn(toast, "success")
    vi.spyOn(toast, "error")
})
afterEach(async () => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    await i18n.changeLanguage("en")
})

describe("a router with a VPN server", () => {
    const withView = (view: unknown, answers = {}) => {
        const api = answerApi(routerEasy, { "GET /home-vpn": view, ...answers })
        return { ...api, ...show(<DashboardPage />) }
    }
    const row = () => screen.findByRole("link", { name: /^VPN server/ })

    it("has a row for the people away from home, for both ways", async () => {
        for (const view of [viewOn, viewVPS]) {
            const { unmount } = withView(view)
            expect(await row()).toHaveAttribute("href", "/vpn-server")
            expect(await row()).toHaveAccessibleName(/2 of 3 people connected.*Working.*5\.8 Mb\/s/)
            expect(screen.getByRole("heading", { level: 1, name: "Everything is working" })).toBeInTheDocument()
            unmount()
        }
    })

    it("keeps the row while it is off", async () => {
        withView(viewSwitchedOff)
        expect(await row()).toHaveAccessibleName(/Nobody can connect from outside.*Off/)
    })

    it("has no row without one, with an older panel or after an error", async () => {
        for (const view of [undefined, missing, new ApiError("Broken", undefined, 500)]) {
            const { calls, unmount } = view ? withView(view) : (() => ({ ...answerApi(routerEasy), ...show(<DashboardPage />) }))()
            await screen.findByRole("heading", { level: 1, name: "Everything is working" })
            await waitFor(() => expect(calls.some((c) => c.key === "GET /home-vpn")).toBe(true))
            expect(screen.queryByText("VPN server")).not.toBeInTheDocument()
            unmount()
        }
    })

    it.each([
        ["still runs", viewSettingUp, "The VPN server is being set up. This goes on by itself.", "See how far it is"],
        ["stopped", viewFailed, "Setup of the VPN server stopped before the end.", "See why"],
        ["waits for a login", viewNeedsLogin, "Sign in to the VPS again, then setup of the VPN server goes on.", "Sign in"],
    ])("says above the page that its setup %s", async (_, view, text, link) => {
        withView(view)
        const band = (await screen.findByText(text)).parentElement!
        expect(within(band).getByRole("link", { name: link })).toHaveAttribute("href", "/vpn-server")
        // One place says it.
        expect(screen.queryByRole("link", { name: /^VPN server/ })).not.toBeInTheDocument()
    })

    it("takes the band away when the setup is done", async () => {
        let view = viewSettingUp
        const { client } = withView(() => view)
        await screen.findByText(/^The VPN server is being set up/)
        view = viewOn
        await act(() => client.invalidateQueries())
        expect(await row()).toBeInTheDocument()
        expect(screen.queryByRole("link", { name: "See how far it is" })).not.toBeInTheDocument()
    })

    it("leads to the new codes after the address changed", async () => {
        withView(viewAddressChanged)
        expect(await screen.findByRole("heading", { level: 1, name: "3 people need a new code" })).toBeInTheDocument()
        expect(screen.getByRole("link", { name: "Show the new codes" })).toHaveAttribute("href", "/vpn-server")
        expect(screen.getByText("Kids tablet")).toBeInTheDocument()
    })

    it("leads to its tab when the port is closed", async () => {
        withView(viewPortClosed)
        expect(await screen.findByRole("heading", { level: 1, name: "Nobody away from home can connect" })).toBeInTheDocument()
        expect(screen.getByRole("link", { name: "Open VPN server" })).toHaveAttribute("href", "/vpn-server")
    })

    it("isn't asked for before the router is set up", async () => {
        const { calls } = withView(viewOn, { "GET /network/overview": overviewNotSetUp })
        await screen.findByRole("heading", { level: 1, name: "This router isn’t set up yet" })
        expect(calls.some((c) => c.key === "GET /home-vpn")).toBe(false)
    })

    it("speaks Persian", async () => {
        await i18n.changeLanguage("fa")
        withView(viewOn)
        expect(await screen.findByRole("link", { name: /^سرور VPN.*2 نفر از 3 نفر وصل هستند.*کار می کند/ })).toBeInTheDocument()
    })
})

describe("a router that works", () => {
    it("shows both paths, the busiest devices and today", async () => {
        answerApi(routerEasy)
        show(<DashboardPage />)
        expect(await screen.findByRole("heading", { level: 1, name: "Everything is working" })).toBeInTheDocument()
        expect(screen.getByRole("link", { name: /Domestic sites.*Home fiber.*Working.*14 ms/ })).toHaveAttribute("href", "/wan")
        expect(screen.getByRole("link", { name: /Foreign sites.*NasNet VPN over Starlink.*Working/ })).toHaveAttribute("href", "/wan#vpn")
        expect(screen.getByText("Kids tablet")).toBeInTheDocument()
        expect(screen.queryByText("Printer")).not.toBeInTheDocument()
        expect(await screen.findByRole("group", { name: /^Traffic by the hour today/ })).toBeInTheDocument()
        expect(screen.getByRole("img", { name: "Domestic sites: No breaks" })).toBeInTheDocument()
    })

    it("doesn't send anybody to a Wi-Fi that isn't there", async () => {
        const home = { ...overviewWorking.home, wired: 0, wifi: 0, devices: [], wifi_live: { state: "failed" as const, reason: "not_started" as const, network: "" } }
        answerApi(routerEasy, { "GET /network/overview": { ...overviewWorking, home } })
        const first = show(<DashboardPage />)
        expect(await screen.findByRole("heading", { level: 1, name: "Home Wi-Fi isn’t working" })).toBeInTheDocument()
        expect(screen.getByText("Plug a cable into a home port.")).toBeInTheDocument()
        first.unmount()
        answerApi(routerEasy, { ...down, "GET /network/overview": { ...overviewVPNDown, home } })
        show(<DashboardPage />)
        expect(await screen.findByRole("link", { name: /Home network.*0 by cable, Rahimi Home isn’t working/ })).toBeInTheDocument()
    })

    it("can keep a change that still waits", async () => {
        const state = { ...networkState, pending_plan_id: 8, confirm_seconds_left: 60, last_apply_id: 8, last_apply_phase: "applied" }
        const { sent } = answerApi(routerEasy, { "GET /network/state": state, "POST /network/confirm": null })
        show(<DashboardPage />)
        fireEvent.click(await screen.findByRole("button", { name: "Keep it" }))
        await waitFor(() => expect(sent("POST /network/confirm")).toEqual([{ plan_id: 8 }]))
    })

    it("keeps the tables for Advanced", async () => {
        answerApi(routerEasy)
        const { unmount } = show(<DashboardPage />)
        await screen.findByRole("region", { name: "Today" })
        expect(screen.queryByRole("table")).not.toBeInTheDocument()
        unmount()
        answerApi(routerAdvanced, { "GET /network/overview": overviewTwoVPNs })
        show(<DashboardPage />)
        const pool = await screen.findByRole("table", { name: "VPN pool" })
        expect(within(pool).getByRole("row", { name: /NasNet VPN.*In use.*96%/ })).toBeInTheDocument()
        expect(within(pool).getByRole("row", { name: /Frankfurt.*Ready, spare/ })).toBeInTheDocument()
        expect(screen.getByRole("table", { name: "Ports" })).toBeInTheDocument()
    })

    it("shows people and nodes of a router that has them", async () => {
        answerApi(routerAdvanced)
        show(<DashboardPage />)
        expect(await screen.findByRole("link", { name: /Subscriptions.*31 people, 3 near the limit.*12 connected/ })).toHaveAttribute("href", "/subscriptions")
    })

    it("tells when somebody's time ends if that is all there is to tell", async () => {
        const people = { ...serverOverviewGood.people, attention: serverOverviewGood.people.attention.slice(0, 1) }
        answerApi(routerAdvanced, { "GET /setup/server/overview": { ...serverOverviewGood, people } })
        show(<DashboardPage />)
        expect(await screen.findByRole("link", { name: /Subscriptions.*31 people, 1 ends in 2 days/ })).toBeInTheDocument()
    })

    it("has blocked sites only when there are some", async () => {
        answerApi(routerAdvanced)
        const { unmount } = show(<DashboardPage />)
        expect(await screen.findByRole("link", { name: /Blocked sites.*mostly .*ads\.example\.com.*1,240 tries in 24 hours/ })).toHaveAttribute("href", "/access-logs")
        unmount()
        const { calls } = answerApi(routerAdvanced, { "GET /admin/analytics/blocked-domains": { ...blockedSites, domains: [], total_rejected: 0 } })
        show(<DashboardPage />)
        await screen.findByRole("link", { name: /Subscriptions/ })
        await waitFor(() => expect(calls.some((c) => c.key.endsWith("blocked-domains"))).toBe(true))
        expect(screen.queryByText("Blocked sites")).not.toBeInTheDocument()
    })

    it("lists the events it knows and leaves the others out", async () => {
        answerApi(routerAdvanced, { "GET /network/events-feed": [
            { at: "2026-12-22T03:12:00Z", kind: "vpn_stopped", text_key: "events.vpn_stopped", params: { vpn: "NasNet VPN", blocked: true } },
            { at: "2026-12-22T03:00:00Z", kind: "brand_new", text_key: "events.brand_new", params: {} },
        ] })
        show(<DashboardPage />)
        const events = await screen.findByRole("region", { name: "Recent events" })
        expect(await within(events).findAllByRole("listitem")).toHaveLength(1)
        expect(events).toHaveTextContent("NasNet VPN stopped answering, foreign sites blocked")
    })
})

describe("what moves", () => {
    it("lets the columns grow when their data comes, not when somebody comes back", async () => {
        const growing = (c: HTMLElement) => c.querySelectorAll("[data-bar].mo-grow").length
        answerApi(routerEasy)
        const { client, container, unmount } = show(<DashboardPage />)
        await screen.findByRole("group", { name: /^Traffic by the hour today/ })
        expect(growing(container)).toBeGreaterThan(0)
        unmount()
        const again = render(<QueryClientProvider client={client}><MemoryRouter><DashboardPage /></MemoryRouter></QueryClientProvider>)
        expect(screen.getByRole("group", { name: /^Traffic by the hour today/ })).toBeInTheDocument()
        expect(growing(again.container)).toBe(0)
    })

    it("takes the retry box away at once when the VPN is back, whatever still moves", async () => {
        const motion = fakeMotion()
        try {
            answerApi(routerEasy, down)
            const { client } = show(<DashboardPage />)
            expect(await screen.findByRole("timer")).toBeInTheDocument()
            answerApi(routerEasy)
            await act(() => client.refetchQueries())
            await screen.findByRole("heading", { level: 1, name: "Everything is working" })
            expect(ghosts().length).toBeGreaterThan(0)
            expect(screen.queryByRole("timer")).not.toBeInTheDocument()
            expect(screen.queryByRole("link", { name: "Use my own VPN" })).not.toBeInTheDocument()
            act(motion.end)
            expect(ghosts()).toHaveLength(0)
        } finally {
            motion.stop()
        }
    })
})

describe("the VPN doesn't answer", () => {
    it("counts down to the next try and then says it is trying", async () => {
        answerApi(routerEasy, down)
        show(<DashboardPage />)
        const timer = await screen.findByRole("timer")
        await waitFor(() => expect(timer).toHaveTextContent("Next try in 1 min 12 s"))
        vi.setSystemTime(Date.parse(NOW) + 20_000)
        await waitFor(() => expect(timer).toHaveTextContent("Next try in 52 s"), { timeout: 3000 })
        vi.setSystemTime(Date.parse(NOW) + 80_000)
        await waitFor(() => expect(timer).toHaveTextContent("Trying now"), { timeout: 3000 })
        expect(screen.getByText("It tries again every 2 minutes.")).toBeInTheDocument()
    })

    it("tries again on request and says so", async () => {
        const { sent } = answerApi(routerEasy, down)
        show(<DashboardPage />)
        fireEvent.click(await screen.findByRole("button", { name: "Try now" }))
        await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Trying the NasNet VPN again"))
        expect(sent("POST /network/vpn/retry")).toHaveLength(1)
    })

    it("tells why a try didn't start", async () => {
        answerApi(routerEasy, { ...down, "POST /network/vpn/retry": new ApiError("No VPN is on", undefined, 409) })
        show(<DashboardPage />)
        fireEvent.click(await screen.findByRole("button", { name: "Try now" }))
        await waitFor(() => expect(toast.error).toHaveBeenCalledWith("No VPN is on"))
    })

    it("still offers a try when no next one is planned", async () => {
        answerApi(routerEasy, { ...down, "GET /network/overview": { ...overviewVPNDown, vpn_retry: null } })
        show(<DashboardPage />)
        expect(await screen.findByRole("timer")).toHaveTextContent("Waiting for an answer")
        expect(screen.getByRole("button", { name: "Try now" })).toBeEnabled()
    })

    it("leads to the page where a VPN is added", async () => {
        answerApi(routerEasy, down)
        show(<DashboardPage />)
        expect(await screen.findByRole("link", { name: "Use my own VPN" })).toHaveAttribute("href", "/wan?add=vpn#vpn")
        expect(await screen.findByRole("img", { name: /^Foreign sites: .*Blocked since/ })).toBeInTheDocument()
    })
})

describe("other states of a router", () => {
    it("leads back to the setup and to a backup when it was skipped", async () => {
        answerApi(routerSkipped, { "GET /network/overview": overviewNotSetUp })
        show(<DashboardPage />)
        expect(await screen.findByRole("link", { name: "Finish setup" })).toHaveAttribute("href", "/setup")
        expect(screen.getByRole("link", { name: "Restore a backup" })).toHaveAttribute("href", "/backup")
        expect(screen.queryByRole("region", { name: "Today" })).not.toBeInTheDocument()
    })

    it("shows the totals when the history is missing", async () => {
        answerApi(routerEasy, { "GET /network/history": missing })
        show(<DashboardPage />)
        const today = await screen.findByRole("region", { name: "Today" })
        expect(today).toHaveTextContent("26.4 GB down, 2.9 GB up")
        expect(within(today).queryByRole("group")).not.toBeInTheDocument()
    })

    it("falls back to people and servers on an older panel", async () => {
        answerApi(missing, {
            "GET /network/overview": missing,
            "GET /admin/dashboard": { online_users: 3, active_subscriptions: 8, expired_subscriptions: 0 },
            "GET /nodes": [{ id: 1, name: "Local", ip: "127.0.0.1", is_active: true, is_online: true }, { id: 2, name: "Amsterdam", ip: "192.0.2.18", is_active: true, is_online: false }],
        })
        show(<DashboardPage />)
        expect(await screen.findByRole("link", { name: /3 people connected/ })).toBeInTheDocument()
        expect(await screen.findByRole("link", { name: /Amsterdam.*Offline/ })).toHaveAttribute("href", "/nodes/2")
    })

    it("offers another try after an error, and keeps what it had", async () => {
        let broken = true
        answerApi(routerEasy, { "GET /network/overview": () => (broken ? new ApiError("The database is locked", undefined, 500) : overviewWorking) })
        const { client } = show(<DashboardPage />)
        expect(await screen.findByRole("alert")).toHaveTextContent("The database is locked")
        broken = false
        fireEvent.click(screen.getByRole("button", { name: "Try again" }))
        expect(await screen.findByRole("heading", { level: 1, name: "Everything is working" })).toBeInTheDocument()
        broken = true
        await act(() => client.invalidateQueries())
        expect(screen.queryByRole("alert")).not.toBeInTheDocument()
        expect(screen.getByRole("heading", { level: 1, name: "Everything is working" })).toBeInTheDocument()
    })

    it("speaks Persian", async () => {
        await i18n.changeLanguage("fa")
        answerApi(routerEasy)
        show(<DashboardPage />)
        expect(await screen.findByRole("heading", { level: 1, name: "همه چیز کار می کند" })).toBeInTheDocument()
    })

    it("keeps numbers and units in order in Persian tables", async () => {
        await i18n.changeLanguage("fa")
        answerApi(routerAdvanced)
        show(<DashboardPage />)
        expect((await screen.findAllByText("13 تا \u206615 ms\u2069")).length).toBeGreaterThan(0)
    })
})
