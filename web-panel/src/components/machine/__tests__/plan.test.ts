import { Building, Laptop } from "lucide-react"
import { describe, expect, it } from "vitest"
import { itemsOf, plan, TIME, type Change } from "../plan"
import { routerScene, type RouterSceneInput } from "../router-scene"
import type { Scene } from "../scene"
import { stripScene, type StripPort } from "../port-strip-scene"
import { serverScene, type ServerSceneInput } from "../server-scene"
import { routeScene, type RouteVpn } from "../vpn-route-scene"
import type { LineState, MachineLine, MachinePort, VpnState } from "../types"
import type { AwayInput } from "../way-in"

const ports = (state: MachinePort["state"]): MachinePort[] => [1, 2, 3, 4].map((id) => ({ id, name: `enp${id}s0`, state }))
const line = (id: string, port: MachineLine["port"], state: LineState, kind?: MachineLine["kind"]): MachineLine => ({ id, port, label: id, state, kind })
const lines = (fiber: LineState, dish: LineState) => [line("fiber", 1, fiber, "domestic"), line("dish", 2, dish, "foreign")]
const sites = (domestic: LineState, foreign: LineState) => ({ domestic: { label: "Domestic", state: domestic }, foreign: { label: "Foreign", state: foreign } })
const vpn = (state: VpnState) => ({ state, over: 2, label: "VPN" })
const router = (o: Partial<RouterSceneInput>, room = 700) => routerScene({ ports: ports("works"), wifi: true, name: "This router", more: (n) => `${n} more`, ...o }, room)
const server = (o: Partial<ServerSceneInput>, room = 700) => serverScene({ name: "This server", more: (n: number) => `${n} more`, ...o } as ServerSceneInput, room)

const front = (o: Partial<Record<number, Partial<StripPort>>> = {}, room = 700) => stripScene({
    name: "This router",
    ports: [1, 2, 3].map((id) => ({ id, name: `enp${id}s0`, title: "Not used", state: "cable" as const, tech: "Intel", usb: id === 3, action: "Use", ...o[id] })),
    wifi: { id: 9, name: "wlp4s0", title: "Home Wi-Fi", state: "works", tech: "Wi-Fi 6", ...o[9] },
}, room)
const fiberIn = { title: "Home fiber", state: "works" as const, use: { side: "in" as const, icon: Building, state: "live" as const } }
const tvOut = { title: "Home network", state: "works" as const, use: { side: "out" as const, icon: Laptop, state: "live" as const } }
const route = (vpns: [string, VpnState][], up = lines("live", "live")) => routeScene({
    ports: ports("works"), wifi: true, name: "This router", lines: up, sites: { label: "Foreign", state: vpns.some(([, s]) => s === "working") ? "live" : "down" },
    vpns: vpns.map(([id, state]): RouteVpn => ({ id, label: id, state, over: "dish" })),
}, 728)

const outside = (o: Partial<AwayInput>): AwayInput => ({ via: "modem", state: "live", name: "People away from home", viaName: "Your modem", ...o })

const at = (changes: Change[], id: string) => {
    const c = changes.find((x) => x.id === id)
    if (!c) throw new Error(`nothing happens to ${id}, only to ${changes.map((x) => x.id).join(", ")}`)
    return c
}

const SCENES: [string, Scene][] = [700, 350].flatMap((room): [string, Scene][] => [
    [`nothing yet, ${room}`, router({ up: [], down: [] }, room)],
    [`all of it, ${room}`, router({ up: lines("live", "live"), down: [line("tv", 3, "live"), line("air", "wifi", "live")], paths: sites("live", "live"), vpn: vpn("working") }, room)],
    [`all of it down, ${room}`, router({ up: lines("down", "down"), down: [line("tv", 3, "down")], paths: sites("down", "down"), vpn: vpn("down") }, room)],
    [`a line over Wi-Fi, ${room}`, router({ up: [line("air", "wifi", "live", "foreign")], down: [], paths: sites("down", "live") }, room)],
    [`people from outside, ${room}`, router({ up: lines("live", "live"), down: [], paths: sites("live", "live"), vpn: vpn("working"), away: outside({}) }, room)],
    [`people from outside past a VPS, ${room}`, router({ up: lines("live", "live"), down: [], paths: sites("live", "live"), vpn: vpn("working"), away: outside({ via: "vps", state: "down", viaState: "down", block: { label: "Firewall" } }) }, room)],
    [`their code, ${room}`, router({ up: lines("live", "live"), down: [], paths: sites("live", "live"), vpn: vpn("working"), away: outside({ state: "wait", viaState: "live", code: { width: 260, height: 260, node: null } }) }, room)],
    [`a server, ${room}`, server({ address: "203.0.113.24", internet: { label: "The internet", state: "live" }, connections: [{ id: "a", name: "A" }, { id: "b", name: "B" }], people: [{ id: "s", name: "Sara", state: "live" }, { id: "m", name: "Mina", state: "idle" }] }, room)],
    [`a code, ${room}`, server({ internet: { label: "The internet", state: "live" }, slot: { width: 300, height: 300, node: null, label: "Sara", state: "checking" } }, room)],
    [`nothing in the ports, ${room}`, front({}, room)],
    [`the ports in use, ${room}`, front({ 1: fiberIn, 2: tvOut, 3: tvOut, 9: { use: { side: "out", icon: Laptop, state: "live" } } }, room)],
]).concat([
    ["no VPN", route([])],
    ["three VPNs", route([["a", "working"], ["b", "outline"], ["c", "down"]])],
    ["a VPN over Wi-Fi", route([["a", "connecting"]], [line("dish", "wifi", "live", "foreign"), line("other", null, "live", "domestic")])],
])

