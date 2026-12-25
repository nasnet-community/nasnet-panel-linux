import { MonitorSmartphone, Router, Smartphone } from "lucide-react"
import { clamp, SERVERS, type Picture } from "./geometry"
import { placeRack } from "./rack"
import { toneOf, type Art, type Mark } from "./scene"
import type { AwayState, LineState, MachineAway, Tone } from "./types"

/** Where people away from home come in, with every word filled in. */
export interface AwayInput extends MachineAway {
    name: string
    /** For phones, when there are words under it too. */
    short?: string
    viaName: string
}

export type WayInSize = "wide" | "compact" | "dense" | "brief"

const STATES: Record<AwayState, LineState> = { idle: "idle", wait: "checking", live: "live", down: "down" }
const stateOf = (s: AwayState | undefined): LineState => (s && STATES[s]) ?? "idle"

/** The phone with its wire, what stands between, and the wire from there to the line. */
export function wayInStates(a: MachineAway, line: LineState): { phone: LineState; via: LineState; link: LineState } {
    const phone = stateOf(a.state)
    const via = stateOf(a.viaState ?? (a.state === "live" ? "live" : undefined))
    // nothing comes in over a line that doesn't work, whatever the rest claims
    const carried = (s: LineState) => (s === "live" && line !== "live" ? "idle" : s)
    // a VPS is reached without the line, so people can still be on it
    if (a.via === "vps") return { phone, via, link: carried(via) }
    if (a.via === "direct") return { phone: carried(phone), via: "idle", link: "idle" }
    const modem = carried(via)
    // its cable is in, whether it lets people through or not
    return { phone: carried(phone), via: modem === "idle" ? "plain" : modem, link: modem === "live" ? "live" : modem === "down" ? "idle" : "plain" }
}

const answers = (a: MachineAway, via: LineState) => a.answers ?? (via === "live" || via === "checking")

/** The wire below the VPS is crossed out when it broke, or when there is a reason not to use it. */
const crossed = (a: MachineAway, via: LineState) => via === "down" || (via === "idle" && !!a.note)

// From the top: the middle of a modem or the top of a VPS, the line, and the VPN when it isn't halfway.
// Two names don't fit side by side on a phone, so there the VPN stands lower than the modem.
const LEVELS: Record<WayInSize, Record<MachineAway["via"], { via: number; line: number; vpn?: number }>> = {
    wide: { direct: { via: 109, line: 200, vpn: 109 }, modem: { via: 109, line: 200, vpn: 109 }, vps: { via: 74, line: 240 } },
    compact: { direct: { via: 0, line: 164 }, modem: { via: 81, line: 184, vpn: 110 }, vps: { via: 61, line: 209 } },
    dense: { direct: { via: 0, line: 113 }, modem: { via: 72, line: 147, vpn: 98 }, vps: { via: 53, line: 173 } },
    brief: { direct: { via: 0, line: 62 }, modem: { via: 62, line: 106 }, vps: { via: 44, line: 124 } },
}
const RACK_K: Record<WayInSize, number> = { wide: 1, compact: 0.75, dense: 0.75, brief: 0.6 }
const BAND = 44

export interface Levels {
    size: WayInSize
    /** Top of the sites. */
    pill: number
    phone: number
    /** Where the phone's wire begins. */
    foot: number
    via: number
    line: number
    vpn?: number
}

/** How high everything stands, from the boards. A QR code moves the rest down. */
export function wayInLevels(a: AwayInput, size: WayInSize): Levels {
    const at = LEVELS[size][a.via]
    const wide = size === "wide"
    const rack = a.via === "vps"
    const nr = radius(size)
    const code = size === "brief" ? undefined : a.code
    const block = rack && a.block && size !== "brief" ? (wide ? 78 : 49) : 0
    const word = rack && !wide && (a.note || a.viaState === "down") ? 20 : 0
    // two lines at the modem reach down to the VPN's name
    const noted = !wide && size !== "brief" && a.via === "modem" && !!viaDetail(a, size)
    const lift = code ? code.height + (wide ? (rack ? -18 : -31) : 14) : showsLost(a, size) ? 24 : 0
    const phone = lift + nr
    return {
        size, phone,
        pill: code && wide ? 0 : lift,
        foot: code ? code.height : phone + nr,
        via: lift + at.via + block + (noted ? 2 : 0),
        line: lift + at.line + block + word + (noted ? 5 : 0),
        vpn: at.vpn && lift + at.vpn + (noted ? 9 : 0),
    }
}

const radius = (size: WayInSize) => (size === "wide" || size === "compact" ? 22 : 18)
const showsLost = (a: AwayInput, size: WayInSize) => !!a.lost && size === "wide" && a.via !== "vps"

