import anchors from "@/assets/machine/anchors.json"
import type { BoxSize, LineState } from "./types"

export interface Point { x: number; y: number }
export interface Rect extends Point { w: number; h: number }
export interface Picture extends Rect {
    /** File name without theme and extension. */
    name: string
    id?: string
    after?: string
}
export interface Socket extends Rect {
    led: Point
    label: Point
    /** What the port sits in: cables that lead nowhere yet bend over its back edge. */
    host: Rect
}
export type Direction = "up" | "down"

interface BoxAnchors {
    img: { w: number; h: number }
    body: Rect
    face: Rect
    name: { x: number; y: number; w: number }
    wifi: Point
    ports: { x: number; y: number; w: number; h: number; led: Point; label: Point }[]
}

export const MAX_PORTS = 8
export const BOXES = anchors.box as unknown as Record<BoxSize, Record<string, BoxAnchors>>
export const PLUGS = anchors.plug
export const USB = anchors.usb
export const SERVERS = anchors.server
export const INK = anchors.ink
export const FRONT = anchors.front
export const SERVER_INK = anchors.serverInk

const round = (v: number) => +v.toFixed(1)

export interface PlacedBox {
    size: BoxSize
    k: number
    sockets: Socket[]
    /** Distance between two ports. */
    gap: number
    body: Rect
    bottom: number
    front: Rect
    name: Point & { w: number }
    wifi: Point & { r: number }
    pictures: Picture[]
}

/** Puts a box with its lid's top left at x,y. Every position comes from the picture's anchors. */
export function placeBox({ size, count, radio, x, y, k = 1 }: {
    size: BoxSize; count: number; radio: boolean; x: number; y: number; k?: number
}): PlacedBox {
    const n = Math.min(Math.max(count, 1), MAX_PORTS)
    const box = BOXES[size][n]
    const X = (v: number) => x + (v - box.body.x) * k
    const Y = (v: number) => y + (v - box.body.y) * k
    const body = { x, y, w: box.body.w * k, h: box.body.h * k }
    // names sit a little lower than the anchor says: the home cable bends past them
    const drop = size === "compact" ? 4 : 6.5
    const sockets = box.ports.map((p) => ({
        x: X(p.x), y: Y(p.y), w: p.w * k, h: p.h * k,
        led: { x: X(p.led.x), y: Y(p.led.y) },
        label: { x: X(p.label.x), y: Y(p.label.y + drop) },
        host: body,
    }))
    const last = sockets[sockets.length - 1]
    // the Wi-Fi sign keeps clear of the last port and its light
    const end = Math.max(last.led.x + 4 * k, last.x + last.w / 2 + 6 * k)
    const r = k < 1 ? 9 : size === "compact" || X(box.wifi.x) - end < 14 ? 12 : 14
    const pictures: Picture[] = [{ id: "box", name: `box-${n}-${size}`, x: X(0), y: Y(0), w: box.img.w * k, h: box.img.h * k }]
    if (radio) {
        const a = anchors.antennas[size]
        pictures.push({ id: "antennas", name: `antennas-${size}`, x: X(0), y: Y(a.y), w: a.w * k, h: a.h * k })
    }
    return {
        size, k, sockets, body, pictures,
        gap: n > 1 ? (box.ports[1].x - box.ports[0].x) * k : 99 * k,
        bottom: y + body.h,
        front: { x: X(box.face.x), y: Y(box.face.y), w: box.face.w * k, h: box.face.h * k },
        name: { x: X(box.name.x), y: Y(box.ports[0].y + box.ports[0].h / 2), w: box.name.w * k },
        wifi: { x: Math.max(X(box.wifi.x), end + r), y: Y(box.wifi.y), r },
    }
}

/** A USB adapter whose port is level with y, its left side at x. */
export function placeUsb(size: BoxSize, x: number, y: number, k = 1): { socket: Socket; picture: Picture; body: Rect } {
    const a = USB[size]
    const X = (v: number) => x + (v - a.body.x) * k
    const Y = (v: number) => y + (v - a.port.y) * k
    const body = { x, y: Y(a.body.y), w: a.body.w * k, h: a.body.h * k }
    return {
        body,
        picture: { name: `usb-${size}`, x: X(0), y: Y(0), w: a.img.w * k, h: a.img.h * k },
        socket: {
            x: X(a.port.x), y, w: a.port.w * k, h: a.port.h * k,
            led: { x: X(a.port.led.x), y: Y(a.port.led.y) },
            label: { x: x + body.w / 2, y: body.y + body.h + 14 * k },
            host: body,
        },
    }
}

/** The plug in a port and the point where the cable leaves it. lift pulls it out of the port. */
export function plugIn(size: BoxSize, k: number, socket: Rect, way: Direction, lift = 0): { picture: Picture; end: Point } {
    const p = PLUGS[size][way]
    const x = socket.x + p.ox * k
    const y = socket.y + (p.oy - lift) * k
    return {
        picture: { name: `plug-${way}-${size}`, x, y, w: p.w * k, h: p.h * k },
        // the cable starts a touch inside the hole
        end: { x: x + p.cable.x * k, y: y + (p.cable.y - (way === "up" ? 1.7 : 1)) * k },
    }
}

