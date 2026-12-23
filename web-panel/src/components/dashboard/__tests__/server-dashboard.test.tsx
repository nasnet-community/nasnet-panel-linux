import { fireEvent, screen, waitFor, within } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import i18n from "@/i18n"
import { ApiError } from "@/lib/api"
import DashboardPage from "@/pages/dashboard"
import { answerApi } from "@/test/answers"
import {
    NOW, blockedSites, peopleCounts, serverAdvanced, serverEasy, serverOverviewBusy, serverOverviewEmpty, serverOverviewGood, serverOverviewThree,
} from "@/test/fixtures/setup"
import { useSubscriptionsStore } from "@/store/subscriptions-store"
import { monthAxis, monthDates } from "../month-axis"
import { show } from "./render"

const GB = 1024 ** 3
const omid = { id: 7, status: "active", start_date: "2026-11-24T20:00:00Z", end_date: "2026-12-24T20:00:00Z", data_limit: 0, data_used: 0 }
const leila = { id: 6, status: "active", start_date: "2026-11-24T20:00:00Z", end_date: "2027-01-24T20:00:00Z", data_limit: 50 * GB, data_used: 47 * GB }
const people = { "GET /admin/subscriptions/7": omid, "GET /admin/subscriptions/6": leila }
const last = (new_values: string) => () => [{ id: 1, action: "", new_values }]

beforeEach(() => {
    localStorage.clear()
    vi.useFakeTimers({ now: Date.parse(NOW), toFake: ["Date"] })
})
afterEach(async () => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    useSubscriptionsStore.getState().closeCreateManualDialog()
    useSubscriptionsStore.getState().clearAdvancedFilters()
    useSubscriptionsStore.getState().setStatus("all")
    await i18n.changeLanguage("en")
})

describe("a server", () => {
    it("says who is on, who needs something and how it is", async () => {
        answerApi(serverEasy)
        show(<DashboardPage />)
        expect(await screen.findByRole("heading", { level: 1, name: "12 people connected" })).toBeInTheDocument()
        expect(screen.getByText("On 17 devices. 31 people have access.")).toBeInTheDocument()
        expect(screen.getByRole("heading", { name: "3 people need attention" })).toBeInTheDocument()
        expect(screen.getByText("Ends in 2 days,")).toBeInTheDocument()
        expect(screen.getByRole("link", { name: "The server is healthy, CPU 14%, disk 22% full" })).toHaveAttribute("href", "/server")
        expect(screen.queryByRole("table")).not.toBeInTheDocument()
    })

    it("opens the form for a new person", async () => {
        answerApi(serverEasy)
        show(<DashboardPage />)
        fireEvent.click(await screen.findByRole("button", { name: "Add a person" }))
        expect(useSubscriptionsStore.getState().createManualDialog.open).toBe(true)
        expect(await screen.findByRole("dialog")).toBeInTheDocument()
    })

    it("tells nobody on it apart from nobody with access", async () => {
        answerApi(serverEasy, { "GET /setup/server/overview": serverOverviewEmpty })
        const { unmount } = show(<DashboardPage />)
        expect(await screen.findByRole("heading", { level: 1, name: "Nobody is connected" })).toBeInTheDocument()
        unmount()
        answerApi(serverEasy, { "GET /setup/server/overview": { ...serverOverviewEmpty, people: { ...serverOverviewEmpty.people, total: 0 } } })
        show(<DashboardPage />)
        expect(await screen.findByRole("heading", { level: 1, name: "Nobody has access yet" })).toBeInTheDocument()
    })

    it("says in words that it is busy", async () => {
        answerApi(serverEasy, { "GET /setup/server/overview": serverOverviewBusy })
        show(<DashboardPage />)
        expect(await screen.findByRole("link", { name: /^The server is busy, CPU 93%, memory 81%/ })).toBeInTheDocument()
        expect(within(screen.getByRole("region", { name: "Last 30 days" })).getByText("Busy")).toBeInTheDocument()
    })

    it("sends more than three people to their own page", async () => {
        const attention = [7, 6, 8, 9, 10].map((id) => ({ ...serverOverviewGood.people.attention[0], subscription_id: id, name: `Person ${id}` }))
        answerApi(serverEasy, { "GET /setup/server/overview": { ...serverOverviewGood, people: { ...serverOverviewGood.people, attention } } })
        show(<DashboardPage />)
        expect(await screen.findByRole("link", { name: "2 more" })).toHaveAttribute("href", "/subscriptions")
        expect(screen.getAllByRole("button", { name: /^Renew / })).toHaveLength(3)
    })
})

