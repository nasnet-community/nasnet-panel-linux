import { Building, Globe, SatelliteDish, Smartphone } from "lucide-react"
import { clamp, plugIn } from "./geometry"
import { known, knownVpn, Machine, splitPorts } from "./router-scene"
import { toneOf, type Art, type Mark, type Scene } from "./scene"
import type { LineState, MachineLine, MachinePath, MachinePort, PortId, VpnState } from "./types"

export interface RouteVpn {
    id: string | number
    label: string
    detail?: string
    /** working is in use now, outline is ready but not used. */
    state: VpnState
    /** The line it runs over, by its id. The first line when left out. */
    over?: string
}

export interface RouteInput {
    ports: MachinePort[]
    wifi: boolean
    lines: MachineLine[]
    vpns: RouteVpn[]
    sites: MachinePath
    /** Written under the box. */
    name: string
}

/** Below this the way goes up instead of along. */
export const ROUTE_BELOW = 660
const MOST = 4
const ROW = 124
const LINE_ROW = 116
const K = 0.9
const R = 22
// room for the words in either language
const SITES = 152

const order: Record<VpnState, number> = { working: 0, connecting: 1, down: 2, outline: 3, none: 4 }

/** The ones that fit, whatever is in use first, in the order they came. */
export function shownVpns(vpns: RouteVpn[]): RouteVpn[] {
    if (vpns.length <= MOST) return vpns
    const kept = new Set([...vpns].sort((a, b) => order[knownVpn(a.state)] - order[knownVpn(b.state)]).slice(0, MOST))
    return vpns.filter((v) => kept.has(v))
}

const wireOf = (vpn: VpnState, line: LineState): LineState =>
    line !== "live" ? "idle" : vpn === "working" ? "live" : vpn === "connecting" ? "checking" : vpn === "down" ? "down" : "idle"

