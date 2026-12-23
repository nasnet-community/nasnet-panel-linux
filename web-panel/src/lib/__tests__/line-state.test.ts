import { describe, expect, it } from "vitest"
import { inUse, lineState } from "@/lib/line-state"
import { dish, fiber, iface, tunnel, uplink } from "@/test/fixtures/network"

const dsl = iface({ id: 9, if_name: "enp9s0", key: "k9", role: "wan", slot: "domestic2", label: "DSL" })
const around = { interfaces: [fiber, dish, dsl], health: [uplink(), uplink({ slot: "secondary", if_name: "enp2s0" }), uplink({ slot: "domestic2", if_name: "enp9s0" })], tunnels: [tunnel()] }
const with_ = (over: Parameters<typeof uplink>[0]) => ({ ...around, health: around.health.map((h) => (h.if_name === (over?.if_name ?? "enp1s0") ? { ...h, ...over } : h)) })

describe("how a line does", () => {
    it("says what goes over a line that works", () => {
        expect(lineState(fiber, around)).toMatchObject({ tone: "ok", word: "working", says: "carriesDomestic" })
        expect(lineState(dish, around)).toMatchObject({ tone: "ok", word: "working", says: "carriesVpn" })
        expect(lineState(dsl, around)).toMatchObject({ tone: "ok", says: "readyAfter", other: "Home fiber" })
    })

    it("knows a line for the VPN that no VPN uses, or that has none to carry", () => {
        const elsewhere = tunnel({ via: { if_name: "enp7s0", label: "Other", key: "k7", pinned: false } })
        expect(lineState(dish, { ...around, tunnels: [elsewhere] }).says).toBe("readyForVpn")
        expect(lineState(dish, { ...around, tunnels: [] }).says).toBe("noVpn")
    })

    it("says where the sites of a dropped line go", () => {
        expect(lineState(fiber, with_({ verdict: "no-internet", via: "enp9s0" }))).toMatchObject({ tone: "down", word: "noInternet", says: "overOther", other: "DSL" })
        expect(lineState(fiber, with_({ verdict: "no-carrier", via: "pool" }))).toMatchObject({ tone: "down", word: "noCable", says: "overVpn" })
    })

    it("never calls a line fine that was only forced to stay on", () => {
        expect(lineState(fiber, with_({ verdict: "forced-up" })).tone).toBe("warn")
        expect(lineState(fiber, with_({ verdict: "degraded" })).tone).toBe("warn")
    })

    it("says so when the port is gone or nothing was checked yet", () => {
        expect(lineState({ ...fiber, present: false }, around).word).toBe("gone")
        expect(lineState(fiber, with_({ verdict: "" }))).toEqual({ tone: "idle", word: "checking" })
        expect(lineState({ ...fiber, healthy: false }, { ...around, health: [] }).word).toBe("checking")
    })
})

describe("which line is used", () => {
    it("takes the first one that carries its own traffic", () => {
        expect(inUse([fiber, dsl], around.health)).toBe(fiber)
        expect(inUse([fiber, dsl], with_({ verdict: "no-internet", via: "enp9s0" }).health)).toBe(dsl)
        expect(inUse([fiber], [])).toBeUndefined()
    })
})
