import { useRef, type HTMLAttributes } from "react"
import { cn } from "@nasnet-community/ui"
import { Around } from "./around"
import { draw, holdHeight, lay, leave, photo, placeIn, play, settle } from "./motion"

export interface SwapProps extends HTMLAttributes<HTMLElement> {
    /** What makes it other content. Anything else inside changes silently. */
    on: string | number | boolean | null | undefined
    as?: "span" | "div"
    /** Every word that can come here. The widest one holds the room, so nothing beside it jumps. */
    room?: string[]
    /** Draws the lines of the new icon, for a check. */
    drawn?: boolean
    /** The height follows, for a text that gives way to a longer one or to none. */
    fit?: boolean
}

/** Content that becomes other content in the same place. */
export function Swap({ on, as: Tag = "span", room, drawn, fit, className, children, ...rest }: SwapProps) {
    const inner = useRef<HTMLDivElement & HTMLSpanElement>(null)
    const before = () => {
        const el = inner.current
        const wait = el?.firstElementChild
        // a skeleton that nobody saw has nothing to give way
        if (!el || (wait?.matches(".mo-late") && Number(getComputedStyle(wait).opacity) < 0.5)) return
        const was = placeIn(el, el.parentElement!)
        const ghost = photo<HTMLElement>(el)
        const follow = fit ? holdHeight(el.parentElement!) : undefined
        return () => {
            settle(el)
            follow?.()
            lay(ghost, was, el.parentElement!)
            leave(ghost, [{ opacity: 0 }], { pace: "fast" })
            const lines = drawn ? el.querySelectorAll<SVGGeometryElement>("svg :is(path, line, polyline, circle)") : []
            if (lines.length) lines.forEach((l) => draw(l, l, { pace: "slow" }))
            else play(el, [{ opacity: 0 }, { opacity: 1 }])
        }
    }
    return (
        <Around on={on} before={before}>
            <Tag className={cn("mo-swap", className)} {...rest}>
                <Tag ref={inner}>{children}</Tag>
                {room?.map((word) => <i key={word} aria-hidden data-word={word} />)}
            </Tag>
        </Around>
    )
}