/** About how wide a text gets. */
export const long = (name: string, detail = "") => Math.max(name.length * 7.2, detail.length * 5.8)

/** For two texts that face each other: each gets what the other one leaves. */
export const facing = (room: number, other: { label: string; detail?: string }) => Math.max(room / 2, room - long(other.label, other.detail))

/** The VPS on its wire. On narrow phones it is smaller and further out, so the VPN's name fits beside it. */
export function rackAt(size: WayInSize, x: number, W: number) {
    const narrow = size === "compact" && W < 350
    const k = narrow ? 0.64 : RACK_K[size]
    const half = (SERVERS.mini.body.w * k) / 2
    const edge = half + (narrow ? 4 : 2)
    return { k, half, cx: clamp(x + (narrow ? (x < W / 2 ? -8 : 8) : 0), edge, W - edge) }
}

/** What stands at the modem's name. */
export function viaDetail(a: AwayInput, size: WayInSize): string | undefined {
    if (size === "wide") return a.note ?? a.address
    return a.viaState === "wait" || a.viaState === "down" ? a.note : undefined
}

interface Sheet { art: Art[]; pictures: Picture[]; lights: Art[]; marks: Mark[] }

interface Place {
    at: Levels
    W: number
    /** The middle of the way in, and the middle of the way out when there is one. */
    x: number
    far?: number
    /** Texts stand on this side. */
    side: "right" | "left"
    line: LineState
    /** Of the line, or where the line would be. */
    top: number
    /** From this height down to the line. */
    link: (from: number) => string
    /** What everything waits for. */
    after?: string
    /** Of the sites and the VPN, which stand on the other side. */
    sites?: string
    vpn?: { label: string; detail?: string }
}

/** The phone away from home, what is between, and the wires down to the line. */
export function drawWayIn(s: Sheet, a: AwayInput, p: Place) {
    const { at, W, x, far, side } = p
    const { size } = at
    const nr = radius(size)
    const near = nr + (nr < 20 ? 7 : 10)
    const vr = size === "dense" ? 14 : 22
    const dir = side === "right" ? 1 : -1
    const wide = size === "wide"
    const state = wayInStates(a, p.line)
    const edge = far === undefined ? (dir > 0 ? W - x : x) : Math.abs(far - x)
    const wire = (id: string, d: string, state: LineState, after?: string) => { s.art.push({ id, after, kind: "wire", d, state }) }
    const label = (id: string, state: LineState, y: number, off: number, max: number, words: { name?: string; detail?: string; tone?: Tone; wrap?: boolean | "detail" }, after?: string) =>
        s.marks.push({ id, after, state, kind: "label", side, x: x + off * dir, y, max, ...words })
    const tone = (state: LineState): Tone => (state === "checking" ? "wait" : toneOf(state))

    // what stands between
    let top = p.top
    const linked = a.via === "direct" ? undefined : "away:link"
    if (a.via === "modem") {
        const detail = viaDetail(a, size)
        top = at.via - nr
        wire("away:link", p.link(at.via + nr), state.link, p.after)
        s.marks.push({ id: "node:via", after: linked, kind: "node", x, y: at.via, r: nr, icon: Router, state: state.via })
        const room = edge - near - vr - (far === undefined ? 0 : wide && p.vpn ? near + 10 - nr : 8)
        label("label:via", state.via, at.via - (detail ? 17 : 9), near, wide && p.vpn ? facing(room, p.vpn) : room, { name: a.viaName, detail, tone: tone(state.via) }, linked)
    } else if (a.via === "vps") {
        const { k, cx } = rackAt(size, x, W)
        const rack = placeRack({ id: "via", size: "mini", k, cx, y: at.via, name: a.viaName, address: size === "brief" ? undefined : a.address, running: answers(a, state.via) })
        top = at.via + 2
        const bottom = at.via + rack.body.h
        wire("away:link", p.link(bottom - 2), state.link, p.after)
        s.pictures.push(rack.picture)
        s.lights.push(...rack.lights)
        s.marks.push(rack.name)
        const y = Math.min((bottom + p.top) / 2, bottom + 30)
        const cut = crossed(a, state.via)
        if (cut) s.art.push({ id: "cut:via", after: linked, kind: "cut", x, y, r: size === "wide" ? 11 : 9 })
        if (a.note) label("note:via", state.via, y - 8, cut ? 20 : 12, edge - vr - 28, { detail: a.note, tone: cut ? "bad" : tone(state.via) }, linked)
    }

    // the phone, or the code for it
    const code = size === "brief" ? undefined : a.code
    const block = a.via === "vps" && size !== "brief" ? a.block : undefined
    wire("away:phone", a.via === "direct" ? p.link(at.foot) : `M${x} ${at.foot}V${block ? bandTop(at) : top}`, state.phone, linked ?? p.after)
    if (block) drawBlock(s, block, { ...p, near: vr + 12, top })
    const free = edge - (p.sites && far !== undefined ? Math.min(W - Math.max(far, W - far), (long(p.sites) + 46) / 2) + 8 : 0)
    if (code) {
        const room = Math.max(0, W - code.width)
        const edge = Math.min(16, room / 2) // narrow windows: not hard against the side
        s.marks.push({ id: "code", kind: "slot", x: clamp(x - code.width / 2, edge, room - edge), y: 0, w: code.width, h: code.height, node: code.node })
        label("label:away", state.phone, at.foot + 10, 14, free - 14, { name: a.name, detail: a.sub, tone: a.tone ?? tone(state.phone), wrap: wide ? undefined : "detail" }, "away:phone")
        return
    }
    const small = size === "compact" || size === "dense"
    // its long name needs two lines on phones, and there a hint that doesn't fit is left out
    const twoLines = small && !!a.short && free - near >= 76
    const sub = twoLines && a.state === "idle" && !a.tone && long("", a.sub) > free - near ? undefined : a.sub
    const wrap = twoLines && !sub
    s.marks.push({ id: "node:away", after: "away:phone", kind: "node", x, y: at.phone, r: nr, icon: a.phone ? Smartphone : MonitorSmartphone, state: state.phone })
    label("label:away", state.phone, at.phone - (wrap ? 18 : sub ? 17 : 9), near, free - near, {
        name: small && !wrap ? a.short ?? a.name : a.name, detail: sub, tone: a.tone ?? tone(state.phone), wrap: wrap || (small && sub ? "detail" : undefined),
    }, "away:phone")
    if (a.lost && showsLost(a, size)) drawLost(s, a.lost, at, x)
}

