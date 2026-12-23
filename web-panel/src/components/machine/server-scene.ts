import { Globe, Link as LinkIcon, Smartphone, Users } from "lucide-react"
import { clamp, curve, SERVERS, type Picture, type Rect } from "./geometry"
import { COMPACT_BELOW, known } from "./router-scene"
import { toneOf, type Art, type Mark, type Scene } from "./scene"
import type {
    LineState, MachineBlock, MachineConnection, MachineDomain, MachinePerson, MachineServer, MachineSlot, VpnState,
} from "./types"

export type ServerSize = "wide" | "compact" | "mini"

export interface ServerSceneInput {
    size?: ServerSize
    name: string
    address?: string
    /** The second light: something is being worked on or carried. */
    busy?: boolean
    /** The power light. */
    running?: boolean
    people?: MachinePerson[]
    connections?: MachineConnection[]
    servers?: MachineServer[]
    /** null leaves the internet out. */
    internet?: { label: string; state: LineState } | null
    block?: MachineBlock
    domain?: MachineDomain
    slot?: MachineSlot
    more: (people: number, devices: number) => { name: string; detail?: string }
    moreServers: (n: number) => string
}

const NODE = 22
const shieldState = (s: LineState): VpnState => (s === "live" ? "working" : s === "checking" ? "connecting" : s === "down" ? "down" : "outline")
/** Between a shield that failed and the server nothing runs. */
const inside = (s: LineState): LineState => (s === "down" ? "idle" : s)

/** Fits everybody into the row: whoever is left over becomes one last circle. */
export function fitPeople(people: MachinePerson[], room: number, more: ServerSceneInput["more"]): MachinePerson[] {
    if (people.length <= room) return people
    const rest = people.slice(room - 1)
    const states = new Set(rest.map((p) => known(p.state)))
    const devices = rest.reduce((n, p) => n + (p.devices ?? 0), 0)
    return [...people.slice(0, room - 1), {
        id: "more",
        ...more(rest.length, devices),
        // green only when it is true for all of them
        state: states.size === 1 ? [...states][0] : "plain",
        icon: Users,
        devices,
    }]
}

interface Rack { body: Rect; bottom: number }

class ServerDraft {
    readonly wires: Art[] = []
    readonly pictures: Picture[] = []
    readonly lights: Art[] = []
    readonly marks: Mark[] = []

    /** A server with its body's middle at cx. */
    rack(o: { id: string; size: ServerSize; cx: number; y: number; name: string; address?: string; running: boolean; unknown?: boolean; busy?: boolean }): Rack {
        const a = SERVERS[o.size]
        const x = Math.round(o.cx - a.body.w / 2)
        const dx = x - a.body.x
        const dy = o.y - a.body.y
        this.pictures.push({ id: `rack:${o.id}`, name: `server-${o.size}`, x: dx, y: dy, w: a.img.w, h: a.img.h })
        const [power, work] = a.leds as { x: number; y: number }[]
        if (o.running || o.unknown) this.lights.push({ id: `power:${o.id}`, kind: "light", x: dx + power.x, y: dy + power.y, r: 2.6, state: o.running ? "works" : "cable" })
        if (o.busy && work) this.lights.push({ id: `work:${o.id}`, kind: "light", x: dx + work.x, y: dy + work.y, r: 2.6, state: "works" })
        this.marks.push({
            id: `name:${o.id}`, kind: "label", look: "server", side: "right", code: true, max: a.name.w,
            x: dx + a.name.x, y: dy + a.name.y + (a.name.h - (o.address ? 36 : 20)) / 2, name: o.name, detail: o.address,
        })
        return { body: { x, y: o.y, w: a.body.w, h: a.body.h }, bottom: o.y + a.body.h }
    }

    wire(id: string, d: string, state: LineState, after?: string) { this.wires.push({ id, after, kind: "wire", d, state }) }

    node(o: { id: string; x: number; y: number; icon?: MachinePerson["icon"]; label: string; detail?: string; state: LineState; max: number }) {
        const after = `tunnel:${o.id}`
        this.marks.push({ id: `node:${o.id}`, after, kind: "node", x: o.x, y: o.y, r: NODE, icon: o.icon ?? Smartphone, state: o.state })
        this.marks.push({ id: `label:${o.id}`, after, state: o.state, kind: "label", side: "center", x: o.x, y: o.y + 26, max: o.max, name: o.label, detail: o.detail, tone: toneOf(o.state) })
    }

    scene(w: number, h: number): Scene {
        return { w, h: Math.ceil(h), layers: [{ art: this.wires }, { pictures: this.pictures }, { art: this.lights }], marks: this.marks }
    }
}

