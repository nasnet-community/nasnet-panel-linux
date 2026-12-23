import { draw, leave, photo, play, settle, type How } from "@/components/motion/motion"
import { TIME, type Change, type Item } from "./plan"

type Part = HTMLElement | SVGElement

const MOVE: How = { pace: "slow", ease: "in-out" }
const partsOf = (stage: Element) => new Map([...stage.querySelectorAll<Part>("[data-id]:not([data-ghost])")].map((el) => [el.dataset.id!, el]))

/** The line made of curves only: then any line can bend into any other. Null for what isn't built from these. */
function curvesOf(d: string): number[][] | null {
    let x = 0
    let y = 0
    const parts: number[][] = []
    for (const [, cmd, rest] of d.matchAll(/([A-Z])([^A-Z]*)/g)) {
        const n = rest.trim().split(/[ ,]+/).map(Number)
        if (cmd === "C" || cmd === "M") parts.push(n)
        else if (cmd === "V") parts.push([x, (y + n[0]) / 2, x, (y + n[0]) / 2, x, n[0]])
        else if (cmd === "H") parts.push([(x + n[0]) / 2, y, (x + n[0]) / 2, y, n[0], y])
        else return null
        ;[x, y] = parts[parts.length - 1].slice(-2)
    }
    return parts
}

/** From one way to the other, or null where it can't: Safari learned it late. */
function bend({ was, now }: Change): [string, string] | null {
    if (!was || !now || !("d" in was) || !("d" in now) || !CSS.supports("d", 'path("M0 0V1")')) return null
    const both = [curvesOf(was.d), curvesOf(now.d)]
    if (!both[0] || !both[1]) return null
    const long = Math.max(both[0].length, both[1].length)
    return both.map((parts) => {
        const end = parts!.at(-1)!.slice(-2)
        while (parts!.length < long) parts!.push([...end, ...end, ...end])
        return `path("${parts!.map((n, i) => (i ? "C" : "M") + n.join(" ")).join("")}")`
    }) as [string, string]
}

const at = (i: Item) => {
    if (!("d" in i)) return { x: i.x, y: i.y, size: "r" in i ? i.r : "w" in i ? i.w : 1 }
    const [x, y] = i.d.slice(1).split(/[ A-Z]/).map(Number)
    return { x, y, size: 1 }
}

/** Takes the pictures it needs of the old drawing. Call what it returns once the new one is on the page. */
export function change(stage: HTMLElement, changes: Change[]): () => void {
    const old = partsOf(stage)
    const ghosts = new Map<string, { ghost: Part; layer: Element | null }>()
    // where a part is that was still on its way
    const held = new Map<string, { x: number; y: number; d?: string }>()
    for (const c of changes) {
        const el = old.get(c.id)
        if (!el) continue
        if (c.act !== "stay" || (c.moved && "d" in c.was! && !bend(c))) ghosts.set(c.id, { ghost: photo(el), layer: el.parentElement })
        if (!c.moved) continue
        const [x = 0, y = 0] = getComputedStyle(el).translate.split(" ").map((v) => parseFloat(v) || 0)
        const line = "d" in c.was! ? [...el.querySelectorAll("path")].find((p) => p.getAttribute("d") === (c.was as { d: string }).d) : undefined
        held.set(c.id, { x, y, d: line?.getAnimations().length ? getComputedStyle(line).getPropertyValue("d") : undefined })
    }

    return () => {
        const parts = partsOf(stage)
        for (const c of changes) {
            const el = parts.get(c.id)
            const { ghost, layer } = ghosts.get(c.id) ?? {}
            if (!el) {
                if (ghost && layer?.isConnected) goAway(c, ghost, layer)
                continue
            }
            settle(el)
            for (const inner of el.querySelectorAll("*")) settle(inner)
            if (c.moved) move(c, el, ghost, held.get(c.id))
            ACTS[c.act]?.(c, el, ghost)
        }
    }
}

function goAway(c: Change, ghost: Part, layer: Element) {
    // under what takes its place
    if (layer instanceof SVGElement) layer.prepend(ghost)
    else layer.append(ghost)
    const out = isPlug(c.was) ? { opacity: 0, translate: "0 -8px" } : { opacity: 0 }
    leave(ghost, [out], { delay: c.start, pace: "fast", ease: "in" })
}

