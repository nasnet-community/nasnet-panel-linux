import type { ReactNode } from "react"
import { Building, Globe, Laptop, MapPin, SatelliteDish, Smartphone } from "lucide-react"
import { portNames } from "./names"
import {
    beyond, clamp, curve, dropPath, leadPath, MAX_PORTS, placeBox, placeUsb, plugIn, stubPath, BOXES, USB,
    type Direction, type Picture, type PlacedBox, type Point, type Rect, type Socket,
} from "./geometry"
import { toneOf, type Art, type Mark, type Scene } from "./scene"
import { drawWayIn, facing, long, rackAt, viaDetail, wayInLevels, type AwayInput } from "./way-in"
import type {
    BoxSize, LineState, MachineLine, MachinePath, MachinePort, MachineVpn, PortId, PortState, SetupKind, VpnState,
} from "./types"

export interface RouterSceneInput {
    ports: MachinePort[]
    wifi: boolean
    width?: BoxSize
    up?: MachineLine[]
    down?: MachineLine[]
    paths?: { domestic?: MachinePath; foreign?: MachinePath }
    vpn?: MachineVpn
    /** Takes the place of the domestic sites. */
    away?: AwayInput
    setup?: SetupKind
    /** What is written on the box. */
    name: string
    /** Said when the machine has more ports than the box can show. */
    more?: (n: number) => string
    /** Phones: a smaller box without port names. */
    dense?: boolean
    /** Phones: only the lines, a small box and the Wi-Fi, for steps where the drawing just reminds. */
    brief?: boolean
    /** Takes the place of the Wi-Fi's circle, such as a phone with its list of networks. */
    screen?: (at: Rect, brief: boolean) => ReactNode
    screenNote?: string
    /** The Wi-Fi's own state, for a drawing that leaves the home side out. */
    wifiState?: LineState
}

/** Below this the box keeps its shape but gets narrower. */
export const COMPACT_BELOW = 480
const STATES: LineState[] = ["idle", "plain", "checking", "live", "down"]
const PORT_STATES: PortState[] = ["works", "cable", "dark", "checking"]
const VPN_STATES: VpnState[] = ["outline", "connecting", "working", "down", "none"]

// anything this version doesn't know is drawn as "nothing special", never as working
export const known = (state: LineState | undefined): LineState => (state && STATES.includes(state) ? state : "plain")
export const knownPort = (state: PortState | undefined): PortState | "unknown" => (state && PORT_STATES.includes(state) ? state : "unknown")
export const knownVpn = (state: VpnState | undefined): VpnState => (state && VPN_STATES.includes(state) ? state : "outline")

export const portsOf = (line: MachineLine): (PortId | "wifi")[] =>
    [line.port, ...(line.morePorts ?? [])].filter((p): p is PortId => p !== undefined && p !== null)

/** Which ports fit on the box. A port in use is never the one left out. */
export function splitPorts(ports: MachinePort[], used: Set<PortId | "wifi">) {
    const onBox = ports.filter((p) => !p.usb)
    const usb = ports.filter((p) => p.usb)
    if (onBox.length <= MAX_PORTS) return { onBox, usb, more: 0 }
    const spare = Math.max(0, MAX_PORTS - onBox.filter((p) => used.has(p.id)).length)
    let left = spare
    const shown = onBox.filter((p) => used.has(p.id) || left-- > 0).slice(0, MAX_PORTS)
    return { onBox: shown, usb, more: onBox.length - shown.length }
}

/** The kind of setup, from the prop or from what the lines say about themselves. */
export function setupOf(up: MachineLine[], setup?: SetupKind): SetupKind {
    if (setup) return setup
    if (up.length > 1) return "two_lines"
    return up[0]?.kind === "foreign" ? "starlink_only" : "domestic_only"
}

export function vpnLineOf(up: MachineLine[], vpn?: MachineVpn): MachineLine | undefined {
    const over = vpn?.over
    return (over !== undefined && over !== null ? up.find((l) => portsOf(l).includes(over)) : undefined)
        ?? up.find((l) => l.kind === "foreign")
        ?? up[up.length - 1]
}

export function kindOf(line: MachineLine, up: MachineLine[], setup: SetupKind, vpn?: MachineVpn): "domestic" | "foreign" {
    if (line.kind) return line.kind
    if (setup === "starlink_only") return "foreign"
    if (setup === "domestic_only") return "domestic"
    return line === vpnLineOf(up, vpn) ? "foreign" : "domestic"
}