describe("several servers", () => {
    it("names the one that is offline, and calls them nodes only in Advanced", async () => {
        const servers = serverOverviewThree.servers.map((s, i) => (i === 1 ? { ...s, state: "down" } : s))
        answerApi(serverEasy, { "GET /setup/server/overview": { ...serverOverviewThree, servers } })
        const { unmount } = show(<DashboardPage />)
        expect(await screen.findByRole("link", { name: "2 of 3 servers are fine, Frankfurt is offline" })).toBeInTheDocument()
        expect(screen.getByText(/across 3 servers/)).toBeInTheDocument()
        unmount()
        answerApi(serverAdvanced, { "GET /setup/server/overview": { ...serverOverviewThree, servers } })
        show(<DashboardPage />)
        const table = await screen.findByRole("table", { name: "Nodes" })
        expect(within(table).getByRole("row", { name: /Frankfurt.*Offline/ })).toBeInTheDocument()
        expect(screen.getByText("Busiest from 20:00 to 23:00, with 13 people on average.")).toBeInTheDocument()
        expect(screen.getByText("25 other people")).toBeInTheDocument()
    })

    it("splits the month by server once each one's days are there", async () => {
        const day = (bytes: number) => [{ date: "2026-12-20T00:00:00Z", uplink: 0, downlink: bytes * GB }]
        answerApi(serverAdvanced, {
            "GET /setup/server/overview": serverOverviewThree,
            "GET /nodes/1/traffic/daily": day(3), "GET /nodes/2/traffic/daily": day(2), "GET /nodes/3/traffic/daily": day(1),
        })
        show(<DashboardPage />)
        expect(await screen.findByRole("button", { name: "20 December: 6.0 GB, This server 3.0 GB, Frankfurt 2.0 GB, Amsterdam 1.0 GB" })).toBeInTheDocument()
    })

    it("keeps three rows and counts the rest together", async () => {
        const servers = [...serverOverviewThree.servers, { ...serverOverviewThree.servers[2], node_id: 4, name: "Paris", month: 2 * GB }, { ...serverOverviewThree.servers[2], node_id: 5, name: "Oslo", month: GB }]
        answerApi(serverEasy, { "GET /setup/server/overview": { ...serverOverviewThree, servers } })
        show(<DashboardPage />)
        const month = await screen.findByRole("region", { name: "Last 30 days" })
        expect(within(month).getByText("2 more servers")).toBeInTheDocument()
        expect(within(month).queryByText("Paris")).not.toBeInTheDocument()
        expect(within(month).getByText("3.0 GB")).toBeInTheDocument()
    })
})

