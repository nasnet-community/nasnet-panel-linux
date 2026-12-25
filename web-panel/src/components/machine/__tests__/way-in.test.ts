import { Building, MonitorSmartphone, Smartphone } from "lucide-react"
import { describe, expect, it } from "vitest"
import { pathEnds, SERVERS } from "../geometry"
import { routerScene, type RouterSceneInput } from "../router-scene"
import type { Art, Mark, Scene } from "../scene"
import type { AwayState, LineState, MachineLine, MachinePort } from "../types"
import { wayInStates, type AwayInput } from "../way-in"

const ports: MachinePort[] = [1, 2, 3, 4].map((id) => ({ id, name: `enp${id}s0`, state: "works" }))
const home = (state: LineState = "live", o: Partial<MachineLine> = {}): MachineLine => ({ id: "home", port: 1, label: "Home internet", state, kind: "domestic", ...o })
const dish = (o: Partial<MachineLine> = {}): MachineLine => ({ id: "dish", port: 2, label: "Starlink", state: "live", kind: "foreign", ...o })
const paths = { domestic: { label: "Domestic sites", state: "live" as const }, foreign: { label: "Foreign sites", state: "live" as const } }
const away = (o: Partial<AwayInput> = {}): AwayInput => ({ via: "modem", state: "live", name: "People away from home", short: "People", viaName: o.via === "vps" ? "VPS in Iran" : "Your modem", ...o })
const draw = (a: Partial<AwayInput>, o: Partial<RouterSceneInput> = {}, room = 700) => routerScene({
    ports, wifi: true, name: "This router", up: [home(), dish()], down: [], paths, setup: "two_lines",
    vpn: { state: "working", over: 2, label: "NasNet VPN", detail: "connected, 74 ms" }, away: away(a), ...o,
}, room)

const art = <K extends Art["kind"]>(s: Scene, kind: K) => s.layers.flatMap((l) => ("art" in l ? l.art : [])).filter((a): a is Extract<Art, { kind: K }> => a.kind === kind)
const marks = <K extends Mark["kind"]>(s: Scene, kind: K) => s.marks.filter((m): m is Extract<Mark, { kind: K }> => m.kind === kind)
const wire = (s: Scene, id: string) => art(s, "wire").find((w) => w.id === id)
const node = (s: Scene, id: string) => marks(s, "node").find((n) => n.id === id)
const label = (s: Scene, id: string) => marks(s, "label").find((n) => n.id === id)
/** The VPS without the shadow around it. */
const rack = (s: Scene) => {
    const p = s.layers.flatMap((l) => ("pictures" in l ? l.pictures : [])).find((p) => p.id === "rack:via")
    const { body, img } = SERVERS.mini
    if (!p) return
    const k = p.w / img.w
    return { x: p.x + body.x * k, y: p.y + body.y * k, w: body.w * k, h: body.h * k }
}
const power = (s: Scene) => art(s, "light").find((l) => l.id === "power:via")?.state

const VIAS = ["direct", "modem", "vps"] as const
const STATES: AwayState[] = ["idle", "wait", "live", "down"]
const SIZES: [string, number, Partial<RouterSceneInput>][] = [["wide", 700, {}], ["compact", 356, {}], ["dense", 356, { dense: true }], ["brief", 324, { brief: true }]]