/** Nobody comes in from outside over Starlink, so there they are left out. */
export function awayOf(input: RouterSceneInput): AwayInput | undefined {
    return setupOf(input.up ?? [], input.setup) === "starlink_only" ? undefined : input.away
}

/** The line they come in on. */
export function awayLineOf(up: MachineLine[], away: AwayInput, setup: SetupKind, vpn?: MachineVpn): MachineLine | undefined {
    const { over } = away
    return (over !== undefined && over !== null ? up.find((l) => portsOf(l).includes(over)) : undefined)
        ?? up.find((l) => kindOf(l, up, setup, vpn) === "domestic")
}

interface Placed {
    port: MachinePort
    state: PortState | "unknown"
    socket: Socket
    gap: number
    name: string
}

/** The box with its ports, lights, names and whatever is plugged in. */
export class Machine {
    readonly box: PlacedBox
    readonly placed: Placed[] = []
    readonly under: Art[] = []
    readonly back: Art[] = []
    readonly over: Art[] = []
    readonly plugs: Picture[] = []
    readonly pictures: Picture[] = []
    readonly marks: Mark[] = []
    private readonly busy = new Map<PortId, string>()

    constructor(o: { size: BoxSize; k: number; x: number; y: number; onBox: MachinePort[]; usb: MachinePort[]; radio: boolean; showNames: boolean }) {
        const { size, k } = o
        this.box = placeBox({ size, count: o.onBox.length, radio: o.radio, x: o.x, y: o.y, k })
        const { names, tight } = portNames(o.onBox.map((p) => p.name), this.box.gap / k)
        this.pictures.push(...this.box.pictures)
        o.onBox.forEach((port, i) => {
            const socket = this.box.sockets[i]
            this.placed.push({ port, state: knownPort(port.state), socket, gap: this.box.gap, name: names[i] })
            if (o.showNames) this.marks.push({ id: `port:${port.id}`, kind: "portName", x: socket.label.x, y: socket.label.y - 8, text: names[i], full: port.name, tight })
        })
        let x = this.box.body.x + this.box.body.w + 16 * k
        for (const port of o.usb) {
            const at = placeUsb(size, x, this.box.sockets[0].y, k)
            const [name] = portNames([port.name], 70).names
            this.placed.push({ port, state: knownPort(port.state), socket: at.socket, gap: 99 * k, name })
            this.pictures.push({ ...at.picture, id: `usb:${port.id}` })
            // its own short cable, which runs behind the box to a USB socket
            const y = at.body.y + at.body.h * 0.34
            const from = this.box.body.x + this.box.body.w - 6 * k
            this.under.push({ id: `usb-cable:${port.id}`, kind: "cable", size, k: k * 0.8, state: "plain", d: `M${from} ${y - 3 * k}C${from + 12 * k} ${y - 3 * k} ${x - 6 * k} ${y + 4 * k} ${x + 6 * k} ${y}` })
            if (o.showNames) this.marks.push({ id: `port:${port.id}`, kind: "portName", x: at.socket.label.x, y: at.socket.label.y - 8, text: name, full: port.name, tight: true, onPage: true })
            x += at.body.w + 16 * k
        }
    }

    find(id: PortId | "wifi" | null | undefined): Placed | undefined {
        return id === null || id === undefined ? undefined : this.placed.find((p) => p.port.id === id)
    }

    /** Runs a line's cable from its circle into a port, or shows that the cable is missing. */
    connect(at: Placed, way: Direction, state: LineState, to: Point, straightTo?: number, line?: string) {
        const { size, k } = this.box
        const { socket, gap, name } = at
        const id = line && `cable:${line}`
        const plugId = line && `plug:${line}`
        this.busy.set(at.port.id, id ?? "")
        const path = (end: Point) => way === "up"
            ? dropPath(to, end, straightTo)
            : leadPath(end, socket, gap, name.length, to, k)
        const list = way === "up" ? this.over : this.back
        if (at.state === "dark" && state !== "live") {
            // no cable is in: a line that is looked for hangs loose over its port, a planned one is only dotted
            const lost = way === "up" && (state === "checking" || state === "down")
            const plug = plugIn(size, k, socket, way, lost ? 34 : 0)
            if (lost) this.plugs.push({ ...plug.picture, id: plugId })
            const end = lost ? plug.end : { x: socket.x, y: way === "up" ? socket.y - 3 * k : socket.y + socket.h + 3 * k }
            list.push({ id, kind: "cable", size, k, d: path(end), state: lost ? state : "idle", host: socket.host })
            return
        }
        const plug = plugIn(size, k, socket, way)
        this.plugs.push({ ...plug.picture, id: plugId, after: id })
        const shown = state === "idle" ? "plain" : state
        list.push({
            id, clears: `stub:${at.port.id}`, kind: "cable", size, k, d: path(plug.end), state: shown, host: socket.host,
            cut: shown === "down" ? { x: to.x, y: to.y + (way === "up" ? 17 : -15) * Math.max(k, 0.8) } : undefined,
        })
    }