/** Everything in the server drawing with its place, for a container of the given width. */
export function serverScene(input: ServerSceneInput, room: number): Scene {
    const small = input.size ? input.size !== "wide" : room < COMPACT_BELOW
    const W = small ? clamp(room, 332, COMPACT_BELOW - 1) : clamp(room, 500, 740)
    if (input.servers?.length) return fleetScene(input, room, W)
    if (input.domain) return domainScene(input, input.domain, W, small)
    const size = input.size ?? (small ? "compact" : "wide")
    const C = W / 2
    const s = new ServerDraft()
    const net = input.internet
    const top = net ? (small ? 80 : input.slot ? 66 : input.block ? 72 : 104) : 2
    if (net) {
        s.marks.push({ id: "pill:net", kind: "pill", x: C, y: 0, h: 40, max: W, icon: Globe, text: net.label, state: known(net.state) })
        s.wire("net", `M${C} ${top + 2}V40`, known(net.state))
    }
    const rack = s.rack({ id: "this", size, cx: C, y: top, name: input.name, address: input.address, running: input.running ?? true, busy: input.busy })
    const T = rack.bottom
    const first = input.connections?.[0]?.name

    if (input.slot) {
        const { id = "slot", width: w, height: h, node, label, detail } = input.slot
        const state = known(input.slot.state)
        const y = Math.round(T) + 66
        s.wire(`tunnel:${id}`, `M${C} ${y}V${T - 2}`, state)
        s.wires.push({ id: `shield:${id}`, after: `tunnel:${id}`, kind: "shield", x: C, y: T + 33, r: 16, state: shieldState(state) })
        s.marks.push({ id: "label:slot", after: `shield:${id}`, state, kind: "label", side: "right", x: C + 26, y: T + (detail ? 16 : 24), max: W - C - 26, name: label, detail, tone: state === "checking" ? "wait" : toneOf(state) })
        s.marks.push({ id: "slot", kind: "slot", x: C - w / 2, y, w, h, node })
        return s.scene(W, y + h)
    }

    if (input.block) {
        const taken = input.block.kind === "taken"
        const w = Math.min(taken ? 400 : 420, W - 16)
        const h = taken ? 40 : 44
        const y = Math.round(T) + (taken ? 14 : 42)
        const mid = y + h / 2
        s.wires.push({ id: "block", kind: "band", x: C - w / 2, y, w, h, look: input.block.kind })
        const person = input.people?.[0]
        const state = known(person?.state ?? "idle")
        const sy = y + (taken ? 112 : 101)
        const py = y + (taken ? 198 : 180)
        const who = person?.id ?? "nobody"
        if (!taken) s.wire(`inside:${who}`, `M${C} ${y}V${T - 2}`, "idle")
        s.wire(`tunnel:${who}`, `M${C} ${py - NODE}V${sy + NODE}`, taken ? "idle" : state)
        s.wire("to-block", `M${C} ${sy - NODE}V${y + h + 4}`, taken ? "idle" : state)
        s.wires.push({ id: `shield:${who}`, kind: "shield", x: C, y: sy, r: NODE, state: "outline" }, { id: "block-cut", kind: "cut", x: C, y: mid, r: 11 })
        const half = w / 2 - 20 - 16
        s.marks.push({ id: "block-name", kind: "label", side: "right", x: C - w / 2 + 16, y: mid - 9, max: half, name: input.block.label })
        if (input.block.detail) s.marks.push({ id: "block-detail", kind: "label", side: "left", look: "machine", x: C + w / 2 - 16, y: mid - 9, max: half, name: input.block.detail, tone: "bad" })
        if (first) s.marks.push({ id: "way", kind: "label", side: "right", x: C + 32, y: sy - 9, max: W - C - 32, name: first })
        if (person) s.node({ id: person.id, x: C, y: py, icon: person.icon, label: person.name, detail: person.detail, state, max: W })
        return s.scene(W, py + 66)
    }

    const people = fitPeople(input.people ?? [], small ? 4 : 5, input.more)
    // before there are people, the ways in are what hangs on the server
    const ways = people.length ? [] : (input.connections ?? []).slice(0, small ? 3 : 4)
    const n = people.length || ways.length
    if (!n) return s.scene(W, T + 16)
    const py = Math.round(T) + (small ? 126 : 156)
    const r = n > 1 ? 14 : NODE
    const sy = ways.length ? T + (small ? 60 : 76) : n > 1 ? py - NODE - (small ? 32 : 46) : (T + py - NODE) / 2
    const side = W * (small ? 0.17 : 0.16)
    const spread = rack.body.w / W
    const xs = Array.from({ length: n }, (_, i) => (n === 1 ? C : side + ((W - 2 * side) * i) / (n - 1)))
    const max = (x: number) => (n === 1 ? W : Math.min((W - 2 * side) / (n - 1) - 8, 2 * Math.min(x, W - x)))
    const enter = (id: string, x: number, state: LineState) => {
        const sx = C + (x - C) * Math.min(0.55, spread * 0.8)
        s.wire(`inside:${id}`, curve({ x, y: sy - (ways.length ? NODE : r) }, { x: Math.abs(x - C) < 0.5 ? x : sx, y: T - 2 }), inside(state), `shield:${id}`)
    }
    people.forEach((p, i) => {
        const x = xs[i]
        const state = known(p.state)
        s.wire(`tunnel:${p.id}`, `M${x} ${py - NODE}V${sy + r}`, state)
        enter(p.id, x, state)
        s.wires.push({ id: `shield:${p.id}`, after: `tunnel:${p.id}`, kind: "shield", x, y: sy, r, state: shieldState(state) })
        s.node({ id: p.id, x, y: py, icon: p.icon, label: p.name, detail: p.detail, state, max: max(x) })
    })
    ways.forEach((c, i) => {
        const state = known(c.state ?? "plain")
        enter(c.id, xs[i], state)
        s.wires.push({ id: `shield:${c.id}`, kind: "shield", x: xs[i], y: sy, r: NODE, state: shieldState(state) })
        s.marks.push({ id: `label:${c.id}`, after: `shield:${c.id}`, state, kind: "label", side: "center", x: xs[i], y: sy + 26, max: max(xs[i]), name: c.name, detail: c.detail, tone: toneOf(state) })
    })
    if (ways.length) return s.scene(W, sy + 66)
    if (first && n === 1) s.marks.push({ id: "way", kind: "label", side: "right", x: C + r + 10, y: sy - 9, max: W - C - r - 10, name: first })
    return s.scene(W, py + (small ? 64 : 66))
}