describe("people from outside, states", () => {
    it.each([
        ["a phone waits while the modem lets it in", { state: "wait", viaState: "live" }, { phone: "checking", via: "live", link: "live" }],
        ["both work", { state: "live" }, { phone: "live", via: "live", link: "live" }],
        ["nothing chosen yet, the modem's cable is in", { state: "idle" }, { phone: "idle", via: "plain", link: "plain" }],
        ["the modem needs a port forward", { state: "idle", viaState: "wait" }, { phone: "idle", via: "checking", link: "plain" }],
        ["no phone came through", { state: "down", viaState: "wait" }, { phone: "down", via: "checking", link: "plain" }],
    ] as const)("over a modem: %s", (_, a, want) => {
        expect(wayInStates({ via: "modem", ...a }, "live")).toEqual(want)
    })

    it.each([
        ["everything works", { state: "live" }, { phone: "live", via: "live", link: "live" }],
        ["the VPS is gone", { state: "idle", viaState: "down" }, { phone: "idle", via: "down", link: "down" }],
        ["people reach the VPS but not further", { state: "live", viaState: "down" }, { phone: "live", via: "down", link: "down" }],
    ] as const)("over a VPS: %s", (_, a, want) => {
        expect(wayInStates({ via: "vps", ...a }, "live")).toEqual(want)
    })

    it.each(VIAS)("lets nothing run over a home line that is down, %s", (via) => {
        const s = draw({ via, viaState: "live" }, { up: [home("down"), dish()] })
        const last = via === "direct" ? "away:phone" : "away:link"
        expect(wire(s, last)!.state).not.toBe("live")
    })

    it.each(VIAS)("never draws a state it doesn't know as working, %s", (via) => {
        const odd = "surprise" as AwayState
        const s = draw({ via, state: odd, viaState: odd })
        expect([wire(s, "away:phone"), wire(s, "away:link"), node(s, "node:away"), node(s, "node:via")].map((x) => x?.state)).not.toContain("live")
        expect(power(s)).not.toBe("works")
    })

    it("lights the VPS as soon as it answers, before anything runs over it", () => {
        expect(power(draw({ via: "vps", state: "idle" }))).toBe(power(draw({ via: "vps", state: "idle", viaState: "down" })))
        expect(power(draw({ via: "vps", state: "idle", answers: true }))).toBe(power(draw({ via: "vps", state: "live" })))
        expect(power(draw({ via: "vps", state: "idle" }))).not.toBe(power(draw({ via: "vps", state: "live" })))
    })

    it("crosses out the wire to a VPS that is down or can't be used", () => {
        const cut = (a: Partial<AwayInput>) => art(draw({ via: "vps", ...a }), "cut").some((c) => c.id === "cut:via")
        expect(cut({ state: "idle", viaState: "down" })).toBe(true)
        expect(cut({ state: "idle", note: "not in Iran" })).toBe(true)
        expect(cut({ state: "idle" })).toBe(false)
        expect(cut({ state: "wait", viaState: "wait", note: "installing" })).toBe(false)
    })
})

describe("people from outside, places", () => {
    it.each(SIZES)("stand above the home line, in place of the domestic sites, %s", (_, room, o) => {
        for (const via of VIAS) {
            const s = draw({ via }, o, room)
            const line = node(s, "node:up:home")!
            const phone = node(s, "node:away")!
            // They come with computers too.
            expect(phone.icon).toBe(MonitorSmartphone)
            expect(node(draw({ via, phone: true }, o, room), "node:away")!.icon).toBe(Smartphone)
            expect(phone.x).toBe(line.x)
            expect(phone.y).toBeLessThan(line.y - line.r)
            expect(pathEnds(wire(s, via === "direct" ? "away:phone" : "away:link")!.d).to).toEqual({ x: line.x, y: line.y - line.r })
            expect(!!rack(s)).toBe(via === "vps")
            expect(!!node(s, "node:via")).toBe(via === "modem")
            expect(marks(s, "pill").map((p) => p.text)).not.toContain("Domestic sites")
        }
    })

    it.each(SIZES.flatMap(([size, room, o]) => VIAS.map((via) => [size, via, room, o] as const)))("doesn't jump when the state changes: %s, %s", (_s, via, room, o) => {
        const places = STATES.map((state) => {
            const s = draw({ via, state, sub: "some words", viaState: state === "down" ? "live" : state }, o, room)
            return [s.w, s.h, ...marks(s, "node").map((n) => [n.id, n.x, n.y])]
        })
        for (const p of places) expect(p).toEqual(places[0])
    })

    const ups: [string, MachineLine[], Partial<RouterSceneInput>][] = [
        ["two lines", [home(), dish()], {}],
        ["the home line on the right", [home("live", { port: 2 }), dish({ port: 1 })], { vpn: { state: "working", over: 1, label: "NasNet VPN" } }],
        ["three lines", [home(), home("live", { id: "second", port: 3 }), dish()], {}],
        ["only the home line", [home()], { setup: "domestic_only", vpn: { state: "working", over: 1, label: "NasNet VPN" } }],
        ["the home line first", [home()], {}],
        ["Starlink first", [dish()], {}],
        ["no lines yet", [], {}],
    ]
    it.each(ups.flatMap(([name, up, o]) => [324, 332, 356, 420, 479, 480, 560, 700, 900].map((room) => [name, room, up, o] as const)))("keep inside and apart: %s, %i px", (_, room, up, o) => {
        for (const via of VIAS) for (const size of [{}, { dense: true }, { brief: true }]) {
            const s = draw({ via, address: "203.0.113.142", block: { label: "Provider's firewall", detail: "probably closed" } }, { up, ...o, ...size }, room)
            const nodes = marks(s, "node")
            for (const n of nodes) {
                expect(n.x - n.r).toBeGreaterThanOrEqual(0)
                expect(n.x + n.r).toBeLessThanOrEqual(s.w)
                expect(n.y - n.r).toBeGreaterThanOrEqual(0)
                for (const other of nodes) if (other !== n) expect(Math.hypot(n.x - other.x, n.y - other.y)).toBeGreaterThanOrEqual(n.r + other.r)
            }
            const box = rack(s)
            if (!box) continue
            expect(box.x).toBeGreaterThanOrEqual(0)
            expect(box.x + box.w).toBeLessThanOrEqual(s.w)
            const shield = art(s, "shield")[0]
            if (shield) expect(shield.x - shield.r > box.x + box.w || shield.x + shield.r < box.x).toBe(true)
        }
    })

    it("write on the inner side", () => {
        expect(label(draw({}), "label:away")!.side).toBe("right")
        const turned = draw({}, { up: [home("live", { port: 2 }), dish({ port: 1 })], vpn: { state: "working", over: 1, label: "NasNet VPN" } })
        expect(label(turned, "label:away")!.side).toBe("left")
        expect(label(turned, "label:via")!.side).toBe("left")
    })

    it("come in at the side of a line that carries everything", () => {
        const s = draw({}, { up: [home()], setup: "domestic_only", vpn: { state: "working", over: 1, label: "NasNet VPN" } })
        const line = node(s, "node:up:home")!
        expect(line.icon).toBe(Building)
        expect(node(s, "node:away")!.x).toBeLessThan(line.x)
        expect(art(s, "shield")[0].x).toBeGreaterThan(line.x)
        expect(pathEnds(wire(s, "away:link")!.d).to).toEqual({ x: line.x - line.r, y: line.y })
    })

    it("come in over the port they are told", () => {
        const s = draw({ over: 3 }, { up: [home(), home("live", { id: "second", port: 3 }), dish()] })
        expect(node(s, "node:away")!.x).toBe(node(s, "node:up:second")!.x)
    })

    it("aren't drawn where Starlink is the only line", () => {
        for (const [, room, o] of SIZES) {
            const s = draw({}, { up: [dish()], setup: "starlink_only", ...o }, room)
            expect(s).toEqual(draw({}, { up: [dish()], setup: "starlink_only", away: undefined, ...o }, room))
        }
    })
})

