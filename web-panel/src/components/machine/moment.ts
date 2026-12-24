import { leave, play } from "@/components/motion/motion"
import { itemsOf, ON, TIME, type Change, type Item } from "./plan"
import { pass } from "./play"
import type { Scene } from "./scene"

/** When the light reaches a part, how long it takes along it, and whether it runs against the way the line is drawn. */
interface Beat { at: number; pace: number; against?: boolean }

const RIPPLE = 360
const NODES: Record<string, number> = { away: 0, via: 120, up: 220, down: 900 }

// one light through everything that works: internet, line, router, VPN, home
function beatOf(id: string, i: Item): Beat | undefined {
    const [what, side] = id.split(":")
    switch (what) {
        case "site": return i.after === "to-vpn" ? { at: 700, pace: 200 } : { at: 0, pace: 300, against: true }
        case "cable": case "arcs": return side === "up" ? { at: 240, pace: 320 } : side === "down" ? { at: 660, pace: 320 } : undefined
        case "light": return { at: 500, pace: RIPPLE }
        case "to-vpn": return { at: 520, pace: 200 }
        case "vpn": return { at: 660, pace: RIPPLE }
        case "net": return { at: 0, pace: 300, against: true }
        case "inside": return { at: 300, pace: 280, against: true }
        case "shield": return { at: 520, pace: RIPPLE }
        case "tunnel": return { at: 580, pace: 280, against: true }
        // from outside in: the phone, what is between, the line
        case "away": return side === "phone" ? { at: 0, pace: 160 } : { at: 130, pace: 160 }
        case "node": return { at: NODES[side] ?? 800, pace: RIPPLE }
        default: return undefined
    }
}

/** The one time a setup is finished. Whatever doesn't work gets no light, and what was only just turned on has had its own. */
export function moment(stage: HTMLElement, scene: Scene, last: { changes: Change[]; at: number }) {
    const ago = performance.now() - last.at
    const now = ago < 1000 ? last.changes : []
    const fresh = new Set(now.filter((c) => ON.includes(c.act)).map((c) => c.id))
    // once the page around it has come to rest
    const after = now.length ? Math.max(0, TIME.move - ago) : 0
    const items = itemsOf(scene)
    for (const el of stage.querySelectorAll<HTMLElement | SVGElement>("[data-id]:not([data-ghost])")) {
        const id = el.dataset.id!
        const i = items.get(id)
        const beat = i && beatOf(id, i)
        if (!i || !beat || fresh.has(id) || !("state" in i) || !["live", "working", "works"].includes(i.state ?? "")) continue
        const delay = after + beat.at
        if (i.kind === "arcs") {
            const transformOrigin = `${i.x}px ${i.y}px`
            el.querySelectorAll(".mc-arcs path").forEach((arc, n) => play(arc, [{ scale: 0.55, opacity: 0, transformOrigin }, { scale: 1, opacity: 1, transformOrigin }], { delay: delay + n * 70, pace: 240 }, "none"))
        } else if (i.kind === "node" || i.kind === "shield" || i.kind === "light") ripple(el, i, delay, beat.pace)
        else {
            pass(el, delay, beat.pace, beat.against)
            // it is quiet until the light has been there, and then it flows
            const flow = el.querySelector(".mc-light,.mc-flow")
            const long = delay + beat.pace + 100
            if (flow) play(flow, [{ opacity: 1 }, { opacity: 0, offset: Math.min(0.3, 100 / long) }, { opacity: 0, offset: (delay + beat.pace * 0.7) / long }, { opacity: 1 }], { pace: long, ease: "linear" })
        }
    }
}

/** A ring that leaves the circle once. */
function ripple(el: HTMLElement | SVGElement, i: { x: number; y: number; r: number }, delay: number, pace: number) {
    const html = el instanceof HTMLElement
    const ring = html ? document.createElement("div") : document.createElementNS("http://www.w3.org/2000/svg", "circle")
    if (html) ring.style.cssText = el.style.cssText
    else for (const [name, v] of [["cx", i.x], ["cy", i.y], ["r", i.r]] as const) ring.setAttribute(name, String(v))
    ring.setAttribute("class", "mc-ripple")
    ring.setAttribute("data-ghost", "")
    ring.setAttribute("aria-hidden", "true")
    el.before(ring)
    const at = (size: number) => (html ? { transform: `translate(-50%, -50%) scale(${size})` } : { transform: `scale(${size})`, transformOrigin: `${i.x}px ${i.y}px` })
    leave(ring, [{ ...at(1), opacity: 0 }, { ...at(1), opacity: 1, offset: 0.01 }, { ...at(i.r < 6 ? 3.4 : 1.9), opacity: 0 }], { delay, pace })
}
