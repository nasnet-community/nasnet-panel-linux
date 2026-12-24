import { describe, expect, it } from "vitest"
import { pathEnds, plugIn, placeBox } from "../geometry"
import { routerScene, splitPorts, type RouterSceneInput } from "../router-scene"
import type { Art, Mark, Scene } from "../scene"
import type { LineState, MachineLine, MachinePort, VpnState } from "../types"

const ports = (n: number, state: MachinePort["state"] = "works"): MachinePort[] => Array.from({ length: n }, (_, i) => ({ id: i + 1, name: `enp${i + 1}s0`, state }))
const line = (id: string, port: MachineLine["port"], state: LineState = "live", o: Partial<MachineLine> = {}): MachineLine => ({ id, port, label: id, state, ...o })
const fiber = (state: LineState = "live", o: Partial<MachineLine> = {}) => line("Home fiber", 1, state, { kind: "domestic", ...o })
const dish = (state: LineState = "live", o: Partial<MachineLine> = {}) => line("Starlink", 2, state, { kind: "foreign", ...o })
const both = (domestic: LineState, foreign: LineState) => ({ domestic: { label: "Domestic", state: domestic }, foreign: { label: "Foreign", state: foreign } })
const vpn = (state: VpnState) => ({ state, over: 2, label: "VPN" })
const draw = (o: Partial<RouterSceneInput>, room = 700) => routerScene({ ports: ports(4), wifi: true, name: "This router", more: (n) => `${n} more`, ...o }, room)

const art = <K extends Art["kind"]>(s: Scene, kind: K) => s.layers.flatMap((l) => ("art" in l ? l.art : [])).filter((a): a is Extract<Art, { kind: K }> => a.kind === kind)
const marks = <K extends Mark["kind"]>(s: Scene, kind: K) => s.marks.filter((m): m is Extract<Mark, { kind: K }> => m.kind === kind)
const pictures = (s: Scene) => s.layers.flatMap((l) => ("pictures" in l ? l.pictures : [])).map((p) => p.name)

describe("router drawing, cables", () => {
    it.each([1, 2, 3, 4, 5, 6, 7, 8].flatMap((n) => [{ n, room: 700 }, { n, room: 350 }]))("run from every port to its line: $n ports, $room px", ({ n, room }) => {
        for (let port = 1; port <= n; port++) {
            const up = draw({ ports: ports(n), up: [line("a", port)], down: [] }, room)
            const [node] = marks(up, "node")
            const [cable] = art(up, "cable")
            const ends = pathEnds(cable.d)
            expect(ends.from).toEqual({ x: node.x, y: node.y + node.r })
            const box = placeBox({ size: room < 480 ? "compact" : "wide", count: n, radio: true, x: cable.host!.x, y: cable.host!.y })
            const { end } = plugIn(box.size, 1, box.sockets[port - 1], "up")
            expect(ends.to.x).toBeCloseTo(end.x, 0)
            expect(ends.to.y).toBeCloseTo(end.y, 0)

            const down = draw({ ports: ports(n), up: [], down: [line("b", port)] }, room)
            const home = marks(down, "node")[0]
            expect(pathEnds(art(down, "cable")[0].d).to).toEqual({ x: home.x, y: home.y - home.r })
        }
    })

    it("gives a cable nobody claims a short end, and an empty port nothing", () => {
        const s = draw({ ports: [...ports(2, "cable"), { id: 3, name: "c", state: "dark" }], up: [line("a", 1)] })
        expect(art(s, "stub")).toHaveLength(1)
        expect(art(s, "light").map((l) => l.state)).toEqual(["cable", "cable"])
        expect(pictures(s).filter((p) => p.startsWith("plug"))).toHaveLength(2)
    })

    it("only dots a line whose port isn't known yet", () => {
        const s = draw({ up: [fiber("idle", { port: undefined })], down: [] })
        expect(art(s, "cable")).toHaveLength(0)
        expect(art(s, "wire").map((w) => w.state)).toEqual(["idle"])
    })

    it("hangs the cable loose over an empty port while it is looked for or lost", () => {
        const input = { ports: ports(4, "dark"), wifi: false, down: [] }
        const lost = art(draw({ ...input, up: [fiber("down")] }), "cable")[0]
        const planned = art(draw({ ...input, up: [fiber("idle")] }), "cable")[0]
        expect(lost.state).toBe("down")
        expect(planned.state).toBe("idle")
        expect(pathEnds(lost.d).to.y).toBeLessThan(pathEnds(planned.d).to.y)
    })

    it("draws a line over Wi-Fi as radio, never as a cable", () => {
        const s = draw({ up: [dish("live", { port: "wifi" })], down: [] })
        expect(art(s, "cable")).toHaveLength(0)
        expect(art(s, "arcs")).toMatchObject([{ state: "live" }])
        expect(marks(s, "sign")[0].state).toBe("live")
    })

    it.each([700, 350])("lights the Wi-Fi sign where the home side is left out, $0 px", (room) => {
        const s = draw({ up: [fiber(), dish()], down: [], wifiState: "live" }, room)
        expect(marks(s, "sign")[0].state).toBe("live")
        expect(marks(draw({ up: [fiber(), dish()], down: [] }, room), "sign")[0].state).toBe("")
        expect(marks(draw({ up: [fiber(), dish()], down: [line("air", "wifi", "idle")], wifiState: "live" }, room), "sign")[0].state).toBe("idle")
    })

    it("crosses out a dead cable, so red isn't the only sign", () => {
        expect(art(draw({ up: [fiber("down")] }), "cable")[0].cut).toBeDefined()
        expect(art(draw({ up: [fiber("live")] }), "cable")[0].cut).toBeUndefined()
    })
})

