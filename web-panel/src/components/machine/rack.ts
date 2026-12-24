import { SERVERS, type Picture, type Rect } from "./geometry"
import type { Art, Mark } from "./scene"

export interface RackInput {
    id: string
    size: "wide" | "compact" | "mini"
    /** The middle of its body. */
    cx: number
    y: number
    k?: number
    name: string
    address?: string
    running: boolean
    /** Nobody knows if it runs: the light is there, but not green. */
    unknown?: boolean
    busy?: boolean
}

/** The server's picture with its lights and its name. Every position comes from the picture's anchors. */
export function placeRack({ k = 1, ...o }: RackInput): { body: Rect; picture: Picture; lights: Art[]; name: Mark } {
    const a = SERVERS[o.size]
    const x = Math.round(o.cx - (a.body.w * k) / 2)
    const dx = x - a.body.x * k
    const dy = o.y - a.body.y * k
    const [power, work] = a.leds as { x: number; y: number }[]
    const light = (id: string, at: { x: number; y: number }, on: boolean): Art =>
        ({ id: `${id}:${o.id}`, kind: "light", x: dx + at.x * k, y: dy + at.y * k, r: k < 1 ? 2.1 : 2.6, state: on ? "works" : "cable" })
    const lights: Art[] = []
    if (o.running || o.unknown) lights.push(light("power", power, o.running))
    if (o.busy && work) lights.push(light("work", work, true))
    return {
        body: { x, y: o.y, w: a.body.w * k, h: a.body.h * k },
        picture: { id: `rack:${o.id}`, name: `server-${o.size}`, x: dx, y: dy, w: a.img.w * k, h: a.img.h * k },
        lights,
        name: {
            id: `name:${o.id}`, kind: "label", look: "server", side: "right", code: true, max: a.name.w * k,
            x: dx + a.name.x * k, y: dy + a.name.y * k + (a.name.h * k - (o.address ? 36 : 20)) / 2, name: o.name, detail: o.address,
            // a long address and no room: closer together, or its end is cut off
            tight: k < 1 && (o.address?.length ?? 0) > 12,
        },
    }
}