const isPlug = (i?: Item) => i?.kind === "picture" && i.name.startsWith("plug")

const turned = ({ was, now }: Change) => was?.kind === "label" && now?.kind === "label" && was.side !== now.side

function move(c: Change, el: Part, ghost: Part | undefined, from: { x: number; y: number; d?: string } = { x: 0, y: 0 }) {
    if (c.act === "draw") return
    const was = c.was!
    const now = c.now!
    const way = bend(c)
    if (way && "d" in was && "d" in now) {
        const frames = [{ d: from.d ?? way[0] }, { d: way[1] }]
        for (const p of el.querySelectorAll("path")) if (p.getAttribute("d") === now.d) play(p, frames, MOVE)
        for (const p of ghost?.querySelectorAll("path") ?? []) if (p.getAttribute("d") === was.d) play(p, frames, MOVE, "both")
        const cuts = "cut" in was && "cut" in now && was.cut && now.cut
        const cut = el.querySelector(".mc-cut")
        if (cuts && cut) play(cut, [{ translate: `${was.cut!.x - now.cut!.x}px ${was.cut!.y - now.cut!.y}px` }, { translate: "0px 0px" }], MOVE)
        return
    }
    // built another way or written on the other side: the old one goes, and the new one comes when the rest has moved
    if (ghost && ("d" in was || turned(c))) {
        el.after(ghost)
        leave(ghost, [{ opacity: 0 }], { pace: "fast" })
        if (c.act === "stay" || turned(c)) appear(el, TIME.move)
        return
    }
    const a = at(was)
    const b = at(now)
    const x = a.x - b.x + from.x
    const y = a.y - b.y + from.y
    const size = a.size / b.size
    // a circle hangs on its middle, a picture on its corner
    const as = was.kind === "node" ? { transform: `translate(-50%, -50%) scale(${size})` } : was.kind === "picture" ? { scale: size } : {}
    play(el, [{ translate: `${x}px ${y}px`, ...as }, { translate: "0px 0px" }], MOVE)
    if (ghost) play(ghost, [{ translate: `${from.x}px ${from.y}px` }, { translate: `${b.x - a.x}px ${b.y - a.y}px` }], MOVE, "both")
}

const appear = (el: Element | null | undefined, delay: number) => { if (el) play(el, [{ opacity: 0 }, { opacity: 1 }], { delay }) }
const lightOf = (el: Element) => el.querySelector(".mc-light,.mc-flow,.mc-dash")

/** The cross, once whatever ran there has stopped. */
function crossOut(el: Element, delay: number) {
    const cut = el.querySelector(".mc-cut")
    if (cut) play(cut, [{ opacity: 0, scale: 0.5 }, { opacity: 1, scale: 1 }], { delay })
}

/** One pass of light along a line. */
export function pass(el: Element, delay: number, pace: number, backwards = false) {
    const line = el.querySelector<SVGPathElement>(".mc-cable>path,path.mc-wire")
    if (!line) return
    const beam = document.createElementNS("http://www.w3.org/2000/svg", "path")
    beam.setAttribute("d", line.getAttribute("d")!)
    beam.setAttribute("class", "mc-beam")
    beam.setAttribute("data-ghost", "")
    if (line.classList.contains("mc-wire")) beam.setAttribute("data-wire", "")
    el.append(beam)
    // not the line itself: while that still bends, it has another length
    const long = beam.getTotalLength()
    const dash = Math.max(18, Math.min(long * 0.5, 72))
    const strokeDasharray = `${dash} ${long + dash + 20}`
    const ends = [{ strokeDasharray, strokeDashoffset: dash + 8 }, { strokeDasharray, strokeDashoffset: -long - 8 }]
    leave(beam, backwards ? ends.reverse() : ends, { delay, pace, ease: "in-out" })
}

