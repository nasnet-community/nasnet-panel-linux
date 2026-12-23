import { describe, expect, it } from "vitest"
import type { NodeOutage } from "@/lib/types"
import type { HistoryHour, HistorySpan, OverviewPath } from "@/lib/types/setup"
import { byHour, monthLane, todayLane } from "../timeline"

// Everything in this browser's own time, wherever the tests run.
const at = (h: number, m = 0, day = 22) => new Date(2026, 11, day, h, m).toISOString()
const NOW = new Date(2026, 11, 22, 21, 40).getTime()
const span = (state: HistorySpan["state"], from: string, to: string, path: HistorySpan["path"] = "foreign"): HistorySpan => ({ path, from, to, state })
const path = (over: Partial<OverviewPath>): OverviewPath => ({ id: "foreign", state: "working", line: "Starlink", line_if: "enp2s0", vpn: "NasNet VPN", latency_ms: 74, since: null, ...over })

describe("byHour", () => {
    const hour = (when: string, bytes: number): HistoryHour => ({ at: when, domestic_rx: bytes, domestic_tx: 1, foreign_rx: 0, foreign_tx: 0 })

    it("keeps today and leaves yesterday out", () => {
        const { domestic } = byHour([hour(at(22, 0, 21), 100), hour(at(0), 5), hour(at(21), 7)], NOW)
        expect(domestic[0]).toBe(6)
        expect(domestic[21]).toBe(8)
        expect(domestic.reduce((a, b) => a + b)).toBe(14)
    })

    it("puts hours of a panel half an hour away in the nearest slot", () => {
        expect(byHour([hour(at(9, 30), 9)], NOW).domestic[10]).toBe(10)
        expect(byHour([hour(at(9, 29), 9)], NOW).domestic[9]).toBe(10)
    })
})

describe("todayLane", () => {
    it("is one green line without breaks", () => {
        const lane = todayLane([span("working", at(12, 0, 21), at(21, 40))], path({}), "foreign", NOW)
        expect(lane.cuts).toEqual([])
        expect(lane.runs).toEqual([[0, expect.closeTo((21 + 2 / 3) / 24, 3)]])
        expect(lane.say).toBe("No breaks")
    })

    it("says how long a short break took and when a long one ended", () => {
        const lane = (to: string) => todayLane([span("working", at(0), at(3, 12)), span("blocked", at(3, 12), to), span("working", to, at(21, 40))], path({}), "foreign", NOW).cuts[0]
        expect(lane(at(3, 14)).label).toBe("Blocked for 2 minutes at 03:12")
        expect(lane(at(3, 14)).short).toBe("2 min at 03:12")
        expect(lane(at(7, 58)).label).toBe("Blocked from 03:12 to 07:58")
    })

    it("tells a line that is down apart from a blocked path", () => {
        const lane = todayLane([span("down", at(5), at(5, 10), "domestic"), span("working", at(5, 10), at(21), "domestic")], path({ id: "domestic" }), "domestic", NOW)
        expect(lane.cuts[0].label).toBe("Down for 10 minutes at 05:00")
    })

    it("counts down and then blocked as one break", () => {
        const lane = todayLane([span("down", at(5), at(5, 10)), span("blocked", at(5, 10), at(5, 30)), span("working", at(5, 30), at(21))], path({}), "foreign", NOW)
        expect(lane.cuts).toHaveLength(1)
        expect(lane.cuts[0].label).toBe("Down for 30 minutes at 05:00")
    })

    it("says a break is still going on", () => {
        const lane = todayLane([span("working", at(0), at(21, 2)), span("blocked", at(21, 2), at(21, 40))], path({ state: "blocked", since: at(21, 2) }), "foreign", NOW)
        expect(lane.cuts.at(-1)).toMatchObject({ open: true, label: "Blocked since 21:02" })
    })

    it("knows of a break the history doesn't have yet", () => {
        const lane = todayLane([span("working", at(0), at(21, 39))], path({ state: "blocked", since: at(21, 38) }), "foreign", NOW)
        expect(lane.cuts).toHaveLength(1)
        expect(lane.cuts[0].label).toBe("Blocked since 21:38")
        expect(lane.runs[0][1]).toBeCloseTo((21 + 38 / 60) / 24, 4)
    })

    it("starts a break of yesterday at midnight", () => {
        const spans = [span("blocked", at(22, 0, 21), at(7, 58)), span("working", at(7, 58), at(21, 40))]
        expect(todayLane(spans, path({}), "foreign", NOW).cuts[0]).toMatchObject({ from: 0, label: "Blocked until 07:58" })
        expect(todayLane(spans.slice(0, 1), path({ state: "blocked", since: at(22, 0, 21) }), "foreign", NOW).cuts[0].label).toBe("Blocked since yesterday")
    })

    it("sums up breaks that have no room for their words, and still tells each to screen readers", () => {
        const spans = [5, 6, 7].flatMap((h) => [span("blocked", at(h), at(h, 4)), span("working", at(h, 4), at(h + 1))])
        const lane = todayLane(spans, path({}), "foreign", NOW)
        expect(lane.labelled).toEqual([])
        expect(lane.say).toBe("Blocked 3 times, 12 minutes in all")
        expect(lane.spoken).toContain("Blocked for 4 minutes at 06:00")
    })

    it("claims nothing for hours without a record", () => {
        expect(todayLane([], undefined, "foreign", NOW)).toMatchObject({ runs: [], cuts: [], say: "Nothing recorded yet" })
        const lane = todayLane([span("off", at(0), at(6)), span("working", at(6), at(21, 40))], path({}), "foreign", NOW)
        expect(lane.runs).toHaveLength(1)
        expect(lane.runs[0][0]).toBeCloseTo(0.25)
    })
})

