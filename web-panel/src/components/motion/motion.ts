/**
 * The one place that starts an animation. The page is always already in its new
 * state; a motion only plays on top of it, so skipping one never loses anything.
 */
export type Pace = "fast" | "base" | "slow"
export type Ease = "out" | "in" | "in-out" | "linear"

const MS: Record<Pace, number> = { fast: 120, base: 180, slow: 300 }
const EASE: Record<Exclude<Ease, "linear">, string> = {
    out: "cubic-bezier(0.16, 1, 0.3, 1)", in: "cubic-bezier(0.7, 0, 0.84, 0)", "in-out": "cubic-bezier(0.65, 0, 0.35, 1)",
}

// The design system's own numbers, so a change there arrives here too.
// Read once: asking again between two changes makes the browser work out every style on the page.
const known = new Map<string, string>()
function token(name: string): string {
    const value = known.get(name) ?? getComputedStyle(document.documentElement).getPropertyValue(name).trim()
    if (value) known.set(name, value)
    return value
}

/** A pace in ms. The build may shorten 120ms to .12s. */
export function ms(pace: Pace | number): number {
    if (typeof pace === "number") return pace
    const value = token(`--dur-${pace}`)
    return parseFloat(value) * (value.endsWith("ms") ? 1 : 1000) || MS[pace]
}

/** Nothing moves: less motion is asked for, nobody looks, or the browser can't. */
export const still = () =>
    typeof Element.prototype.animate !== "function" || document.hidden || window.matchMedia("(prefers-reduced-motion: reduce)").matches

export interface How {
    pace?: Pace | number
    delay?: number
    ease?: Ease
}

export function play(el: Element, frames: Keyframe[] | PropertyIndexedKeyframes, { pace = "base", delay = 0, ease = "out" }: How = {}, fill: FillMode = "backwards"): Animation {
    return el.animate(frames, { duration: ms(pace), delay, fill, easing: ease === "linear" ? ease : token(`--ease-${ease}`) || EASE[ease] })
}

const ours = (a: Animation) => !("animationName" in a) && !("transitionProperty" in a)

/** Ends what play() started on this element. Loops and transitions of the stylesheet stay. */
export function settle(el: Element) {
    for (const a of el.getAnimations()) if (ours(a)) a.cancel()
}

const FROZEN = ["opacity", "transform", "translate", "scale", "rotate", "strokeDasharray", "strokeDashoffset"] as const

/** A picture of something that is about to leave, as it looks right now. Nobody can read, press or focus it. */
export function photo<T extends Element>(node: T): T {
    const copy = node.cloneNode(true) as T
    const twins = [copy, ...copy.querySelectorAll<HTMLElement>("*")] as HTMLElement[]
    const moving = node.getAnimations({ subtree: true })
    if (moving.length) {
        const all = [node, ...node.querySelectorAll("*")]
        for (const a of moving) {
            const effect = a.effect as KeyframeEffect | null
            const twin = effect?.target && !effect.pseudoElement ? twins[all.indexOf(effect.target)] : undefined
            if (!twin) continue
            const now = getComputedStyle(effect!.target!)
            twin.style.animation = "none"
            for (const p of FROZEN) twin.style[p] = now[p]
        }
    }
    for (const el of twins) {
        // a second radio with the same name would switch off the real one, and an id must stay findable
        el.removeAttribute("name")
        if (el instanceof HTMLElement) el.removeAttribute("id")
        if (el !== (copy as Element) && "ghost" in el.dataset) el.remove()
    }
    copy.setAttribute("aria-hidden", "true")
    copy.setAttribute("inert", "")
    copy.setAttribute("data-ghost", "")
    return copy
}

/** Plays a photo out and takes it off the page. */
export function leave(ghost: Element, frames: Keyframe[], how?: How) {
    const a = play(ghost, frames, how, "both")
    a.onfinish = a.oncancel = () => ghost.remove()
}