    /** Lights, rings and the cables nobody has claimed. Call it last. */
    finish(lineOn: (id: PortId) => LineState | undefined) {
        const { size, k } = this.box
        const lights: Art[] = []
        let asked = 0
        for (const { port, state, socket, gap } of this.placed) {
            if (port.marked || state === "checking") {
                const next = gap - 2 * k
                const w = Math.min(2 * Math.max(socket.w / 2 + 8 * k, 25 * k, socket.led.x - socket.x + 7 * k), next)
                const top = Math.min(socket.y - 7 * k, socket.led.y - 6 * k)
                lights.push({ id: `ring:${port.id}`, asked: state === "checking" ? asked++ : undefined, kind: "ring", x: socket.x - w / 2, y: top, w, h: (k === 1 ? socket.label.y + 11 : socket.y + socket.h + 7 * k) - top, r: 8 * k })
            }
            const line = lineOn(port.id)
            const lit = state === "works" || (state === "unknown" && line === "live") ? "works"
                : state === "cable" || state === "checking" || (state === "unknown" && (line === "plain" || line === "checking")) ? "cable" : null
            if (lit) lights.push({ id: `light:${port.id}`, after: this.busy.get(port.id), kind: "light", x: socket.led.x, y: socket.led.y, r: 3 * (k < 1 ? 0.8 : k), state: lit })
            if (lit && !this.busy.has(port.id)) {
                const plug = plugIn(size, k, socket, "up")
                this.plugs.push({ ...plug.picture, id: `plug:port:${port.id}` })
                this.over.unshift({ id: `stub:${port.id}`, kind: "stub", ...stubPath(plug.end, socket.host, k), from: plug.end, size, k, host: socket.host })
            }
        }
        this.back.unshift(...lights)
    }

    layers(art: Art[]): Scene["layers"] {
        return [{ art: this.under }, { pictures: this.pictures }, { art: [...this.back, ...art] }, { pictures: this.plugs }, { art: this.over }]
    }
}

const lineIcon = (line: MachineLine, kind: "domestic" | "foreign" | "down") =>
    line.icon ?? (kind === "foreign" ? SatelliteDish : kind === "domestic" ? Building : line.port === "wifi" ? Smartphone : Laptop)

/** Internet lines left to right, so their cables cross as little as possible. */
function sortUp(up: MachineLine[], order: Map<PortId | "wifi", number>, kind: (l: MachineLine) => string): MachineLine[] {
    let last = -1
    const at = new Map(up.map((l) => {
        const own = portsOf(l).map((p) => order.get(p)).find((v) => v !== undefined)
        last = own ?? last + 0.5 // a line without a port keeps its place next to the others
        return [l, last]
    }))
    const sorted = [...up].sort((a, b) => at.get(a)! - at.get(b)!)
    if (up.length < 3) return sorted
    const mean = (k: string) => { const v = sorted.filter((l) => kind(l) === k).map((l) => at.get(l)!); return v.reduce((a, b) => a + b, 0) / (v.length || 1) }
    const first = mean("foreign") < mean("domestic") ? "foreign" : "domestic"
    return [...sorted.filter((l) => kind(l) === first), ...sorted.filter((l) => kind(l) !== first)]
}