/** The domain points at a server that isn't this one. */
function domainScene(input: ServerSceneInput, domain: MachineDomain, W: number, small: boolean): Scene {
    const s = new ServerDraft()
    const mini = SERVERS.mini.body
    const y = input.internet === null ? 2 : small ? 80 : 96
    const outline = small ? W - mini.w - 14 : mini.w
    const me = small ? mini.w / 2 : Math.round(W * 0.256)
    const it = small ? W - outline / 2 - 1 : W - me
    if (input.internet) {
        s.marks.push({ id: "pill:net", kind: "pill", x: me, y: 0, h: 40, max: 2 * me, icon: Globe, text: input.internet.label, state: known(input.internet.state) })
        s.wire("net", `M${me} ${y + 2}V40`, known(input.internet.state))
    }
    const b = s.rack({ id: "this", size: "mini", cx: me, y, name: input.name, address: input.address, running: input.running ?? true, busy: input.busy }).bottom
    s.wires.push({ id: "other", kind: "band", x: it - outline / 2, y, w: outline, h: mini.h, look: "outline" })
    s.marks.push({ id: "name:other", kind: "label", look: "machine", code: true, side: "right", x: it - outline / 2 + (small ? 10 : 20), y: y + mini.h / 2 - 18, max: outline - (small ? 16 : 30), name: domain.other.name, detail: domain.other.address })
    const C = W / 2
    const p = b + 100
    s.wire("tunnel:people", `M${C} ${p + 84}V${p + 40}`, "checking")
    s.wire("to-this", `M${C} ${p}C${C} ${p - 58} ${me} ${p - 34} ${me} ${b - 2}`, "idle")
    s.wire("to-other", `M${C} ${p}C${C} ${p - 58} ${it} ${p - 34} ${it} ${b + 4}`, "down")
    s.marks.push({ id: "domain", kind: "pill", x: C, y: p, h: 40, max: W, icon: LinkIcon, text: domain.name, state: "plain" })
    // under the curves, on the outer side of each
    const at = small ? p - 26 : p - 58
    s.marks.push({ id: "should", kind: "label", look: "small", side: "left", x: small ? C - 84 : me + 21, y: at, max: small ? C - 84 : me + 21, detail: domain.should })
    s.marks.push({ id: "now", kind: "label", look: "small", side: "right", x: small ? C + 84 : it - 21, y: at, max: W - (small ? C + 84 : it - 21), detail: domain.now, tone: "bad" })
    if (!domain.people) return s.scene(W, p + 56)
    s.node({ id: "people", x: C, y: p + 106, icon: Users, label: domain.people.label, detail: domain.people.detail, state: "checking", max: W })
    return s.scene(W, p + 168)
}