describe("everybody ever added", () => {
    const filters = () => { const { status, exhaustedFilter, search } = useSubscriptionsStore.getState(); return { status, exhaustedFilter, search } }

    it("tells how many there are, and opens the list of those who are out", async () => {
        answerApi(serverAdvanced)
        show(<DashboardPage />)
        expect(await screen.findByRole("link", { name: "43 people in all" })).toHaveAttribute("href", "/subscriptions")
        useSubscriptionsStore.getState().setSearch("omid")
        fireEvent.click(screen.getByRole("link", { name: "8 ended" }))
        expect(filters()).toEqual({ status: "expired", exhaustedFilter: "all", search: "" })
        fireEvent.click(screen.getByRole("link", { name: "2 paused" }))
        expect(useSubscriptionsStore.getState().status).toBe("paused")
        fireEvent.click(screen.getByRole("link", { name: "2 out of data" }))
        expect(filters()).toEqual({ status: "all", exhaustedFilter: "true", search: "" })
    })

    it("counts those near their limit only when the list above doesn't name them all", async () => {
        answerApi(serverAdvanced)
        const { unmount } = show(<DashboardPage />)
        await screen.findByRole("link", { name: "43 people in all" })
        expect(screen.queryByText(/near the limit/)).not.toBeInTheDocument()
        unmount()
        const attention = [7, 6, 8, 9, 10].map((id) => ({ ...serverOverviewGood.people.attention[1], subscription_id: id, name: `Person ${id}` }))
        answerApi(serverAdvanced, { "GET /setup/server/overview": { ...serverOverviewGood, people: { ...serverOverviewGood.people, attention } } })
        show(<DashboardPage />)
        expect(await screen.findByText("5 near the limit")).toBeInTheDocument()
    })

    it("doesn't repeat the number when everybody has access", async () => {
        answerApi(serverAdvanced, { "GET /admin/subscriptions/counts": { ...peopleCounts, all: 31, expired: 0, traffic_exhausted: 0 } })
        show(<DashboardPage />)
        expect(await screen.findByRole("link", { name: "Everybody you added has access" })).toBeInTheDocument()
    })

    it("says nothing while there is nobody", async () => {
        answerApi(serverAdvanced, {
            "GET /setup/server/overview": { ...serverOverviewEmpty, people: { ...serverOverviewEmpty.people, total: 0 } },
            "GET /admin/subscriptions/counts": { ...peopleCounts, all: 0, active: 0, paused: 0, expired: 0, traffic_exhausted: 0 },
        })
        show(<DashboardPage />)
        await screen.findByRole("heading", { level: 1, name: "Nobody has access yet" })
        await screen.findByRole("region", { name: "Blocked sites" })
        expect(screen.queryByText(/in all|Everybody you added/)).not.toBeInTheDocument()
    })

    it("isn't asked for in Easy, like the rest of Advanced", async () => {
        const { calls } = answerApi(serverEasy)
        show(<DashboardPage />)
        await screen.findByRole("heading", { level: 1, name: "12 people connected" })
        expect(screen.queryByText(/in all/)).not.toBeInTheDocument()
        expect(calls.map((c) => c.key).filter((k) => /counts|blocked-domains|events-feed/.test(k))).toEqual([])
    })
})

describe("the nodes table", () => {
    const three = (servers = serverOverviewThree.servers) => ({ "GET /setup/server/overview": { ...serverOverviewThree, servers } })
    const table = () => screen.findByRole("table", { name: "Nodes" })

    it("says what goes through now and which one is the busiest", async () => {
        answerApi(serverAdvanced, three())
        show(<DashboardPage />)
        expect(within(await table()).getByRole("row", { name: /Frankfurt.*33\.0 Mb\/s/ })).toHaveTextContent("30.4 down, 2.6 up")
        expect(screen.getByText("87.4 Mb/s in all now. Busiest: This server")).toBeInTheDocument()
    })

    it("has no numbers for one that is offline", async () => {
        answerApi(serverAdvanced, three(serverOverviewThree.servers.map((s, i) => (i === 0 ? { ...s, state: "down" } : s))))
        show(<DashboardPage />)
        const row = within(await table()).getByRole("row", { name: /This server/ })
        expect(row).not.toHaveTextContent(/%|Mb/)
        expect(screen.getByText("45.8 Mb/s in all now. Busiest: Frankfurt")).toBeInTheDocument()
    })

    it("needs no comparison with one node", async () => {
        answerApi(serverAdvanced)
        show(<DashboardPage />)
        await table()
        expect(screen.queryByText(/Busiest: |Hardly any/)).not.toBeInTheDocument()
        expect(screen.queryByRole("link", { name: /^All \d+ nodes$/ })).not.toBeInTheDocument()
    })

    it("sends a long list to its own page", async () => {
        answerApi(serverAdvanced, three(Array.from({ length: 12 }, (_, i) => ({ ...serverOverviewThree.servers[1], node_id: i + 1, name: `Node ${i + 1}`, month: i * GB }))))
        show(<DashboardPage />)
        expect(within(await table()).getAllByRole("row", { name: /Node \d/ })).toHaveLength(6)
        expect(screen.getByRole("link", { name: "All 12 nodes" })).toHaveAttribute("href", "/nodes")
    })
})