describe("people from outside, words", () => {
    it("get shorter on phones only when there are words under them", () => {
        const name = (a: Partial<AwayInput>, room: number) => label(draw(a, {}, room), "label:away")!
        expect(name({ sub: "2 connected" }, 700)).toMatchObject({ name: "People away from home", detail: "2 connected" })
        expect(name({ sub: "2 connected" }, 356)).toMatchObject({ name: "People", detail: "2 connected" })
        expect(name({}, 356)).toMatchObject({ name: "People away from home", wrap: true })
        expect(name({ name: "Sara's phone", short: undefined, sub: "not yet" }, 356)).toMatchObject({ name: "Sara's phone" })
    })

    it("leave out a hint that doesn't fit, but never what went wrong", () => {
        const sub = "way in not chosen yet, choose one below"
        expect(label(draw({ state: "idle", sub }, {}, 356), "label:away")!.detail).toBeUndefined()
        expect(label(draw({ state: "down", sub }, {}, 356), "label:away")!.detail).toBe(sub)
        expect(label(draw({ state: "idle", sub, tone: "bad" }, {}, 356), "label:away")!.detail).toBe(sub)
    })

    it("say the note before the address, on phones only a note that matters", () => {
        const via = (a: Partial<AwayInput>, room: number) => label(draw({ address: "203.0.113.57", ...a }, {}, room), "label:via")!.detail
        expect(via({}, 700)).toBe("203.0.113.57")
        expect(via({ note: "port 443 is open" }, 700)).toBe("port 443 is open")
        expect(via({ note: "port 443 is open", viaState: "live" }, 356)).toBeUndefined()
        expect(via({ note: "port 443 may be closed", state: "down", viaState: "wait" }, 356)).toBe("port 443 may be closed")
    })

    const PHONES = [332, 356].flatMap((room) => [true, false].map((dense) => [room, dense] as const))

    it.each(PHONES)("keep the modem's note apart from the VPN's name, %i px, dense %s", (room, dense) => {
        const s = draw({ state: "idle", viaState: "wait", note: "needs a port forward" }, { dense }, room)
        const twoLines = 34
        expect(label(s, "label:vpn")!.y - label(s, "label:via")!.y - twoLines).toBeGreaterThanOrEqual(5)
    })

    it.each(PHONES)("leave the VPN's name its room beside a VPS, %i px, dense %s", (room, dense) => {
        const s = draw({ via: "vps" }, { dense }, room)
        const { x, max } = label(s, "label:vpn")!
        expect(max).toBeGreaterThanOrEqual(dense ? 73 : 77)
        expect(x - max).toBeGreaterThan(rack(s)!.x + rack(s)!.w)
    })

    it("go over two lines on a narrow phone instead of being cut", () => {
        expect(label(draw({ state: "down", sub: "hasn't connected" }, { dense: true }, 332), "label:away")!.wrap).toBe("detail")
        expect(label(draw({ state: "down", sub: "hasn't connected" }), "label:away")!.wrap).toBeUndefined()
        const code = { width: 260, height: 260, node: null }
        expect(label(draw({ state: "wait", sub: "waiting for the scan", code }, { dense: true }, 332), "label:away")!.wrap).toBe("detail")
    })

    it("get shorter where even two lines are too narrow, and then keep their hint", () => {
        const s = draw({ state: "idle", sub: "can't connect now" }, {}, 332)
        expect(label(s, "label:away")).toMatchObject({ name: "People", detail: "can't connect now", wrap: "detail" })
    })

    it("give the first line's name its room in the brief one", () => {
        const s = draw({}, { brief: true })
        const line = label(s, "label:up:home")!
        expect(line.max).toBeGreaterThanOrEqual(85)
        const next = node(s, "node:up:dish")!
        expect(line.x + line.max).toBeLessThanOrEqual(next.x - next.r)
    })
})