describe("router drawing, states", () => {
    const wires = (o: Partial<RouterSceneInput>) => art(draw({ up: [fiber(), dish()], ...o }), "wire").map((w) => w.state)

    it("is green all the way only when line, VPN and sites work", () => {
        expect(wires({ paths: both("live", "live"), vpn: vpn("working") })).toEqual(["live", "live", "live"])
        expect(wires({ paths: both("live", "idle"), vpn: vpn("outline") })).toEqual(["live", "idle", "idle"])
        expect(wires({ paths: both("live", "checking"), vpn: vpn("connecting") })).toEqual(["live", "checking", "checking"])
    })

    it("stops at a VPN that is down", () => {
        const s = draw({ up: [fiber(), dish()], paths: both("live", "down"), vpn: vpn("down") })
        expect(art(s, "wire").map((w) => w.state)).toEqual(["live", "down", "idle"])
        expect(art(s, "shield")[0].state).toBe("down")
        expect(marks(s, "pill").map((p) => p.state)).toEqual(["live", "down"])
    })

    it("carries nothing over a line that is down, whatever the rest claims", () => {
        expect(wires({ up: [fiber("down"), dish()], paths: both("live", "live"), vpn: vpn("working") })).toEqual(["down", "live", "live"])
        expect(wires({ up: [fiber(), dish("down")], paths: both("live", "live"), vpn: vpn("working") }).slice(1)).not.toContain("live")
    })

    it("draws what it doesn't know as plain, never as working", () => {
        const odd = "surprise" as LineState
        const s = draw({
            ports: [{ id: 1, name: "a", state: "odd" as MachinePort["state"] }, { id: 2, name: "b", state: undefined as unknown as "dark" }],
            up: [fiber(odd), { ...dish(), state: undefined as unknown as LineState }],
            paths: both(odd, odd),
            vpn: { over: 2, label: "VPN", state: "odd" as VpnState },
        })
        const states = [...art(s, "wire"), ...art(s, "cable"), ...marks(s, "node"), ...marks(s, "pill")].map((x) => x.state)
        expect(states).not.toContain("live")
        expect(states).not.toContain("down")
        expect(art(s, "light")).toHaveLength(0)
        expect(art(s, "shield")[0].state).toBe("outline")
    })

    it("leaves the shield out without a VPN and goes straight up", () => {
        const s = draw({ up: [fiber(), dish()], paths: both("live", "live"), vpn: { state: "none", label: "" } })
        expect(art(s, "shield")).toHaveLength(0)
        expect(art(s, "wire").map((w) => w.state)).toEqual(["live", "live"])
    })

    it("puts the shield on the line it runs over", () => {
        const s = draw({ up: [line("a", 1), line("b", 2)], paths: both("live", "live"), vpn: { state: "working", over: 1, label: "VPN" } })
        const a = marks(s, "node")[0]
        expect(art(s, "shield")[0].x).toBe(a.x)
        expect(marks(s, "pill").find((p) => p.text === "Foreign")!.x).toBe(a.x)
    })

    it("rings a marked port and one that is being checked", () => {
        const p = ports(3)
        expect(art(draw({ ports: [{ ...p[0], marked: true }, { ...p[1], state: "checking" }, p[2]] }), "ring")).toHaveLength(2)
    })
})