const ACTS: Partial<Record<Change["act"], (c: Change, el: Part, ghost?: Part) => void>> = {
    draw({ now, start }, el, ghost) {
        const long = now!.kind === "cable" ? TIME.cable : TIME.wire
        const body = el.querySelector(".mc-cable,.mc-wire")
        const line = el.querySelector<SVGPathElement>(".mc-cable>path,path.mc-wire")
        if (!body || !line) return
        draw(body, line, { delay: start, pace: long, ease: "in-out" })
        appear(lightOf(el), start + long - 60)
        // the plan of it stays under the new line until that has arrived
        if (ghost) { el.before(ghost); leave(ghost, [{ opacity: 1 }, { opacity: 1 }], { pace: start + long }) }
    },
    back({ start }, el, ghost) {
        if (ghost) { el.after(ghost); leave(ghost, [{ opacity: 0 }], { delay: start }) }
        pass(el, start + TIME.stop, TIME.cable)
        appear(lightOf(el), start + TIME.stop + 300)
    },
    open({ start, now }, el, ghost) {
        if (now?.kind !== "arcs") return
        if (ghost) { el.before(ghost); leave(ghost, [{ opacity: 0 }], { delay: start, pace: "fast" }) }
        const transformOrigin = `${now.x}px ${now.y}px`
        const loops = el.getAnimations({ subtree: true })
        let last: Animation | undefined
        el.querySelectorAll(".mc-arcs path").forEach((arc, i) => {
            last = play(arc, [{ opacity: 0, scale: 0.55, transformOrigin }, { opacity: 1, scale: 1, transformOrigin }], { delay: start + i * 90, pace: "slow" })
        })
        // its own rhythm starts from here, or it jumps
        if (last) last.onfinish = () => loops.forEach((l) => { l.currentTime = 0 })
    },
    fill({ start, now }, el, ghost) {
        if (now?.kind !== "shield") return
        if (ghost) { el.before(ghost); leave(ghost, [{ opacity: 1 }, { opacity: 1 }], { pace: start + 300 }) }
        const transformOrigin = `${now.x}px ${now.y}px`
        const disk = el.querySelector("circle")
        if (disk) play(disk, [{ scale: 0, transformOrigin }, { scale: 1, transformOrigin }], { delay: start, pace: "slow" })
        appear(el.querySelector("svg"), start + 100)
        const check = el.querySelector<SVGPathElement>("svg path:last-of-type")
        if (check) draw(check, check, { delay: start + 180, pace: "base" })
    },
    stop({ start }, el, ghost) {
        const flow = ghost && lightOf(ghost)
        if (flow) play(flow, [{ opacity: 0 }], { delay: start, pace: TIME.stop }, "both")
        if (ghost) { el.after(ghost); leave(ghost, [{ opacity: 0 }], { delay: start + TIME.stop }) }
        crossOut(el, start + TIME.stop + 120)
    },
    enter({ start, now }, el) {
        if (!isPlug(now)) return appear(el, start)
        // the last bit of the cable: it is pushed into the port
        const up = (now as { name: string }).name.includes("-up-")
        play(el, [{ opacity: 0, translate: `0 ${up ? -8 : 8}px` }, { opacity: 1, offset: 0.4 }, { opacity: 1, translate: "0 0" }], { delay: Math.max(0, start - 140), pace: "base" })
    },
    fade(c, el, ghost) {
        const { start, was, now } = c
        if (!ghost || turned(c)) return
        el.after(ghost)
        leave(ghost, [{ opacity: 0 }], { delay: start, pace: was!.kind === "label" || was!.kind === "portName" ? "fast" : "base" })
        crossOut(el, start + 120)
        // another word has another width, so the new one can't wait underneath
        if (now!.kind === "portName" || (now!.kind === "pill" && was!.kind === "pill" && now!.text !== was!.text)) return appear(el, start)
        if (now!.kind !== "label") return
        for (const line of el.children) {
            const twin = [...ghost.children].find((g) => g.tagName === line.tagName) as HTMLElement | undefined
            // the same word twice would only flicker
            if (twin?.textContent === line.textContent && getComputedStyle(twin!).color === getComputedStyle(line).color) twin!.style.visibility = "hidden"
            else appear(line, start)
        }
    },
}
