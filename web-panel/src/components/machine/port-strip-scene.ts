import type { ReactNode } from "react"
import type { LucideIcon } from "lucide-react"
import { fitText, portNames } from "./names"
import {
    besideName, BOXES, clamp, leadPath, MAX_PORTS, placeBox, placeUsb, plugIn, PLUGS, stubPath, USB,
    type Picture, type Rect, type Socket,
} from "./geometry"
import { toneOf, type Art, type Mark, type Scene } from "./scene"
import type { LineState, PortId, PortState } from "./types"

export interface StripPort {
    id: PortId
    /** "wlan0, wlan1" for a Wi-Fi made by two cards. */
    name: string
    state: PortState
    /** A network adapter on USB: it sits next to the box. */
    usb?: boolean
    /** Its driver and speed, under the name. */
    tech?: string
    title: string
    detail?: string
    /** Internet comes in above, home hangs below. Left out for a port nobody uses. */
    use?: { side: "in" | "out"; icon: LucideIcon; state: LineState }
    /** What can be done with it, such as a link. */
    action?: ReactNode
}

export interface StripInput {
    ports: StripPort[]
    wifi?: StripPort
    /** What is written on the box. */
    name: string
}

export interface StripScene extends Scene {
    /** The part of the box that is shown, and its picture. */
    strip: Rect
    picture: Picture
    /** Too narrow for words next to the cables: they go in a list below. */
    listed: boolean
}

const K = 112 / 68
const NAMED = 78

/** Which ports fit on the box. One in use is never the one left out. */
export function stripPorts(ports: StripPort[]) {
    const onBox = ports.filter((p) => !p.usb)
    let spare = MAX_PORTS - onBox.filter((p) => p.use).length
    return { onBox: onBox.filter((p) => p.use || spare-- > 0).slice(0, MAX_PORTS), usb: ports.filter((p) => p.usb) }
}