describe("what was blocked", () => {
    const nodes = (...logs: boolean[]) => ({ "GET /nodes": logs.map((enable_access_log, i) => ({ id: i + 1, name: `Node ${i + 1}`, enable_access_log })) })
    const none = { "GET /admin/analytics/blocked-domains": { ...blockedSites, domains: [], total_rejected: 0 } }
    const card = async (text: string | RegExp) => {
        const region = await screen.findByRole("region", { name: "Blocked sites" })
        await waitFor(() => expect(region).toHaveTextContent(text))
        return within(region)
    }

    it("lists the sites and their share", async () => {
        answerApi(serverAdvanced, nodes(true, false, true))
        show(<DashboardPage />)
        const blocked = await card("1,240 tries blocked, 2.6% of all")
        expect(blocked.getAllByRole("listitem").map((li) => li.textContent)).toEqual(["ads.example.com612", "tracker.example.org288"])
        expect(blocked.getByText("Counted on 2 of 3 nodes. The others keep no access logs.")).toBeInTheDocument()
    })

    it("says where the count comes from when nobody counts", async () => {
        answerApi(serverAdvanced, { ...nodes(false), ...none })
        show(<DashboardPage />)
        const blocked = await card("Counted from the access logs, which are off.")
        expect(blocked.getByRole("link", { name: "Node settings" })).toHaveAttribute("href", "/nodes/1?tab=settings")
        expect(blocked.queryByText(/Nothing was blocked/)).not.toBeInTheDocument()
    })

    it("says that nothing was", async () => {
        answerApi(serverAdvanced, { ...nodes(true), ...none })
        show(<DashboardPage />)
        await card("Nothing was blocked. The count is about two hours behind.")
    })
})

describe("one part that fails or waits", () => {
    const broken = new ApiError("database is locked", undefined, 500)
    const parts = ["GET /admin/subscriptions/counts", "GET /setup/server/events-feed", "GET /admin/analytics/blocked-domains"]

    it("says so in its place, and comes back on request", async () => {
        answerApi(serverAdvanced, Object.fromEntries(parts.map((p) => [p, broken])))
        show(<DashboardPage />)
        for (const text of ["The totals can’t be read", "The events can’t be read", "The blocked sites can’t be read"]) expect(await screen.findByText(text)).toBeInTheDocument()
        expect(screen.getByRole("heading", { level: 1, name: "12 people connected" })).toBeInTheDocument()
        expect(screen.getByRole("table", { name: "Nodes" })).toBeInTheDocument()
        expect(screen.getByRole("heading", { name: "Who used the most" })).toBeInTheDocument()

        answerApi(serverAdvanced, { "GET /setup/server/events-feed": [{ at: NOW, kind: "person_added", text_key: "events.person_added", params: { name: "Tara" } }] })
        for (const again of screen.getAllByRole("button", { name: "Try again" })) fireEvent.click(again)
        expect(await screen.findByText("Tara was added")).toBeInTheDocument()
        expect(await screen.findByRole("link", { name: "43 people in all" })).toBeInTheDocument()
        expect(await screen.findByText("ads.example.com")).toBeInTheDocument()
        expect(screen.queryByRole("button", { name: "Try again" })).not.toBeInTheDocument()
    })

    it("keeps its place without a word while it waits", async () => {
        answerApi(serverAdvanced, Object.fromEntries(parts.map((p) => [p, () => new Promise(() => {})])))
        show(<DashboardPage />)
        const events = await screen.findByRole("region", { name: "Recent events" })
        expect(events).not.toHaveTextContent("Nothing")
        expect(screen.getByRole("region", { name: "Blocked sites" })).not.toHaveTextContent(/Nothing|Counted/)
        expect(screen.queryByText(/in all/)).not.toBeInTheDocument()
        expect(screen.getByRole("heading", { level: 1, name: "12 people connected" })).toBeInTheDocument()
    })
})