/** Where it stands: sideways on the screen, as a box may grow to either side, and down from the top of its box, which may move or scroll meanwhile. */
export function placeIn(el: Element, over: Element) {
    const { left, top, width, height } = el.getBoundingClientRect()
    return { left, top: top - over.getBoundingClientRect().top - over.clientTop, width, height }
}

/** Lays a photo over the place it had. The parent must be positioned. */
export function lay(ghost: HTMLElement, was: ReturnType<typeof placeIn>, over: Element) {
    const to = over.getBoundingClientRect()
    Object.assign(ghost.style, {
        position: "absolute", margin: "0", boxSizing: "border-box", pointerEvents: "none",
        // in a grid it would be placed from its cell, and centered in there
        gridArea: "auto", alignSelf: "start", justifySelf: "left",
        left: `${was.left - to.left - over.clientLeft}px`, top: `${was.top}px`, width: `${was.width}px`, height: `${was.height}px`,
    })
    over.append(ghost)
}

// ── Making room ──────────────────────────────────────────────────────────

const SIDES = { y: ["height", "Top", "Bottom", "rowGap"], x: ["width", "Left", "Right", "columnGap"] } as const

/** The size and spacing of an element, and the same with nothing left of it, the gap to its neighbours included. */
function roomOf(el: HTMLElement, axis: "x" | "y", size?: number): { full: Keyframe; none: Keyframe } {
    const [side, start, end, gap] = SIDES[axis]
    const now = getComputedStyle(el)
    let box = el.parentElement
    // a box that is only there for screen readers has no room of its own
    while (box && getComputedStyle(box).display === "contents") box = box.parentElement
    const parent = box && getComputedStyle(box)
    const between = parent && /flex|grid/.test(parent.display) && box!.childElementCount > 1 ? parseFloat(parent[gap]) || 0 : 0
    const full: Keyframe = { [side]: `${size ?? el.getBoundingClientRect()[side]}px` }
    const none: Keyframe = { [side]: "0px", [`margin${start}`]: `${-between}px` }
    full[`margin${start}`] = now[`margin${start}`]
    for (const p of [`margin${end}`, `padding${start}`, `padding${end}`, `border${start}Width`, `border${end}Width`] as const) {
        full[p] = now[p as "marginTop"]
        none[p] = "0px"
    }
    return { full, none }
}

/** From the place it had in its parent to the one it has now. */
export function glide(el: HTMLElement): () => void {
    const place = () => {
        const at = el.getBoundingClientRect()
        const of = el.parentElement!.getBoundingClientRect()
        return { x: at.left - of.left, y: at.top - of.top }
    }
    const was = place()
    return () => {
        settle(el)
        const now = place()
        const x = was.x - now.x
        const y = was.y - now.y
        if (Math.abs(x) > 1 || Math.abs(y) > 1) play(el, [{ translate: `${x}px ${y}px` }, { translate: "0px 0px" }], { pace: "slow", ease: "in-out" })
    }
}

const clipped = (frames: Keyframe[]) => frames.map((f) => ({ ...f, overflow: "clip", minWidth: 0, minHeight: 0 }))

/** Opens the room for something new and lets it appear. */
export function grow(el: HTMLElement, axis: "x" | "y" = "y", pace: Pace = "slow") {
    const { full, none } = roomOf(el, axis)
    settle(el)
    play(el, clipped([none, full]), { pace })
    play(el, [{ opacity: 0 }, { opacity: 1 }], { pace: "base" })
}

/** Closes the room a photo stands in. It has to be on the page already, in its old place. */
export function shrink(ghost: HTMLElement, was: DOMRect, axis: "x" | "y" = "y", how: How = { ease: "in-out" }) {
    ghost.style.boxSizing = "border-box"
    ghost.style.flexShrink = "0"
    if (axis === "y") ghost.style.width = `${was.width}px`
    const { full, none } = roomOf(ghost, axis, was[SIDES[axis][0]])
    leave(ghost, clipped([full, none]), how)
    play(ghost, [{ opacity: 0 }], { pace: "fast" }, "both")
}