/** The front of the box, large, with everything that is plugged into it. */
export function stripScene({ ports, wifi, name }: StripInput, room: number): StripScene {
    const { onBox, usb } = stripPorts(ports)
    const n = Math.max(onBox.length, 1)
    const box = BOXES.wide[n]
    const W = Math.max(room, 280)
    const apart = n > 1 ? box.ports[1].x - box.ports[0].x : 68
    const hang = usb.length * (USB.wide.body.w + 14)
    const k = Math.min(clamp(100 / apart, K, 2), W / (box.body.w + hang))
    const listed = apart * k < NAMED
    const tech = !listed && [...ports, wifi].some((p) => p?.tech)

    const r = listed ? clamp((apart * k) / 2 - 3, 11, 18) : 18
    const inY = listed ? r + 2 : 60
    const top = listed ? inY + r + 22 : 100
    // from the ledge under the lid down to the foot
    const cut = box.ports[0].y + PLUGS.wide.up.oy - 9
    const h = Math.round((box.body.y + box.body.h - 1 - cut) * k)
    const foot = top + h
    const outY = foot + (listed ? r + 20 : 46)
    const x = (W - (box.body.w + hang) * k) / 2
    const m = placeBox({ size: "wide", count: n, radio: false, x, y: top - (cut - box.body.y) * k, k })
    const strip = { x: m.body.x, y: top, w: m.body.w, h }

    const back: Art[] = []
    const over: Art[] = []
    const plugs: Picture[] = []
    const marks: Mark[] = []
    const adapters: Picture[] = []
    const { names, tight } = portNames(onBox.map((p) => p.name), m.gap)
    if (!listed || m.name.w > 60) marks.push({ id: "name", kind: "label", side: "right", look: "ink", x: m.name.x, y: m.name.y - 9, max: Math.max(40, m.name.w - 6), name })

    // what runs into a port comes first, then its light and its words
    const lead = (p: StripPort) => `${p === wifi ? "arcs" : "cable"}:${p.use?.side}:${p.id}`
    const words = (p: StripPort, at: number, y: number, max: number) => {
        if (listed) return
        // words never travel across the machine: with another job they leave, and come where the cable is
        const place = `${p.use?.side ?? "free"}:${p.id}`
        marks.push({ id: `label:${place}`, after: p.use && lead(p), kind: "label", side: "center", x: at, y, max, name: p.title, detail: p.detail, state: p.use?.state, tone: p.use ? toneOf(p.use.state) : "muted" })
        if (p.action) marks.push({ id: `action:${place}`, kind: "slot", x: at - max / 2, y: y + 38, w: max, h: 28, node: p.action })
    }

    const draw = (p: StripPort, socket: Socket, label: string, host: Rect, squeezed: boolean) => {
        const gap = p.usb ? 99 * k : m.gap
        const max = Math.max(p.usb ? 90 : gap - 4, 60)
        const dark = p.state === "dark"
        back.push(...(dark ? [] : [{ id: `light:${p.id}`, after: p.use && lead(p), kind: "light" as const, x: socket.led.x, y: socket.led.y, r: 3 * k, state: p.state === "works" ? "works" as const : "cable" as const }]))
        marks.push({ id: `port:${p.id}`, kind: "portName", x: socket.label.x, y: socket.label.y - (tech ? 15 : 8), text: label, full: p.name, tight: squeezed, onPage: p.usb })
        const below = tech && p.tech ? fitText(p.tech, gap - 5) : undefined
        if (below) marks.push({ id: `tech:${p.id}`, kind: "portName", x: socket.label.x, y: socket.label.y + 1, text: below.text, full: p.tech!, tight: below.tight, onPage: p.usb })

        if (!p.use) {
            if (!dark) {
                const plug = plugIn("wide", k, socket, "up")
                plugs.push({ ...plug.picture, id: `plug:port:${p.id}` })
                over.push({ id: `stub:${p.id}`, kind: "stub", ...stubPath(plug.end, host, k), from: plug.end, size: "wide", k, host })
            }
            words(p, socket.x, foot + 68, max)
            return
        }
        const { side, icon, state } = p.use
        const id = lead(p)
        // a cable that isn't there is only dotted
        const shown = dark && state !== "live" ? "idle" : state === "idle" ? "plain" : state
        if (side === "in") {
            const plug = plugIn("wide", k, socket, "up")
            if (!dark || state === "live") plugs.push({ ...plug.picture, id: `plug:in:${p.id}`, after: id })
            const end = shown === "idle" ? socket.y - 3 * k : plug.end.y
            over.push({ id, clears: `stub:${p.id}`, kind: "cable", size: "wide", k, d: `M${socket.x} ${inY + r - 2}V${end.toFixed(1)}`, state: shown, host, cut: shown === "down" ? { x: socket.x, y: inY + r + 12 } : undefined })
            marks.push({ id: `node:in:${p.id}`, after: id, kind: "node", x: socket.x, y: inY, r, icon, state })
            words(p, socket.x, 0, max)
            return
        }
        const chars = Math.max(label.length, below?.text.length ?? 0)
        const at = besideName(socket, gap, chars, -1, k)
        const plug = plugIn("wide", k, socket, "down")
        if (!dark || state === "live") plugs.push({ ...plug.picture, id: `plug:out:${p.id}`, after: id })
        back.push({ id, clears: `stub:${p.id}`, kind: "cable", size: "wide", k, d: leadPath(plug.end, socket, gap, chars, { x: at, y: outY - r + 2 }, k), state: shown, host, cut: shown === "down" ? { x: at, y: outY - r - 10 } : undefined })
        marks.push({ id: `node:out:${p.id}`, after: id, kind: "node", x: at, y: outY, r, icon, state })
        words(p, at, foot + 68, max)
    }

    onBox.forEach((p, i) => draw(p, m.sockets[i], names[i], strip, tight))
    let right = strip.x + strip.w + 14 * k
    for (const p of usb) {
        const at = placeUsb("wide", right, m.sockets[0].y, k)
        adapters.push({ ...at.picture, id: `usb:${p.id}` })
        const [label] = portNames([p.name], listed ? 46 : 70).names
        draw(p, at.socket, label, at.body, true)
        right += at.body.w + 14 * k
    }

    if (wifi) {
        const middle = m.sockets[0].y + m.sockets[0].h / 2
        const at = listed ? { x: m.wifi.x, r: clamp(12 * k, 9, 17) } : { x: m.wifi.x, r: 17 }
        const state = wifi.use?.state
        marks.push({ id: "sign", kind: "sign", x: at.x, y: middle, r: at.r, state: state ?? "" })
        if (!listed || m.gap > 44) {
            const label = m.sockets[0].label.y
            // it stands closer to the last port than the ports to each other
            const besides = (last?: string) => {
                const left = at.x - (m.sockets.at(-1)!.label.x + (last ? fitText(last, m.gap - 5).width / 2 : 0))
                return 2 * Math.min(left - 5, strip.x + strip.w - at.x - 6)
            }
            const both = wifi.name.includes(", ") ? fitText(wifi.name, besides(names.at(-1))) : undefined
            marks.push({ id: `port:${wifi.id}`, kind: "portName", x: at.x, y: label - (tech ? 15 : 8), text: both?.text ?? portNames([wifi.name], 80).names[0], full: wifi.name, tight: both?.tight ?? false })
            if (tech && wifi.tech) {
                const { text, tight } = fitText(wifi.tech, besides(onBox.at(-1)?.tech))
                marks.push({ id: `tech:${wifi.id}`, kind: "portName", x: at.x, y: label + 1, text, full: wifi.tech, tight })
            }
        }
        const max = Math.max(m.gap, listed ? 0 : 136)
        if (wifi.use) {
            const up = wifi.use.side === "in"
            const y = up ? inY : outY
            back.push(up
                ? { id: lead(wifi), kind: "arcs", x: at.x, y: top + 2, angle: 270, from: listed ? 6 : 8, to: listed ? 16 : 20, state: wifi.use.state }
                : { id: lead(wifi), kind: "arcs", x: at.x, y: foot - 6, angle: 90, from: 10, to: listed ? 22 : 28, state: wifi.use.state })
            marks.push({ id: `node:${wifi.use.side}:${wifi.id}`, after: lead(wifi), kind: "node", x: at.x, y, r, icon: wifi.use.icon, state: wifi.use.state })
            words(wifi, at.x, up ? 0 : foot + 68, max)
        } else words(wifi, at.x, foot + 68, max)
    }

    const acts = !listed && [...ports, wifi].some((p) => p?.action && p.use?.side !== "in")
    const below = [...ports, wifi].some((p) => p && p.use?.side !== "in")
    return {
        w: W,
        h: listed ? outY + r + 2 : below ? foot + (acts ? 132 : 108) : foot + 12,
        layers: [{ pictures: adapters }, { art: back }, { pictures: plugs }, { art: over }],
        marks,
        strip,
        picture: m.pictures[0],
        listed,
    }
}