describe("the parts of a drawing", () => {
    it.each(SCENES)("each have a name of their own: %s", (_, scene) => {
        const all = [...scene.layers.flatMap((l): { id?: string; after?: string }[] => ("pictures" in l ? l.pictures : l.art)), ...scene.marks]
        const ids = all.map((i) => i.id)
        expect(ids).not.toContain(undefined)
        expect(new Set(ids).size).toBe(ids.length)
        // whoever waits, waits for something that is there
        for (const i of all) if (i.after) expect(ids).toContain(i.after)
    })
})

describe("plan", () => {
    const working = { up: lines("live", "live"), down: [line("tv", 3, "live")], paths: sites("live", "live"), vpn: vpn("working") }

    it("does nothing when only numbers changed", () => {
        const speed = (detail: string) => router({ ...working, up: working.up.map((l) => ({ ...l, detail })) })
        expect(plan(speed("12 Mb/s"), speed("13 Mb/s"))).toEqual([])
    })

    it("draws lines that are found together one after the other", () => {
        const looking = router({ ports: ports("cable"), up: [], down: [] })
        const found = plan(looking, router({ ports: ports("works"), up: lines("live", "live"), down: [] }))
        const [first, second] = [at(found, "cable:up:fiber:0"), at(found, "cable:up:dish:0")]
        expect([first.act, second.act]).toEqual(["draw", "draw"])
        expect(second.start - first.start).toBe(80)
    })

    it("says a line works only when its cable has arrived", () => {
        const before = router({ ports: ports("cable"), up: lines("idle", "idle"), down: [] })
        const found = plan(before, router({ up: lines("live", "idle"), down: [] }))
        const cable = at(found, "cable:up:fiber:0")
        const label = found.find((c) => c.id.startsWith("light:1"))!
        expect(cable.act).toBe("draw")
        expect(label.start).toBeGreaterThanOrEqual(cable.start + TIME.cable)
    })

    it("fills the shield, then lets the flow through it to foreign sites", () => {
        const on = plan(router({ ...working, paths: sites("live", "idle"), vpn: vpn("outline") }), router(working))
        const [shield, out, pill] = [at(on, "vpn"), at(on, "to-vpn"), at(on, "site:foreign")]
        expect(shield.act).toBe("fill")
        expect(out.start).toBeGreaterThanOrEqual(shield.start + TIME.fill)
        expect(pill.start).toBeGreaterThan(out.start)
    })

    it("stops the flow before anything turns red", () => {
        const off = plan(router(working), router({ ...working, up: lines("live", "down"), paths: sites("live", "down"), vpn: vpn("down") }))
        const cable = at(off, "cable:up:dish:0")
        expect(cable).toMatchObject({ act: "stop", start: 0 })
        expect(at(off, "pill:foreign").start).toBeGreaterThanOrEqual(TIME.stop)
        expect(off.some((c) => c.id.includes("fiber"))).toBe(false)
    })

    it("lets a line that comes back light up, without drawing it again", () => {
        const back = plan(router({ ...working, up: lines("live", "down"), paths: sites("live", "down"), vpn: vpn("down") }), router(working))
        expect(at(back, "cable:up:dish:0").act).toBe("back")
        expect(at(back, "vpn").act).toBe("back")
    })

    it("opens the Wi-Fi once", () => {
        const air = (state: LineState) => router({ up: lines("live", "live"), down: [line("air", "wifi", state)] })
        const on = plan(air("idle"), air("live"))
        expect(on.filter((c) => c.act === "open")).toHaveLength(1)
        expect(plan(air("live"), air("live"))).toEqual([])
    })

    it("lets a person come and go without touching the others", () => {
        const people = (...names: string[]) => server({ internet: { label: "The internet", state: "live" }, connections: [], people: names.map((id) => ({ id, name: id, state: "live" as const })) })
        const change = plan(people("Sara", "Mina"), people("Sara", "Mina", "Reza"))
        expect(change.filter((c) => c.act === "enter" && c.now?.kind === "node")).toHaveLength(1)
        expect(change.filter((c) => c.act === "leave")).toHaveLength(0)
        expect(plan(people("Sara", "Mina", "Reza"), people("Sara", "Mina")).filter((c) => c.act === "leave").map((c) => c.id).some((id) => id.includes("Reza"))).toBe(true)
    })

    it.each(SCENES.flatMap(([a, before]) => SCENES.map(([b, after]) => [a, b, before, after] as const)))("ends soon, whatever turns into whatever: %s to %s", (_a, _b, before, after) => {
        for (const c of plan(before, after)) {
            expect(c.start).toBeGreaterThanOrEqual(0)
            expect(c.start).toBeLessThan(2500)
        }
    })

    it("runs a line into a port that gets a job, and lets the loose end go when it has arrived", () => {
        const used = plan(front(), front({ 1: fiberIn }))
        const cable = at(used, "cable:in:1")
        expect(cable.act).toBe("draw")
        expect(at(used, "stub:1").start).toBeGreaterThan(cable.start)
        // its words don't travel over the machine
        expect(at(used, "label:free:1")).toMatchObject({ act: "leave", start: 0 })
        expect(at(used, "label:in:1")).toMatchObject({ act: "enter" })
        expect(used.some((c) => c.id.endsWith(":2"))).toBe(false)
    })

    it("lets VPNs that change their order trade places, wires and all", () => {
        const swap = plan(route([["a", "working"], ["b", "outline"]]), route([["b", "outline"], ["a", "working"]]))
        expect(swap.map((c) => c.id).sort()).toEqual(["from-vpn:a", "from-vpn:b", "label:vpn:a", "label:vpn:b", "to-vpn:a", "to-vpn:b", "vpn:a", "vpn:b"])
        for (const c of swap) expect(c).toMatchObject({ act: "stay", moved: true, start: 0 })
        // a path can only bend into one that is built the same
        const steps = (c: Change, i: "was" | "now") => (c[i] as { d?: string }).d?.replace(/[^A-Z]/g, "")
        for (const c of swap) expect(steps(c, "now")).toBe(steps(c, "was"))
    })

    it("moves the VPNs first, then lets the next one take over", () => {
        const over = plan(route([["a", "working"], ["b", "outline"]]), route([["b", "working"], ["a", "outline"]]))
        expect(at(over, "to-vpn:a").act).toBe("stop")
        expect(at(over, "vpn:b")).toMatchObject({ act: "fill", start: TIME.move })
        expect(at(over, "from-vpn:b").start).toBeGreaterThan(at(over, "to-vpn:b").start)
    })

    it("keeps the tunnel of a person when their code goes", () => {
        const internet = { label: "The internet", state: "live" as const }
        const code = server({ internet, slot: { id: "sara", width: 300, height: 300, node: null, label: "Sara", state: "checking" } })
        const change = plan(code, server({ internet, people: [{ id: "sara", name: "Sara", state: "live" }] }))
        expect(at(change, "shield:sara")).toMatchObject({ act: "fill", moved: true })
        // the server gets to its new place first
        expect(at(change, "tunnel:sara").start).toBeGreaterThanOrEqual(TIME.move)
        expect(change.filter((c) => c.act === "leave").map((c) => c.id).sort()).toEqual(["label:slot", "slot"])
    })

    it("lets a phone in once the line and the modem work", () => {
        const set = (up: LineState, away: Partial<AwayInput>) => router({ up: lines(up, "live"), paths: sites("live", "live"), vpn: vpn("working"), away: outside(away) })
        const on = plan(set("idle", { state: "idle" }), set("live", {}))
        const [cable, link, phone] = [at(on, "cable:up:fiber:0"), at(on, "away:link"), at(on, "away:phone")]
        expect(link.start).toBeGreaterThan(cable.start)
        expect(phone.start).toBeGreaterThan(link.start)
        expect(at(on, "node:away").start).toBeGreaterThan(phone.start)
    })

    it("turns only the phone's part green when the code was scanned", () => {
        const set = (away: Partial<AwayInput>) => router({ up: lines("live", "live"), paths: sites("live", "live"), vpn: vpn("working"), away: outside(away) })
        const on = plan(set({ state: "wait", viaState: "live" }), set({ state: "live" }))
        expect(on.map((c) => c.id).sort()).toEqual(["away:phone", "label:away", "node:away"])
    })

    it("knows every part by its name", () => {
        expect(itemsOf(SCENES[1][1]).get("vpn")?.kind).toBe("shield")
    })
})