/** How high it is once everything inside has opened, closed and moved. */
function heightAtRest(el: HTMLElement): number {
    const moving = el.getAnimations({ subtree: true }).filter(ours)
    const times = moving.map((a) => a.currentTime)
    for (const a of moving) a.currentTime = a.effect!.getComputedTiming().endTime!
    const height = el.getBoundingClientRect().height
    moving.forEach((a, i) => { a.currentTime = times[i] ?? 0 })
    return height
}

/** A card goes straight from its old height to the new one, even while one thing inside still closes and another is already open. */
export function holdHeight(el: HTMLElement): () => void {
    const was = el.getBoundingClientRect().height
    return () => {
        settle(el)
        const now = el.getBoundingClientRect().height
        const next = heightAtRest(el)
        if (Math.abs(now - was) > 1 || Math.abs(next - was) > 1) play(el, clipped([{ height: `${was}px` }, { height: `${next}px` }]), { pace: "slow" })
    }
}

/** For something that moves over its neighbours, so their words don't mix. */
export const COVER = { backgroundColor: "var(--card)", position: "relative", zIndex: 1 } as const

// ── Rows ─────────────────────────────────────────────────────────────────

const childrenOf = (box: Element) => [...box.children].filter((c): c is HTMLElement => c instanceof HTMLElement && !("ghost" in c.dataset))

/** Compares the children before and after a change: new ones open, gone ones close, the others move to their place. */
export function watchRows(box: Element, axis: "x" | "y" = "y", paired = false): () => void {
    const old = childrenOf(box).map((el) => ({ el, was: el.getBoundingClientRect() }))
    return () => {
        const now = new Set(childrenOf(box))
        const kept = old.filter(({ el }) => now.has(el))
        const before = new Set(old.map((o) => o.el))
        const fresh = [...now].filter((el) => !before.has(el))
        const pace = axis === "x" ? "base" : "slow"
        for (const { el } of kept) settle(el)
        old.forEach(({ el, was }, i) => {
            if (now.has(el)) return
            const next = old.slice(i + 1).find((o) => now.has(o.el))
            const ghost = photo(el)
            box.insertBefore(ghost, next?.el ?? null)
            // one in place of another: in step, or everything below goes down and comes back
            shrink(ghost, was, axis, paired || fresh.length ? { pace } : undefined)
        })
        for (const el of fresh) grow(el, axis, pace)
        // whoever only makes room is moved by the page itself; what is left changed its order
        const moved = kept.map(({ el, was }) => {
            const at = el.getBoundingClientRect()
            return { el, x: was.left - at.left, y: was.top - at.top }
        }).filter(({ x, y }) => Math.abs(x) > 1 || Math.abs(y) > 1)
        // where rows cross, the one that goes the farthest passes over the others
        const far = Math.max(...moved.map(({ y }) => Math.abs(y)))
        const top = axis === "y" && moved.length > 1 ? moved.find(({ y }) => Math.abs(y) > far - 1) : undefined
        for (const { el, x, y } of moved) {
            const over = el === top?.el ? COVER : {}
            play(el, [{ ...over, translate: `${x}px ${y}px` }, { ...over, translate: "0px 0px" }], { pace: "slow", ease: "in-out" })
        }
    }
}

// ── Strokes ──────────────────────────────────────────────────────────────

/** Draws a line from its start, or from its end when backwards. The dash reaches children that have none of their own. */
export function draw(el: Element, line: SVGGeometryElement, how?: How, backwards = false): Animation {
    const long = line.getTotalLength()
    // a little more than its length, or a round end already shows as a dot
    const away = long + 10
    const strokeDasharray = `${long} ${long + 20}`
    return play(el, [{ strokeDasharray, strokeDashoffset: backwards ? -away : away }, { strokeDasharray, strokeDashoffset: 0 }], how)
}