describe("renewing and adding data", () => {
    it("fills in the days of the last time and sends them", async () => {
        const { sent } = answerApi(serverEasy, { ...people, "GET /admin/audit": last("45 days") })
        show(<DashboardPage />)
        fireEvent.click(await screen.findByRole("button", { name: "Renew Omid" }))
        fireEvent.click(await screen.findByRole("button", { name: "Renew for 45 days" }))
        await waitFor(() => expect(sent("POST /admin/subscriptions/7/extend")).toEqual([{ days: 45 }]))
        await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument())
    })

    it("takes the length of the plan when nobody renewed it before", async () => {
        answerApi(serverEasy, people)
        show(<DashboardPage />)
        fireEvent.click(await screen.findByRole("button", { name: "Renew Omid" }))
        expect(await screen.findByLabelText("Days to add", { selector: "input" })).toHaveValue(30)
        expect(screen.getByRole("dialog")).toHaveTextContent("Ends on 23 January")
    })

    it("doesn't take days that end in the past", async () => {
        const ended = { ...serverOverviewGood.people.attention[0], kind: "ended", ends_at: "2026-11-02T20:00:00Z" }
        const { sent } = answerApi(serverEasy, {
            ...people, "GET /admin/subscriptions/7": { ...omid, start_date: "2026-10-03T20:00:00Z", end_date: ended.ends_at },
            "GET /setup/server/overview": { ...serverOverviewGood, people: { ...serverOverviewGood.people, attention: [ended] } },
        })
        show(<DashboardPage />)
        fireEvent.click(await screen.findByRole("button", { name: "Renew Omid" }))
        expect(await screen.findByRole("alert")).toHaveTextContent("It ended 51 days ago. Add more than that.")
        expect(screen.getByRole("button", { name: "Renew for 30 days" })).toBeDisabled()
        fireEvent.click(screen.getByRole("button", { name: "60 days" }))
        expect(screen.getByRole("button", { name: "Renew for 60 days" })).toBeEnabled()
        expect(sent("POST /admin/subscriptions/7/extend")).toEqual([])
    })

    it("shows what adding data leads to, and sends the amount", async () => {
        const { calls } = answerApi(serverEasy, { ...people, "GET /admin/audit": last("+25 GB") })
        show(<DashboardPage />)
        fireEvent.click(await screen.findByRole("button", { name: "Add data for Leila" }))
        const dialog = await screen.findByRole("dialog")
        expect(await within(dialog).findByText("3.0 GB left of 50 GB")).toBeInTheDocument()
        expect(within(dialog).getByText("28 GB left of 75 GB")).toBeInTheDocument()
        fireEvent.click(within(dialog).getByRole("button", { name: "Add 25 GB" }))
        await waitFor(() => expect(calls.find((c) => c.key.startsWith("POST /admin/subscriptions/6"))?.body).toMatchObject({ additional_gb: 25 }))
    })

    it("keeps an amount and its unit in order in Persian", async () => {
        await i18n.changeLanguage("fa")
        answerApi(serverEasy, { ...people, "GET /admin/audit": last("+25 GB") })
        show(<DashboardPage />)
        fireEvent.click(await screen.findByRole("button", { name: /Leila/ }))
        const dialog = await screen.findByRole("dialog")
        expect(await within(dialog).findByText("\u206650 GB\u2069")).toBeInTheDocument()
        expect(within(dialog).getByText("افزودن \u206625 GB\u2069")).toBeInTheDocument()
    })

    it("stays open when the panel refuses", async () => {
        answerApi(serverEasy, { ...people, "POST /admin/subscriptions/7/extend": new ApiError("No such subscription", undefined, 400) })
        show(<DashboardPage />)
        fireEvent.click(await screen.findByRole("button", { name: "Renew Omid" }))
        fireEvent.click(await screen.findByRole("button", { name: "Renew for 30 days" }))
        await waitFor(() => expect(screen.getByRole("button", { name: "Renew for 30 days" })).toBeEnabled())
        expect(screen.getByRole("dialog")).toBeInTheDocument()
    })
})

// The server counts days in UTC, so in Iran a new one starts at 03:30.
describe("the month after midnight in Iran", () => {
    const home = process.env.TZ
    beforeEach(() => { process.env.TZ = "Asia/Tehran" })
    afterEach(() => { process.env.TZ = home ?? "" })

    it("ends with the day the server counts now", async () => {
        expect(new Date(NOW).getDate()).toBe(23)
        expect(monthDates(Date.parse(NOW), 30)).toEqual(serverOverviewGood.month.days.map((d) => d.date))
        answerApi(serverEasy)
        show(<DashboardPage />)
        const month = within(await screen.findByRole("region", { name: "Last 30 days" }))
        expect(await month.findByRole("button", { name: /^Today: \d/ })).toBeInTheDocument()
        expect(month.queryByRole("button", { name: /: 0 / })).not.toBeInTheDocument()
        expect(month.getByRole("button", { name: /^23 November: / })).toBeInTheDocument()
    })
})

describe("monthAxis", () => {
    it("marks the start, every week and today", () => {
        const dates = Array.from({ length: 30 }, (_, i) => new Date(Date.UTC(2026, 10, 23 + i)).toISOString().slice(0, 10))
        expect(monthAxis(dates, "today").map((m) => m.label)).toEqual(["23 November", "1 December", "8 December", "15 December", "today"])
    })
})
