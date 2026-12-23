import { describe, expect, it } from "vitest"
import type { Node } from "@/lib/types"
import { blockedSites, peopleCounts, serverOverviewGood, serverOverviewThree } from "@/test/fixtures/setup"
import { blockedState, busiest, peopleTotals, shownServers } from "../server-facts"

const [here, frankfurt, amsterdam] = serverOverviewThree.servers
const got = <T,>(data?: T) => ({ data, errorUpdateCount: 0 })
const broke = { data: undefined, errorUpdateCount: 1 }
const node = (enable_access_log: boolean) => ({ enable_access_log }) as Node
const nothing = { ...blockedSites, domains: [], total_rejected: 0 }

describe("peopleTotals", () => {
    it("counts those running out apart from those who did", () => {
        const [omid, leila, parisa] = serverOverviewGood.people.attention
        const people = { ...serverOverviewGood.people, attention: [{ ...omid, kind: "ended" as const }, leila, parisa] }
        expect(peopleTotals(people, peopleCounts)).toEqual({ all: 43, near: 2, ended: 8, usedUp: 2, paused: 2, cancelled: 0, everybodyIn: false })
    })

    it("is never less than those with access, also when the counts are older", () => {
        expect(peopleTotals(serverOverviewGood.people, { ...peopleCounts, all: 30 })).toMatchObject({ all: 31, everybodyIn: true })
    })
})

describe("busiest", () => {
    it("adds up what runs and names the one with the most", () => {
        const now = busiest([here, frankfurt, amsterdam])
        expect(now.name).toBe(here.name)
        expect(now.bps / 1e6).toBeCloseTo(87.4)
    })

    it("leaves out the last numbers of one that is offline", () => {
        expect(busiest([{ ...here, state: "down" }, frankfurt, amsterdam]).name).toBe("Frankfurt")
    })

    it("names nobody when hardly anything moves", () => {
        expect(busiest([{ ...here, rx_bps: 900, tx_bps: 300 }, { ...frankfurt, rx_bps: 0, tx_bps: 0 }]).name).toBeUndefined()
        expect(busiest([])).toEqual({ bps: 0 })
    })
})

describe("shownServers", () => {
    const many = Array.from({ length: 9 }, (_, i) => ({ ...frankfurt, node_id: i + 1, name: `Node ${i + 1}`, month: (i + 1) * 1e9 }))
    const ids = (servers: typeof many) => shownServers(servers, 4).map((s) => s.node_id)

    it("keeps those with the most traffic, in the order of the list", () => {
        expect(ids(many)).toEqual([6, 7, 8, 9])
        expect(ids(many.slice(0, 4))).toEqual([1, 2, 3, 4])
    })

    it("never hides one that is offline", () => {
        expect(ids(many.map((s) => (s.node_id === 2 ? { ...s, state: "down" } : s)))).toEqual([2, 7, 8, 9])
    })

    it("doesn't move with the traffic of the moment", () => {
        expect(ids(many.map((s) => ({ ...s, rx_bps: 1e9 / s.node_id })))).toEqual(ids(many))
    })
})

describe("blockedState", () => {
    it("says nothing was blocked only if somebody was counting", () => {
        expect(blockedState(got(nothing), got([node(true), node(false)]))).toBe("none")
        expect(blockedState(got(nothing), got([node(false)]))).toBe("off")
        expect(blockedState(got(nothing), got<Node[]>())).toBe("loading")
        expect(blockedState(got(nothing), broke)).toBe("error")
    })

    it("shows what was counted even if the logs are off by now", () => {
        expect(blockedState(got(blockedSites), got([node(false)]))).toBe("list")
        expect(blockedState(got(blockedSites), broke)).toBe("list")
    })

    it("tells a failure from a wait", () => {
        expect(blockedState(broke, got([node(true)]))).toBe("error")
        expect(blockedState(got<typeof nothing>(), got([node(true)]))).toBe("loading")
    })
})