/** This router, its line, the VPN and the foreign sites, in the order traffic passes them. */
export function routeScene(input: RouteInput, room: number): Scene {
    const W = clamp(room, ROUTE_BELOW, 728)
    const vpns = shownVpns(input.vpns)
    const lines = input.lines
    const tall = Math.max(((vpns.length || 1) - 1) * ROW, (lines.length - 1) * LINE_ROW)
    const mid = Math.max(tall > 0 ? 50 : 88, tall / 2 + 26)
    // the box keeps its place, the rest shares what is left
    const lineX = W < 700 ? 332 : 356
    const siteX = W - SITES
    const vpnX = lineX + (siteX - lineX) * 0.605

    const used = new Set<PortId | "wifi">(lines.map((l) => l.port).filter((p) => p !== undefined && p !== null))
    const { onBox, usb } = splitPorts(input.ports, used)
    const m = new Machine({ size: "compact", k: K, x: 4, y: Math.round(mid - 15 * K), onBox, usb: usb.filter((p) => used.has(p.id)), radio: input.wifi, showNames: false })
    const { box } = m
    const art: Art[] = []
    const marks: Mark[] = m.marks
    const lineY = (i: number) => mid + (i - (lines.length - 1) / 2) * LINE_ROW
    const vpnY = (i: number) => mid + (i - (vpns.length - 1) / 2) * ROW
    const right = box.body.x + box.body.w

    // what of a line comes first: everything else about it waits for that
    const first = (l: MachineLine) => (m.find(l.port) ? `cable:up:${l.id}:0` : `${l.port === "wifi" ? "arcs" : "wire"}:up:${l.id}`)

    lines.forEach((l, i) => {
        const y = lineY(i)
        const state = known(l.state)
        const at = m.find(l.port)
        const part = `up:${l.id}`
        const after = first(l)
        if (at) {
            m.connect(at, "up", state, { x: lineX - R, y }, undefined, `${part}:0`)
            // this one leaves the box at its side, not over the lid
            const cable = m.over.at(-1)
            if (cable?.kind === "cable") {
                const { end } = plugIn("compact", K, at.socket, "up")
                cable.d = `M${end.x} ${end.y}C${end.x} ${mid + 3} ${end.x + 34} ${mid - 3} ${end.x + 88} ${mid - 3}S${lineX - 74} ${y + 13} ${lineX - R} ${y}`
                cable.cut = state === "down" ? { x: right + 14, y: (mid + y) / 2 + 4 } : undefined
            }
        } else if (l.port === "wifi") art.push({ id: after, kind: "arcs", x: right - 6, y, angle: 0, from: 12, to: lineX - R - right, state })
        else art.push({ id: after, kind: "wire", d: `M${right + 4} ${y}H${lineX - R}`, state: state === "live" ? "live" : "idle" })
        marks.push({ id: `node:${part}`, after, kind: "node", x: lineX, y, r: R, icon: l.icon ?? (l.kind === "domestic" ? Building : l.port === "wifi" ? Smartphone : SatelliteDish), state })
        const max = Math.min(2 * (lineX - right) + 28, (vpnX - lineX) * 1.05)
        marks.push({ id: `label:${part}`, after, state, kind: "label", side: "center", x: lineX, y: y + R + 5, max, name: l.label, detail: l.detail, code: l.tone === undefined && state === "live", tone: toneOf(state, l.tone) })
    })

    // always a curve, also when it's level: only the same kind of line can bend into another
    const flat = (a: number, ay: number, b: number, by: number) => {
        const at = (p: number, q: number) => (p + (q - p) * 0.52).toFixed(1)
        return `M${a.toFixed(1)} ${ay}C${at(a, b)} ${ay} ${at(b, a)} ${by} ${b.toFixed(1)} ${by}`
    }
    const placed = vpns.map((v, i) => ({ v, y: vpnY(i), state: knownVpn(v.state), from: Math.max(0, lines.findIndex((l) => l.id === v.over)) }))
    // the one in use goes over the others where they meet
    for (const { v, y, state, from } of [...placed].sort((a, b) => order[b.state] - order[a.state])) {
        const line = known(lines[from]?.state)
        if (lines.length) art.push({ id: `to-vpn:${v.id}`, after: `vpn:${v.id}`, kind: "wire", d: flat(lineX + R, lineY(from), vpnX - R, y), state: wireOf(state, line) })
        art.push({ id: `from-vpn:${v.id}`, after: lines.length ? `to-vpn:${v.id}` : `vpn:${v.id}`, kind: "wire", d: flat(vpnX + R, y, siteX, mid), state: wireOf(state, line) === "live" ? (known(input.sites.state) === "live" ? "live" : "idle") : "idle" })
    }
    for (const { v, y, state, from } of placed) {
        art.push({ id: `vpn:${v.id}`, after: lines[from] && first(lines[from]), kind: "shield", x: vpnX, y, r: R, state })
        marks.push({ id: `label:vpn:${v.id}`, after: `vpn:${v.id}`, state, kind: "label", side: "center", x: vpnX, y: y + R + 5, max: Math.min(150, 2 * (siteX - vpnX) - 24), name: v.label, detail: v.detail, tone: toneOf(state) })
    }
    if (!vpns.length && lines.length) art.push({ id: "site:foreign", kind: "wire", d: flat(lineX + R, lineY(0), siteX, mid), state: "idle" })
    const main = placed.find((p) => p.state === "working")
    marks.push({ id: "pill:foreign", after: main && `from-vpn:${main.v.id}`, kind: "pill", x: siteX + SITES / 2, y: mid - 20, h: 40, max: SITES, icon: Globe, text: input.sites.label, state: known(input.sites.state) })

    marks.push({ id: "name", kind: "label", side: "center", x: box.body.x + box.body.w / 2, y: box.bottom + 12, max: box.body.w, name: input.name })
    m.finish((id) => lines.find((l) => l.port === id)?.state)
    if (input.wifi) marks.push({ id: "sign", kind: "sign", ...box.wifi, state: "live" })
    return { w: W, h: Math.round(Math.max(box.bottom + 34, mid + tall / 2 + 62)), layers: m.layers(art), marks }
}