describe("people from outside, extras", () => {
    const code = { width: 260, height: 260, node: null }

    it.each(SIZES.slice(0, 3))("put the code where the phone is, whole and above everything it could cover, %s", (_, room, o) => {
        for (const via of ["modem", "vps"] as const) {
            const s = draw({ via, state: "wait", viaState: "live", code }, o, room)
            const slot = marks(s, "slot")[0]
            expect(slot).toMatchObject({ id: "code", y: 0, w: 260, h: 260 })
            expect(slot.x).toBeGreaterThanOrEqual(0)
            expect(slot.x + slot.w).toBeLessThanOrEqual(s.w)
            expect(node(s, "node:away")).toBeUndefined()
            expect(pathEnds(wire(s, "away:phone")!.d).from.y).toBe(260)
            const pill = marks(s, "pill")[0]
            expect(pill.y >= 260 || pill.x - 70 > slot.x + slot.w).toBe(true)
            const below = via === "vps" ? rack(s)!.y : node(s, "node:via")!.y - 22
            expect(below).toBeGreaterThan(label(s, "label:away")!.y)
        }
    })

    it.each(SIZES.slice(0, 3))("leave every port empty that has nothing to do with the code, %s", (_, room, o) => {
        const scan = (a: Partial<AwayInput>) => draw({ state: "wait", viaState: "live", ...a }, o, room)
        expect(art(scan({}), "stub").length).toBeGreaterThan(0)
        const s = scan({ code })
        expect(art(s, "stub")).toHaveLength(0)
        expect(art(s, "light").filter((l) => l.id?.startsWith("light:")).map((l) => l.id)).toEqual(["light:1", "light:2"])
    })

    it("has no room for a code in the brief one, so the phone stays", () => {
        const s = draw({ state: "wait", code }, { brief: true })
        expect(marks(s, "slot")).toHaveLength(0)
        expect(node(s, "node:away")).toBeDefined()
    })

    it.each(SIZES.slice(0, 3))("puts the provider's firewall between the phone and the VPS, %s", (_, room, o) => {
        const block = { label: "Provider's firewall", detail: "probably closed" }
        const s = draw({ via: "vps", state: "down", viaState: "live", block }, o, room)
        const band = art(s, "band")[0]
        const phone = node(s, "node:away")!
        expect(band.y).toBeGreaterThanOrEqual(phone.y + phone.r)
        expect(band.y + band.h).toBeLessThan(rack(s)!.y)
        expect(band.x).toBeGreaterThanOrEqual(0)
        expect(band.x + band.w).toBeLessThanOrEqual(s.w)
        expect(pathEnds(wire(s, "away:phone")!.d).to.y).toBe(band.y)
        expect(wire(s, "wire:block")!.state).toBe("idle")
        expect(art(draw({ via: "modem", block }), "band")).toHaveLength(0)
    })

    it("shows who still calls the old address, where there is room", () => {
        const lost = { name: "Reza and Mina", address: "203.0.113.57", note: "nobody answers here" }
        const s = draw({ lost })
        expect(node(s, "node:lost")!.state).toBe("down")
        expect(marks(s, "pill").find((p) => p.id === "pill:lost")).toMatchObject({ text: "203.0.113.57", code: true })
        expect(node(draw({ lost }, {}, 356), "node:lost")).toBeUndefined()
        expect(node(draw({ lost, via: "vps" }), "node:lost")).toBeUndefined()
    })
})