describe("router drawing, ports", () => {
    it("shows 8 and says how many more, but never drops one in use", () => {
        const many = ports(12, "dark")
        const { onBox, more } = splitPorts(many, new Set([12]))
        expect(onBox.map((p) => p.id)).toEqual([1, 2, 3, 4, 5, 6, 7, 12])
        expect(more).toBe(4)
        expect(marks(draw({ ports: many }), "label").some((l) => l.detail === "4 more")).toBe(true)
        expect(marks(draw({ ports: many }, 350), "label").some((l) => l.detail === "4 more")).toBe(true)
        expect(pictures(draw({ ports: many }))[0]).toBe("box-8-wide")
    })

    it("hangs USB adapters next to the box and still inside the drawing", () => {
        for (const room of [700, 350]) {
            const s = draw({ ports: [...ports(2), { id: "u", name: "enx00e04c680001", state: "works", usb: true }], up: [line("a", "u")] }, room)
            expect(pictures(s)).toContain(room < 480 ? "usb-compact" : "usb-wide")
            const name = marks(s, "portName").find((m) => m.onPage)!
            expect(name.full).toBe("enx00e04c680001")
            expect(name.x + 26).toBeLessThanOrEqual(s.w)
        }
    })

    it("draws a machine without any port as one empty box", () => {
        const s = draw({ ports: [], wifi: false })
        expect(pictures(s)).toEqual(["box-1-wide"])
        expect(marks(s, "portName")).toHaveLength(0)
    })
})

describe("router drawing, room", () => {
    const input = { up: [fiber(), dish()], down: [line("TV", 3), line("Home", "wifi")], paths: both("live", "live"), vpn: vpn("working") }

    it("turns compact under 480 px and can be told which", () => {
        expect(pictures(draw(input, 479))[0]).toBe("box-4-compact")
        expect(pictures(draw(input, 480))[0]).toBe("box-4-wide")
        expect(pictures(draw({ ...input, width: "compact" }, 900))[0]).toBe("box-4-compact")
    })

    it.each([332, 358, 420, 479, 480, 560, 700, 900])("keeps every circle inside at %i px", (room) => {
        for (const o of [input, { ...input, up: [fiber(), line("Second", 4, "live", { kind: "domestic" }), dish()] }]) {
            const s = draw(o, room)
            for (const n of marks(s, "node")) {
                expect(n.x - n.r).toBeGreaterThanOrEqual(0)
                expect(n.x + n.r).toBeLessThanOrEqual(s.w)
                expect(n.y + n.r).toBeLessThanOrEqual(s.h)
            }
        }
    })

    it("tells one-line setups by the kind of their line", () => {
        const one = (l: MachineLine) => draw({ up: [l], paths: both("live", "live"), vpn: { state: "working", over: l.port, label: "VPN" } })
        const node = (s: Scene) => marks(s, "node")[0].x
        // the VPN sits right above Starlink, but beside a domestic line, whose own sites don't need it
        expect(art(one(dish()), "shield")[0].x).toBe(node(one(dish())))
        expect(art(one(fiber()), "shield")[0].x).toBeGreaterThan(node(one(fiber())))
    })

    it("has a short version for phones, without port names", () => {
        const s = draw({ ...input, brief: true })
        expect(s.h).toBeLessThan(150)
        expect(marks(s, "portName")).toHaveLength(0)
        expect(marks(s, "node")).toHaveLength(3)
    })
})