/** As thick as the hole in the plug. */
export const cableWidth = (size: BoxSize, k: number) => +((size === "compact" ? 4.8 : 5.6) * k).toFixed(2)

/** From a line down over the lid into the hole of a plug. */
export function dropPath(from: Point, to: Point, straightTo = from.y): string {
    const h = to.y - straightTo
    return `M${round(from.x)} ${round(from.y)}${straightTo > from.y ? `V${round(straightTo)}` : ""}C${round(from.x)} ${round(straightTo + h * 0.62)} ${round(to.x)} ${round(to.y - h * 0.72)} ${round(to.x)} ${round(to.y)}`
}

/** A cable that is in without a known end: over the lid and down behind the box. */
export function stubPath(end: Point, host: Rect, k: number): { d: string; top: Point } {
    const x = round(end.x + (end.x - host.x - host.w / 2) * 0.07 - 1.5 * k)
    const h = host.y - end.y
    return {
        d: `M${round(end.x)} ${round(end.y)}C${round(end.x + 1.2 * k)} ${round(end.y + h * 0.42)} ${x} ${round(end.y + h * 0.56)} ${x} ${round(host.y - 3)}`,
        top: { x, y: host.y },
    }
}

/** Where a home cable passes the name of its port. */
export function besideName(socket: Socket, gap: number, chars: number, side: 1 | -1, k: number): number {
    const name = chars * (gap < 46 ? 2.85 : 3.35)
    return socket.x + side * Math.min(name + 7 * Math.max(1, k * 0.8), gap / 2)
}

/** The home cable: out of its plug at an angle, past the name on the side it heads for, on to the circle in one sweep. */
export function leadPath(end: Point, socket: Socket, gap: number, chars: number, to: Point, k: number): string {
    const s = to.x > socket.x ? 1 : -1
    const px = besideName(socket, gap, chars, s, k)
    const py = socket.label.y - 4 * k
    const on = (to.x - px) * s
    const tight = gap < 60 * Math.max(1, k)
    const t = on < 4 ? 0.12 : tight ? 0.22 : 0.45 + 0.75 * Math.min(1, Math.max(0, on) / 90)
    const n = Math.hypot(t, 1)
    const ux = (s * t) / n
    const uy = 1 / n
    const b = Math.hypot(px - end.x, py - end.y) * 0.36
    const a = Math.min(0.42 * Math.hypot(to.x - px, to.y - py), 70)
    const last = to.y - Math.min((to.y - py) * 0.55, 14 + Math.abs(to.x - px) * 0.22)
    return `M${round(end.x)} ${round(end.y)}C${round(end.x + s * b * 0.6)} ${round(end.y + b * 0.8)} ${round(px - ux * b)} ${round(py - uy * b)} ${round(px)} ${round(py)}` +
        `C${round(px + ux * a)} ${round(py + uy * a)} ${round(to.x)} ${round(last)} ${round(to.x)} ${round(to.y)}`
}

/** Straight when both ends are in line, otherwise one soft S. */
export function curve(a: Point, b: Point): string {
    if (Math.abs(a.x - b.x) < 0.5) return `M${round(a.x)} ${round(a.y)}V${round(b.y)}`
    const m = round((a.y + b.y) / 2)
    return `M${round(a.x)} ${round(a.y)}C${round(a.x)} ${m} ${round(b.x)} ${m} ${round(b.x)} ${round(b.y)}`
}

/** One arc of a radio signal: r from the source, 42 degrees to each side of angle (0 right, 90 down). */
export function arcPath(x: number, y: number, angle: number, r: number): string {
    const at = (deg: number) => `${(x + r * Math.cos((deg * Math.PI) / 180)).toFixed(1)} ${(y + r * Math.sin((deg * Math.PI) / 180)).toFixed(1)}`
    return `M${at(angle - 42)}A${round(r)} ${round(r)} 0 0 1 ${at(angle + 42)}`
}

/** First and last point of a path, for tests and for marks on a cable. */
export function pathEnds(d: string): { from: Point; to: Point } {
    let x = 0
    let y = 0
    let from: Point | null = null
    for (const [, cmd, rest] of d.matchAll(/([MVHC])([^MVHC]*)/g)) {
        const n = rest.trim().split(/[ ,]+/).map(Number)
        if (cmd === "V") y = n[0]
        else if (cmd === "H") x = n[0]
        else [x, y] = n.slice(-2)
        from ??= { x, y }
    }
    return { from: from ?? { x, y }, to: { x, y } }
}

/** What runs above a line: a cable that carries nothing still means nothing is there yet. */
export const beyond = (state: LineState): LineState => (state === "plain" ? "idle" : state)

export const clamp = (v: number, low: number, high: number) => Math.min(Math.max(v, low), high)