const FLEET = 3

/** Several servers: next to each other, or under each other on one trunk when there is no room. */
function fleetScene(input: ServerSceneInput, room: number, W0: number): Scene {
    const all = input.servers ?? []
    const list = all.slice(0, FLEET)
    const more = all.length - list.length
    const s = new ServerDraft()
    const mini = SERVERS.mini.body
    const net = input.internet
    const netState = known(net?.state)
    const n = list.length
    const needed = 8 + n * (mini.w + 8)
    const stacked = input.size ? input.size !== "wide" : room < needed
    const light = (v: MachineServer) => ({ running: known(v.state) === "live", unknown: known(v.state) !== "down" })
    const toNet = (v: MachineServer): LineState => (known(v.state) === "live" ? netState : known(v.state))

    if (stacked) {
        const W = Math.min(W0, 420)
        const top = net ? 62 : 2
        const step = mini.h + 26
        const x = 24
        if (net) s.marks.push({ id: "pill:net", kind: "pill", x: 90, y: 0, h: 40, max: 180, icon: Globe, text: net.label, state: netState })
        list.forEach((v, i) => {
            const y = top + i * step
            const mid = y + mini.h / 2
            const state = known(v.state)
            if (net) s.wire(`net:${v.id}`, `M${x + 4} ${mid}H20Q8 ${mid} 8 ${mid - 12}V${i ? top + (i - 1) * step + mini.h / 2 - 12 : "32Q8 20 20 20H60"}`, toNet(v))
            const rack = s.rack({ id: v.id, size: "mini", cx: x + mini.w / 2, y, name: v.name, address: v.address, busy: v.busy, ...light(v) })
            if (!v.people) return
            const right = rack.body.x + rack.body.w
            const px = right + (W - right) / 2 + 6
            const people = known(v.people.state)
            s.wire(`tunnel:${v.id}`, `M${px - NODE} ${mid - 12}H${right - 2}`, state === "live" ? people : inside(state))
            s.node({ id: v.id, x: px, y: mid - 12, icon: Users, label: v.people.label, detail: v.people.detail, state: people, max: W - right - 6 })
        })
        const end = top + n * step - 8
        if (more) s.marks.push({ id: "more", kind: "label", look: "small", side: "right", x, y: end, max: W - x, detail: input.moreServers(more) })
        return s.scene(W, end + (more ? 18 : 4))
    }

    const W = clamp(room, Math.max(500, needed), 740)
    const C = W / 2
    const step = n > 1 ? Math.min((W - mini.w - 16) / (n - 1), 300) : 0
    const y = net ? 104 : 2
    if (net) s.marks.push({ id: "pill:net", kind: "pill", x: C, y: 0, h: 40, max: W, icon: Globe, text: net.label, state: netState })
    let bottom = y + mini.h
    list.forEach((v, i) => {
        const off = i - (n - 1) / 2
        const cx = C + off * step
        const state = known(v.state)
        const tx = C + off * 30
        if (net) s.wire(`net:${v.id}`, off === 0 ? `M${C} ${y + 2}V40` : `M${cx} ${y + 2}C${cx} 62 ${tx} 84 ${tx} 40`, toNet(v))
        const b = s.rack({ id: v.id, size: "mini", cx, y, name: v.name, address: v.address, busy: v.busy, ...light(v) }).bottom
        if (!v.people) return
        const people = known(v.people.state)
        const py = b + 160
        const sy = (b + py - NODE) / 2
        s.wire(`tunnel:${v.id}`, `M${cx} ${py - NODE}V${sy + 14}`, people)
        s.wire(`inside:${v.id}`, `M${cx} ${sy - 14}V${b - 2}`, state === "live" ? inside(people) : inside(state), `shield:${v.id}`)
        s.wires.push({ id: `shield:${v.id}`, after: `tunnel:${v.id}`, kind: "shield", x: cx, y: sy, r: 14, state: shieldState(people) })
        s.node({ id: v.id, x: cx, y: py, icon: Users, label: v.people.label, detail: v.people.detail, state: people, max: n > 1 ? step - 10 : W })
        bottom = Math.max(bottom, py + 66)
    })
    if (more) s.marks.push({ id: "more", kind: "label", look: "small", side: "center", x: C, y: bottom + 4, max: W, detail: input.moreServers(more) })
    return s.scene(W, bottom + (more ? 24 : 2))
}