/** Everything in the router drawing with its place, for a container of the given width. */
export function routerScene(input: RouterSceneInput, room: number): Scene {
    if (input.brief) return briefScene(input)
    const size = input.width ?? (room < COMPACT_BELOW ? "compact" : "wide")
    const small = size === "compact"
    const k = small && input.dense ? 0.7 : 1
    const up = input.up ?? []
    const down = [...(input.down ?? [])].sort((a, b) => Number(a.port === "wifi") - Number(b.port === "wifi"))
    const away = awayOf(input)
    const told = setupOf(up, input.setup)
    // with only the home line there yet, the way in and the way out both run over it
    const setup = away && up.length === 1 && kindOf(up[0], up, told, input.vpn) === "domestic" ? "domestic_only" : told
    const vpn = input.vpn && knownVpn(input.vpn.state) !== "none" ? input.vpn : undefined
    const vpnState = knownVpn(vpn?.state)
    const kind = (l: MachineLine) => kindOf(l, up, setup, input.vpn)
    const used = new Set([...up, ...down].flatMap(portsOf))
    // beside a code to scan only the cables of the way there count
    const ports = away?.code ? input.ports.map((p) => (used.has(p.id) ? p : { ...p, state: "dark" as const })) : input.ports
    const { onBox, usb, more } = splitPorts(ports, used)
    const radio = input.wifi || used.has("wifi")

    const nr = k < 1 ? 18 : 22
    const vr = k < 1 ? 14 : nr
    const sh = k < 1 ? 34 : 40
    const near = nr + (k < 1 ? 7 : 10)
    const boxW = BOXES[size][1].body.w * k
    const hang = usb.length ? 16 * k + usb.length * (USB[size].body.w + 16) * k : 0
    const W = Math.max(small ? clamp(room, 332, COMPACT_BELOW - 1) : clamp(room, 500, 740), boxW + hang + 8)
    const C = W / 2
    const order = new Map<PortId | "wifi", number>([...onBox, ...usb].map((p, i) => [p.id, i]))
    const lines = sortUp(up, order, kind)
    const n = lines.length
    const way = away && wayInLevels(away, small ? (k < 1 ? "dense" : "compact") : "wide")
    const paths = { domestic: away ? undefined : input.paths?.domestic, foreign: input.paths?.foreign }
    const inset = Math.round(W * (small ? (away ? 0.236 : input.paths ? (k < 1 ? 0.253 : 0.25) : 0.19) : 0.27))
    const turned = n === 2 && setup === "two_lines" && kind(lines[1]) === "domestic"
    // names stand between the two on phones, so the way out goes further to the side
    const other = away && small ? Math.max(Math.round(W * 0.217), k < 1 ? 0 : 78) : inset
    const L = turned ? other : inset
    const R = W - (turned ? inset : other)
    const sites = [(away || paths.domestic) && "domestic", paths.foreign && "foreign"].filter(Boolean)
    const crowded = up.length > 2 && radio ? 24 : 0 // three circles in a row reach over the antennas
    const above = small && up.length > 2 ? 20 : 0
    const lineY = way ? way.line : sites.length ? (small ? (k < 1 ? 113 : 164) : 200) : up.length ? nr + 2 + above : 0
    const boxY = up.length || sites.length ? lineY + (small ? (k < 1 ? 48 : 44) : 52) + crowded : radio ? (small ? 40 : 60) : 2
    const m = new Machine({ size, k, x: Math.round(Math.max(4, Math.min((W - boxW) / 2, W - boxW - hang))), y: boxY, onBox, usb, radio, showNames: k === 1 })
    const { box } = m
    const art: Art[] = []
    const marks = m.marks
    const wire = (id: string, d: string, state: LineState, after?: string) => { art.push({ id, after, kind: "wire", d, state }) }
    // what of a line comes first: everything else about it waits for that
    const first = (side: "up" | "down", l: MachineLine) => {
        const ports = portsOf(l)
        return `${ports.some((p) => m.find(p)) ? "cable" : ports.includes("wifi") ? "arcs" : "wire"}:${side}:${l.id}${ports.some((p) => m.find(p)) ? ":0" : ""}`
    }

    if (!small) {
        const extra = more && input.more ? input.more(more) : undefined
        marks.push({ id: "name", kind: "label", side: "right", look: "ink", x: box.name.x, y: box.name.y - (extra ? 16 : 8), max: Math.max(60, box.name.w), name: input.name, detail: extra })
    } else if (more && input.more) {
        marks.push({ id: "more", kind: "label", side: "right", look: "small", x: box.body.x + 4, y: box.bottom + 5, max: 100, detail: input.more(more) })
    }

    // the lines, their circles and their cables
    // Starlink alone keeps its side, the way in stands where the home line will be
    const alone = away && setup === "two_lines" ? R : C
    const from = small ? 30 : Math.max(box.body.x, nr + 2)
    const to = W - (small ? 78 : 110)
    const xs = lines.map((_, i) => (n === 1 ? alone : n === 2 ? (i ? R : L) : from + ((to - from) * i) / (n - 1)))
    const yOf = (l: MachineLine) => lineY - (small && n === 2 && setup === "two_lines" && sites.length && kind(l) === "domestic" ? (k < 1 ? 22 : 44) : 0)
    lines.forEach((l, i) => {
        const x = xs[i]
        const y = yOf(l)
        const state = known(l.state)
        const ports = portsOf(l)
        const onWifi = ports.includes("wifi")
        const found = ports.map((p) => m.find(p)).filter((p) => p !== undefined)
        const part = `up:${l.id}`
        const after = first("up", l)
        found.forEach((at, j) => m.connect(at, "up", state, { x, y: y + nr }, y < lineY ? lineY + 10 : undefined, `${part}:${j}`))
        if (onWifi) art.push({ id: `arcs:${part}`, kind: "arcs", x, y, angle: 90, from: nr + 7, to: boxY - y - 5, state })
        else if (!found.length && state !== "down") wire(`wire:${part}`, `M${x} ${y + nr + 3}V${boxY}`, state)
        marks.push({ id: `node:${part}`, after, kind: "node", x, y, r: nr, icon: lineIcon(l, kind(l)), state })
        const label = { id: `label:${part}`, after, state, kind: "label" as const, name: l.label, tone: toneOf(state, l.tone), detail: small && (n > 1 || x > C) && sites.length ? undefined : l.detail }
        const top = (detail?: string) => y - (detail ? 17 : 9)
        if (away && small && setup === "domestic_only" && n === 1) {
            // too narrow between the antennas, so its name goes on top, between the way in and the way out
            marks.push({ ...label, detail: undefined, side: "center", x, y: y - nr - 20, max: R - L - 16 })
        } else if (setup === "domestic_only" && n === 1 && sites.length) {
            // both ways out leave this circle at its sides, so its name goes below them
            marks.push({ ...label, side: "right", x: x + 30, y: lineY + 8, max: (radio ? box.body.x + box.body.w - 46 * k : W) - x - 34 })
        } else if (n <= 2) {
            const right = x <= C
            const across = small && sites.length ? R - L - near - 14 : (R - L) / 2 - near - 4
            marks.push({ ...label, side: right ? "right" : "left", x: x + (right ? near : -near), y: top(label.detail), max: x === C ? (radio && !sites.length ? box.body.x + box.body.w - 46 * k : W) - x - near : across })
        } else if (small) {
            // too narrow next to each other, so each name goes beside its own wire, above the circle
            marks.push({ ...label, detail: undefined, side: "right", x: x + 8, y: y - nr - 20, max: i === n - 1 ? W - x - 8 : xs[i + 1] - x - 16 })
        } else {
            marks.push({ ...label, side: "right", x: x + near, y: top(label.detail), max: i === n - 1 ? W - x - near : xs[i + 1] - x - nr - near - 8 })
        }
    })

    if (sites.length) drawSites()

    // the home side
    const homeY = Math.round(box.bottom) + (small ? 60 : 68)
    const screen = input.screen && down.some((l) => l.port === "wifi")
    const beside = small && !sites.length && down.length === 1 && !screen
    down.forEach((l, i) => {
        const x = beside ? C : down.length === 1 ? C : L + ((R - L) * i) / (down.length - 1)
        const state = known(l.state)
        const top = homeY - nr
        const ports = portsOf(l)
        const found = ports.map((p) => m.find(p)).filter((p) => p !== undefined)
        const part = `down:${l.id}`
        const after = first("down", l)
        found.forEach((at, j) => m.connect(at, "down", state, { x: x + (j - (found.length - 1) / 2) * 7, y: top }, undefined, `${part}:${j}`))
        const onWifi = ports.includes("wifi")
        if (onWifi) art.push({ id: `arcs:${part}`, kind: "arcs", x, y: box.bottom - 3, angle: 90, from: 16, to: top - box.bottom - (screen ? 4 : 5), state })
        else if (!found.length) wire(`wire:${part}`, `M${x} ${box.bottom + 7}V${top}`, state)
        if (onWifi && screen && input.screen) {
            const w = small ? 150 : 196
            const at = { x: clamp(x - w / 2, 0, W - w), y: homeY - nr - 2, w, h: 130 }
            marks.push({ id: "screen", kind: "slot", ...at, node: input.screen(at, false) })
            if (input.screenNote && !small && W - at.x - w > 90) marks.push({ id: "screen-note", kind: "label", side: "right", look: "small", x: at.x + w + 10, y: at.y + 50, max: W - at.x - w - 12, wrap: true, detail: input.screenNote })
            return
        }
        marks.push({ id: `node:${part}`, after, kind: "node", x, y: homeY, r: nr, icon: lineIcon(l, "down"), state })
        const label = { id: `label:${part}`, after, state, kind: "label" as const, name: l.label, detail: l.detail, tone: toneOf(state, l.tone) }
        if (beside) marks.push({ ...label, side: "right", x: x + near, y: homeY - (l.detail ? 17 : 9), max: W - x - near })
        else marks.push({ ...label, side: "center", x, y: homeY + nr + 4, max: Math.min(2 * Math.min(x, W - x), down.length > 1 ? (R - L) / (down.length - 1) - 10 : W) })
    })

    m.finish((id) => [...up, ...down].find((l) => portsOf(l).includes(id))?.state)
    if (radio) {
        const via = up.find((l) => l.port === "wifi") ?? down.find((l) => l.port === "wifi")
        const state = via?.state ?? input.wifiState
        marks.push({ id: "sign", kind: "sign", ...box.wifi, state: state ? known(state) : "" })
    }
    const bottom = !down.length ? box.bottom + 16 : screen ? homeY - nr - 2 + 130 : beside ? homeY + nr + 6 : homeY + nr + 4 + 18 + (down.some((l) => l.detail) ? 18 : 2)
    const usbBottom = usb.length ? box.bottom + 24 : 0
    return { w: W, h: Math.ceil(Math.max(bottom, usbBottom)), brief: k < 1, layers: m.layers(art), marks }

    function drawSites() {
        const top = way?.pill ?? 0
        const S = top + sh
        const main = vpnLineOf(lines, input.vpn)
        const at = (l: MachineLine): Point => ({ x: xs[lines.indexOf(l)], y: yOf(l) - nr })
        const direct = (path: LineState, line: LineState): LineState => (line === "live" ? beyond(path) : beyond(line))
        // until something runs over the line, nothing runs to the VPN either
        const toVpn = (line: LineState): LineState => vpnState === "outline" ? "idle" : line !== "live" ? beyond(line)
            : vpnState === "connecting" ? "checking" : vpnState === "working" ? "live" : "down"
        const fromVpn = (path: LineState, line: LineState): LineState => vpnState === "working" ? direct(path, line)
            : vpnState === "connecting" && line === "live" ? "checking" : "idle"
        const pill = (id: "domestic" | "foreign", x: number, others?: number, after?: string) => {
            const p = paths[id]
            if (!p) return
            const max = Math.min(2 * Math.min(x, W - x), others === undefined || !paths[id === "foreign" ? "domestic" : "foreign"] ? W : 2 * (Math.abs(others - x) - 76))
            marks.push({ id: `pill:${id}`, after, kind: "pill", x, y: top, h: sh, max: Math.max(max, 100), icon: id === "foreign" ? Globe : MapPin, text: p.label, state: known(p.state) })
        }
        const stop = (x: number, y: number, side: "right" | "left", max: number, after?: string) => {
            if (!vpn) return
            const d = vr + (k < 1 ? 7 : 10)
            const detail = k < 1 || (way && small) ? undefined : vpn.detail
            art.push({ id: "vpn", after, kind: "shield", x, y, r: vr, state: vpnState })
            marks.push({ id: "label:vpn", after: "vpn", state: vpnState, kind: "label", side, x: x + (side === "right" ? d : -d), y: y - (detail ? 17 : 9), max, name: vpn.label, detail, tone: toneOf(vpnState) })
        }
        const middle = way?.vpn ?? Math.round((S + lineY - nr) / 2)

        if (!main) {
            for (const [id, x] of [["domestic", L], ["foreign", R]] as const) {
                if (!paths[id]) continue
                wire(`site:${id}`, `M${x} ${boxY}V${S + 3}`, "idle")
                pill(id, x, id === "domestic" ? R : L)
            }
            wayIn(L, R)
            if (paths.foreign) stop(R, middle, "left", clearOf(L, R, R - L - near - 12))
            return
        }
        const mainState = known(main.state)
        const start = at(main)
        const siteState = (id: "domestic" | "foreign") => known(paths[id]?.state)
        const line = first("up", main)

        if (setup === "starlink_only") {
            const y = n === 1 ? lineY - nr - vr - (k < 1 ? 9 : small ? 16 : 28) : middle
            if (vpn) {
                wire("to-vpn", curve(start, { x: C, y: y + vr }), toVpn(mainState), "vpn")
                stop(C, y, "right", W - C - vr - 14, line)
            }
            for (const [id, x] of [["domestic", L], ["foreign", R]] as const) {
                if (!paths[id]) continue
                const a = vpn ? { x: C, y: y - vr } : start
                wire(`site:${id}`, curve(a, { x, y: S }), vpn ? fromVpn(siteState(id), mainState) : direct(siteState(id), mainState), vpn ? "to-vpn" : line)
                pill(id, x, id === "domestic" ? R : L, `site:${id}`)
            }
            return
        }
        if (setup === "domestic_only") {
            wayIn(L, R)
            const bend = Math.min(50, lineY - middle - vr)
            const side = (x: number, s: 1 | -1) => n === 1
                ? `M${C + nr * s} ${lineY}C${x} ${lineY} ${x} ${lineY - bend * 0.2} ${x} ${lineY - bend}`
                : curve(start, { x, y: lineY - bend })
            if (paths.domestic) {
                if (n === 1) wire("site:domestic", side(L, -1) + `V${S}`, direct(siteState("domestic"), mainState), line)
                else for (const l of lines) wire(`site:domestic:${l.id}`, curve(at(l), { x: L, y: S }), direct(siteState("domestic"), known(l.state)), first("up", l))
                pill("domestic", L, R, n === 1 ? "site:domestic" : `site:domestic:${main.id}`)
            }
            if (paths.foreign) {
                if (vpn) {
                    wire("to-vpn", `${side(R, 1)}V${middle + vr}`, toVpn(mainState), "vpn")
                    wire("site:foreign", `M${R} ${middle - vr}V${S}`, fromVpn(siteState("foreign"), mainState), "to-vpn")
                    stop(R, middle, "left", clearOf(L, R, R - L - near - 12), line)
                } else wire("site:foreign", `${side(R, 1)}V${S}`, direct(siteState("foreign"), mainState), line)
                pill("foreign", R, L, "site:foreign")
            }
            return
        }
        wayIn(start.x < C ? R : L, start.x)
        const homeLines = lines.filter((l) => l !== main && kind(l) === "domestic")
        const dx = homeLines.length ? homeLines.reduce((a, l) => a + at(l).x, 0) / homeLines.length : L
        if (paths.domestic) {
            homeLines.forEach((l, i) => wire(i ? `site:domestic:${l.id}` : "site:domestic", curve(at(l), { x: dx, y: S }), direct(siteState("domestic"), known(l.state)), first("up", l)))
            pill("domestic", dx, start.x, "site:domestic")
        }
        if (paths.foreign) {
            const x = start.x
            if (vpn) {
                wire("to-vpn", `M${x} ${start.y}V${middle + vr}`, toVpn(mainState), "vpn")
                wire("site:foreign", `M${x} ${middle - vr}V${S}`, fromVpn(siteState("foreign"), mainState), "to-vpn")
                const left = x > C
                // several lines lean towards their sites, so halfway up there is more room
                const beside = homeLines.map((l) => (n > 2 ? (at(l).x + dx) / 2 : at(l).x))
                const roomFor = left ? x - Math.max(...beside.filter((v) => v < x), 0) : Math.min(...beside.filter((v) => v > x), W) - x
                // on phones the other line's circle reaches up to this name
                stop(x, middle, left ? "left" : "right", clearOf(columnOf(x < C ? R : L), x, roomFor - vr - (small && n === 2 ? near : 20)), line)
            } else wire("site:foreign", `M${x} ${start.y}V${S}`, direct(siteState("foreign"), mainState), line)
            pill("foreign", x, dx, "site:foreign")
        }

        /** Above the line they come in on, or beside it while the VPN stands there. */
        function columnOf(free: number) {
            const l = away && awayLineOf(lines, away, setup, input.vpn)
            return l && l !== main && setup !== "domestic_only" ? at(l).x : free
        }

        /** Room for the VPN's name beside what stands on the way in. */
        function clearOf(column: number, x: number, room: number) {
            if (!away || !way) return room
            if (away.via === "vps") {
                const { cx, half } = rackAt(way.size, column, W)
                return Math.min(room, Math.abs(x - cx) - half - vr - (k < 1 ? 9 : small ? 12 : 16))
            }
            const between = Math.abs(x - column) - vr - (k < 1 ? 7 : 10)
            return away.via === "modem" && !small ? facing(between - near - 10, { label: away.viaName, detail: viaDetail(away, way.size) }) : room
        }

        function wayIn(free: number, far: number) {
            if (!away || !way) return
            const l = awayLineOf(lines, away, setup, input.vpn)
            const x = columnOf(free)
            const end = l ? at(l) : { x, y: boxY }
            const bend = Math.min(50, lineY - middle - vr)
            drawWayIn({ art, pictures: m.plugs, lights: m.over, marks }, away, {
                at: way, W, x, far: paths.foreign && far, side: x > C ? "left" : "right", line: known(l?.state ?? "idle"), top: end.y,
                link: (y) => l && setup === "domestic_only" && n === 1
                    ? `M${x} ${y}V${lineY - bend}C${x} ${lineY - bend * 0.2} ${x} ${lineY} ${C - nr} ${lineY}`
                    : curve({ x, y }, end),
                after: l && first("up", l), sites: paths.foreign?.label, vpn,
            })
        }
    }
}