describe("monthLane", () => {
    const month = { start: new Date(2026, 10, 23).getTime(), days: 30, now: NOW, began: new Date(2026, 10, 23).getTime() }
    const outage = (from: string, to: string | undefined, over: Partial<NodeOutage> = {}): NodeOutage => ({ started_at: from, ended_at: to, duration_sec: 0, planned: false, ongoing: !to, reason: "agent_unreachable", ...over })

    it("is quiet about a restart and loud about an outage", () => {
        const lane = monthLane([outage(at(4, 0, 3), at(4, 2, 3), { reason: "panel_down" }), outage(at(23, 31, 21), at(23, 34, 21))], month)
        expect(lane.cuts.map((c) => [c.label, !!c.planned])).toEqual([["Restarted on 3 December", true], ["Offline for 3 minutes yesterday", false]])
        expect(lane.labelled).toHaveLength(2)
    })

    it("calls a long stop of the panel off, not a restart", () => {
        expect(monthLane([outage(at(4, 0, 3), at(9, 0, 3), { reason: "panel_down" })], month).cuts[0].label).toBe("Off for 5 hours on 3 December")
    })

    it("marks the last start of the machine once", () => {
        const booted = Date.parse(at(4, 2, 3))
        expect(monthLane([], month, booted).cuts.map((c) => c.label)).toEqual(["Restarted on 3 December"])
        expect(monthLane([outage(at(4, 0, 3), at(4, 2, 3), { reason: "panel_down" })], month, booted).cuts).toHaveLength(1)
    })

    it("starts where the server was added", () => {
        const lane = monthLane([], { ...month, began: new Date(2026, 11, 8).getTime() })
        expect(lane.runs).toHaveLength(1)
        expect(lane.runs[0][0]).toBeCloseTo(0.5)
    })

    it("doesn't call the first start on the day it was added a restart", () => {
        const began = new Date(2026, 11, 8).getTime()
        expect(monthLane([], { ...month, began }, began + 14 * 3_600_000).cuts).toEqual([])
    })

    it("stops the green line at an outage that goes on", () => {
        const lane = monthLane([outage(at(20), undefined)], month)
        expect(lane.cuts[0]).toMatchObject({ open: true, label: "Offline since 20:00" })
        expect(lane.runs.at(-1)![1]).toBeLessThan(lane.cuts[0].from + 1e-9)
    })
})
