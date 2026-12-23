import { useRef, type HTMLAttributes, type ReactNode, type RefObject } from "react"
import { cn } from "@nasnet-community/ui"
import { Around } from "./around"
import { COVER, lay, leave, photo, placeIn, play, settle } from "./motion"

const FAR = 16

/** The row of buttons stays where the hand is. On phones it is fixed to the window. */
const pinned = (el: Element) => (el instanceof HTMLElement && "pinned" in el.dataset) || getComputedStyle(el).position === "fixed"

/** Takes a picture of the screen in `root`. What it returns lets the next one come from its side, or only fade in when dir is 0. */
function turn(root: HTMLElement | null, dir: number): (() => void) | undefined {
    const old = root?.firstElementChild
    if (!root || !(old instanceof HTMLElement)) return
    const was = placeIn(old, root)
    const high = root.getBoundingClientRect().height
    const ghost = photo(old)
    const stays = [...old.children].map(pinned)
    const bar = [...old.children].find((_, i) => stays[i])?.getBoundingClientRect()
    ;[...ghost.children].forEach((c, i) => { if (stays[i]) c.remove() })
    return () => {
        const now = root.firstElementChild
        if (!now || now === ghost) return
        settle(root)
        const far = FAR * dir * (getComputedStyle(root).direction === "rtl" ? -1 : 1)
        const next = root.getBoundingClientRect().height
        for (const part of now.children) settle(part)
        if (Math.abs(next - high) > 1) play(root, [{ height: `${high}px`, overflow: "clip" }, { height: `${next}px`, overflow: "clip" }], { pace: "slow", ease: "in-out" })
        for (const part of now.children) {
            if (!pinned(part)) play(part, [{ opacity: 0, translate: `${far}px` }, { opacity: 1, translate: "0px" }], { pace: "slow" })
            // it goes with the edge of the card, where the card alone doesn't take it along
            else if (bar && getComputedStyle(part).position !== "fixed") {
                const y = bar.top - part.getBoundingClientRect().top
                // over a longer screen, which comes out from under it
                const cover = { ...COVER, boxShadow: "0 3rem var(--card)" }
                if (Math.abs(y) > 1) play(part, [{ ...cover, translate: `0 ${y}px` }, { ...cover, translate: "0 0" }], { pace: "slow", ease: "in-out" })
            }
        }
        lay(ghost, was, root)
        leave(ghost, [{ opacity: 0, translate: `${-far}px` }], { pace: "fast" })
    }
}

export interface StepProps extends HTMLAttributes<HTMLDivElement> {
    /** The screen that is open. */
    id: string
    /** Its place in the row of steps. Higher comes from the side reading goes to, lower from the other, the same only fades. */
    at: number
}

/** One screen gives way to the next, in the direction of travel. Its one child is the screen. */
export function Step({ id, at, className, ...rest }: StepProps) {
    const box = useRef<HTMLDivElement>(null)
    const last = useRef(at)
    const before = () => {
        const dir = Math.sign(at - last.current)
        last.current = at
        return turn(box.current, dir)
    }
    return <Around on={id} before={before}><div ref={box} data-step="" className={cn("relative grid min-w-0", className)} {...rest} /></Around>
}

/** For the screen itself, when it becomes another one without a step: a search that ends. Its one child is a direct child of Step. */
export function SameStep({ id, of, children }: { id: string; of: RefObject<HTMLElement | null>; children: ReactNode }) {
    return <Around on={id} before={() => turn(of.current?.closest<HTMLElement>("[data-step]") ?? null, 0)}>{children}</Around>
}
