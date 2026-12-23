import { describe, expect, it } from "vitest"
import { fitPeople, serverScene, type ServerSceneInput } from "../server-scene"
import type { Art, Mark, Scene } from "../scene"
import type { LineState, MachinePerson, MachineServer } from "../types"

const more = (n: number, devices: number) => ({ name: `${n} more`, detail: `${devices} devices` })
const draw = (o: Partial<ServerSceneInput>, room = 700) => serverScene({ name: "This server", address: "203.0.113.24", internet: { label: "The internet", state: "live" }, more, moreServers: (n) => `${n} more servers`, ...o }, room)
const person = (name: string, state: LineState = "live", devices = 1): MachinePerson => ({ id: name, name, state, devices })
const art = <K extends Art["kind"]>(s: Scene, kind: K) => s.layers.flatMap((l) => ("art" in l ? l.art : [])).filter((a): a is Extract<Art, { kind: K }> => a.kind === kind)
const marks = <K extends Mark["kind"]>(s: Scene, kind: K) => s.marks.filter((m): m is Extract<Mark, { kind: K }> => m.kind === kind)
const pictures = (s: Scene) => s.layers.flatMap((l) => ("pictures" in l ? l.pictures : [])).map((p) => p.name)
const words = (s: Scene) => marks(s, "label").flatMap((l) => [l.name, l.detail])

describe("server drawing", () => {
    it("picks the picture by the room, or as told", () => {
        expect(pictures(draw({}))).toEqual(["server-wide"])
        expect(pictures(draw({}, 350))).toEqual(["server-compact"])
        expect(pictures(draw({ size: "mini" }))).toEqual(["server-mini"])
    })

    it("fills a shield only for somebody who is connected or cut off", () => {
        const states: LineState[] = ["idle", "plain", "checking", "live", "down"]
        const s = draw({ people: states.map((v) => person(v, v)) })
        expect(art(s, "shield").map((x) => x.state)).toEqual(["outline", "outline", "connecting", "working", "down"])
    })

    it("draws an unknown state as plain", () => {
        const s = draw({ people: [person("a", "odd" as LineState)], internet: { label: "x", state: "odd" as LineState } })
        expect(art(s, "wire").every((w) => w.state === "plain")).toBe(true)
    })

    it("adds up whoever doesn't fit", () => {
        const people = ["a", "b", "c", "d", "e", "f", "g"].map((n, i) => person(n, "live", i + 1))
        expect(fitPeople(people, 5, more).map((p) => p.name)).toEqual(["a", "b", "c", "d", "3 more"])
        expect(fitPeople(people, 5, more)[4]).toMatchObject({ detail: "18 devices", state: "live" })
        expect(fitPeople(people.slice(0, 5), 5, more)).toHaveLength(5)
        expect(marks(draw({ people }, 350), "node")).toHaveLength(4)
        // not all of them work, so the last circle isn't green
        expect(fitPeople([...people, person("h", "down")], 5, more)[4].state).toBe("plain")
    })

    it("names the tunnel of one person, and draws the ways in when there is nobody", () => {
        const connections = [{ id: "1", name: "VLESS with REALITY" }, { id: "2", name: "Hysteria 2", state: "live" as const }]
        expect(words(draw({ connections, people: [person("Sara")] }))).toContain("VLESS with REALITY")
        const alone = draw({ connections })
        expect(art(alone, "shield").map((x) => x.state)).toEqual(["outline", "working"])
        expect(marks(alone, "node")).toHaveLength(0)
    })

    it("lights power and work apart", () => {
        expect(art(draw({}), "light")).toHaveLength(1)
        expect(art(draw({ busy: true }), "light")).toHaveLength(2)
        expect(art(draw({ running: false }), "light")).toHaveLength(0)
        expect(art(draw({ size: "mini", busy: true }), "light")).toHaveLength(1)
    })

    it("stops people at the provider's firewall", () => {
        const s = draw({ block: { kind: "firewall", label: "Provider’s firewall", detail: "probably closed" }, people: [person("Sara", "down")] })
        expect(art(s, "band")).toMatchObject([{ look: "firewall" }])
        expect(art(s, "cut")).toHaveLength(1)
        const [, inside] = art(s, "wire")
        expect(inside.state).toBe("idle")
    })

    it("outlines somebody else's server and leads the domain there", () => {
        for (const room of [700, 350]) {
            const s = draw({ domain: { name: "vpn.example.com", should: "should lead here", now: "leads here now", other: { name: "Another server", address: "198.51.100.7" } } }, room)
            expect(pictures(s)).toEqual(["server-mini"])
            const [band] = art(s, "band")
            expect(band.look).toBe("outline")
            expect(band.x + band.w).toBeLessThanOrEqual(s.w)
            expect(art(s, "wire").some((w) => w.state === "down")).toBe(true)
        }
    })

    it("holds a slot at the end of the tunnel", () => {
        const s = draw({ slot: { width: 200, height: 220, node: null, label: "Sara", state: "checking" } })
        const [slot] = marks(s, "slot")
        expect(slot.x + slot.w / 2).toBe(s.w / 2)
        expect(s.h).toBe(slot.y + 220)
    })

    it("puts servers next to each other, under each other on a phone, and counts the rest", () => {
        const servers: MachineServer[] = ["a", "b", "c", "d"].map((n, i) => ({ id: n, name: n, state: i ? "live" : "down", people: { label: "2 people", state: "live" } }))
        const wide = draw({ servers })
        const phone = draw({ servers }, 350)
        const at = (s: Scene) => s.layers.flatMap((l) => ("pictures" in l ? l.pictures : []))
        expect(new Set(at(wide).map((p) => p.y)).size).toBe(1)
        expect(new Set(at(phone).map((p) => p.x)).size).toBe(1)
        for (const s of [wide, phone]) {
            expect(at(s)).toHaveLength(3)
            expect(words(s)).toContain("1 more servers")
            // the one that is down has no light
            expect(art(s, "light")).toHaveLength(2)
        }
    })

    it.each([332, 358, 479, 480, 700, 900])("keeps every circle inside at %i px", (room) => {
        const s = draw({ people: ["a", "b", "c", "d", "e"].map((n) => person(n)) }, room)
        for (const n of marks(s, "node")) {
            expect(n.x - n.r).toBeGreaterThanOrEqual(0)
            expect(n.x + n.r).toBeLessThanOrEqual(s.w)
        }
    })
})