const bandTop = (at: Levels) => at.via - (at.size === "wide" ? 74 : BAND + 8)

/** The provider's firewall, over the whole way in. */
function drawBlock(s: Sheet, block: { label: string; detail?: string }, p: Place & { near: number; top: number }) {
    const { x, W, side } = p
    const far = p.far ?? (side === "right" ? W : 0)
    const y = bandTop(p.at)
    const mid = y + BAND / 2
    const half = 172
    // with no room on both sides of the wire its words stand under each other
    const both = p.at.size === "wide" && x - half >= 2 && x + half <= W - 2
    const from = both ? x - half : side === "right" ? 2 : far + p.near
    const to = both ? x + half : side === "right" ? far - p.near : W - 2
    s.art.push(
        { id: "wire:block", kind: "wire", d: `M${x} ${y + BAND}V${p.top}`, state: "idle" },
        { id: "block", kind: "band", x: from, y, w: to - from, h: BAND, look: "firewall" },
        { id: "block-cut", kind: "cut", x, y: mid, r: 11 },
    )
    if (both) {
        const max = half - 32
        s.marks.push({ id: "block-name", kind: "label", side: "right", x: from + 16, y: mid - 9, max, name: block.label })
        if (block.detail) s.marks.push({ id: "block-detail", kind: "label", side: "left", look: "machine", x: to - 16, y: mid - 9, max, name: block.detail, tone: "bad" })
    } else {
        s.marks.push({ id: "block-name", kind: "label", side, x: x + (side === "right" ? 20 : -20), y: mid - (block.detail ? 17 : 9), max: (side === "right" ? to - x : x - from) - 28, name: block.label, detail: block.detail, tone: "bad" })
    }
}

/** Beside the way in: phones that call an address where nobody is any more. */
function drawLost(s: Sheet, lost: { name: string; address: string; note: string }, at: Levels, column: number) {
    const x = Math.max(66, column - 122)
    // too close to the way in, and the two would read as one
    if (column - x < 90) return
    const nr = radius(at.size)
    s.art.push({ id: "lost", kind: "wire", d: `M${x} ${at.phone + nr}V${at.via - 20}`, state: "down" })
    s.marks.push(
        { id: "node:lost", kind: "node", x, y: at.phone, r: nr, icon: MonitorSmartphone, state: "down" },
        { id: "label:lost", kind: "label", side: "center", x, y: at.phone - nr - 22, max: 2 * x, name: lost.name },
        { id: "pill:lost", kind: "pill", x, y: at.via - 20, h: 40, max: 2 * x, text: lost.address, state: "idle", code: true },
        { id: "note:lost", kind: "label", side: "center", x, y: at.via + 24, max: 2 * x, detail: lost.note, tone: "bad" },
    )
}