/** The lines, a small box without names and what is on its Wi-Fi, side by side. */
function briefScene(input: RouterSceneInput): Scene {
    const up = input.up ?? []
    const down = input.down ?? []
    const setup = setupOf(up, input.setup)
    const away = awayOf(input)
    const home = away && awayLineOf(up, away, setup, input.vpn)
    const way = away && home && wayInLevels(away, "brief")
    // whoever comes in from outside stands above the lines
    const rise = way ? way.line - 18 : 0
    const W = 340
    const H = 138 + rise
    const k = 0.55
    const used = new Set([...up, ...down].flatMap(portsOf))
    const { onBox, usb } = splitPorts(input.ports, used)
    const air = down.find((l) => l.port === "wifi")
    const wired = down.filter((l) => l !== air)
    const kind = (l: MachineLine) => kindOf(l, up, setup, input.vpn)
    const m = new Machine({ size: "compact", k, x: 8, y: 64 + rise, onBox, usb, radio: input.wifi || used.has("wifi"), showNames: false })
    const { box } = m
    const art: Art[] = []
    const lines = sortUp(up, new Map([...onBox, ...usb].map((p, i) => [p.id, i])), kind)
    const step = lines.length > 2 ? 200 / (lines.length - 1) : clamp(long(lines[0]?.label ?? "") + 46, 114, 140)
    lines.forEach((l, i) => {
        const x = 30 + i * step
        const state = known(l.state)
        const at = m.find(l.port)
        const part = `up:${l.id}`
        const after = at ? `cable:${part}:0` : l.port === "wifi" ? `arcs:${part}` : `wire:${part}`
        if (at) m.connect(at, "up", state, { x, y: 36 + rise }, undefined, `${part}:0`)
        else if (l.port === "wifi") art.push({ id: after, kind: "arcs", x, y: 18 + rise, angle: 90, from: 24, to: 42, state })
        else if (state !== "down") art.push({ id: after, kind: "wire", d: `M${x} ${38 + rise}V${64 + rise}`, state })
        if (l === home && way) drawWayIn({ art, pictures: m.plugs, lights: m.over, marks: m.marks }, away, {
            at: way, W, x, side: "right", line: state, top: rise, link: (y) => `M${x} ${y}V${rise}`, after,
        })
        m.marks.push({ id: `node:${part}`, after, kind: "node", x, y: 18 + rise, r: 18, icon: lineIcon(l, kind(l)), state })
        m.marks.push({ id: `label:${part}`, after, state, kind: "label", side: "right", x: x + 24, y: 9 + rise, max: (i === lines.length - 1 ? W - x : step) - 46, name: l.label })
    })
    for (const l of wired) for (const [j, p] of portsOf(l).entries()) {
        const at = m.find(p)
        // straight out of the picture: what is at its end is told in words below
        if (at && !(at.state === "dark" && known(l.state) !== "live")) m.connect(at, "down", known(l.state), { x: at.socket.x, y: H + 10 }, undefined, `down:${l.id}:${j}`)
    }
    const right = box.body.x + box.body.w
    const mid = 80 + rise
    if (air || input.screen) {
        const state = known(air?.state ?? "idle")
        const end = input.screen ? 214 : 250
        const part = `down:${air?.id ?? "wifi"}`
        const after = `arcs:${part}`
        art.push({ id: after, kind: "arcs", x: right - 4, y: mid, angle: 0, from: 12, to: Math.min(42, end - right - 2), state })
        if (input.screen) {
            const at = { x: 214, y: 30 + rise, w: 122, h: 108 }
            m.marks.push({ id: "screen", kind: "slot", ...at, node: input.screen(at, true) })
        } else if (air) {
            m.marks.push({ id: `node:${part}`, after, kind: "node", x: 268, y: mid, r: 18, icon: lineIcon(air, "down"), state })
            m.marks.push({ id: `label:${part}`, after, state, kind: "label", side: "center", x: 268, y: mid + 22, max: 2 * (W - 268), name: air.label, detail: air.detail, tone: toneOf(state, air.tone) })
        }
    }
    m.finish((id) => [...up, ...down].find((l) => portsOf(l).includes(id))?.state)
    const via = up.find((l) => l.port === "wifi") ?? air
    if (input.wifi || used.has("wifi")) m.marks.push({ id: "sign", kind: "sign", ...box.wifi, state: via ? known(via.state) : "" })
    return { w: W, h: H, brief: true, layers: m.layers(art), marks: m.marks }
}
