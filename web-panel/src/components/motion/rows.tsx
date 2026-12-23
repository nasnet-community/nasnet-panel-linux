import { useRef, type HTMLAttributes } from "react"
import { Around } from "./around"
import { watchRows } from "./motion"

export interface RowsProps extends HTMLAttributes<HTMLElement> {
    /** The keys of the rows, in order. */
    on: string
    /** Sort order, filter, page: when this changes too, the rows are simply there. */
    instant?: string
    /** Another list gets what this one loses. Both take the same time, or everything below goes down and comes back. */
    paired?: boolean
    as?: "ul" | "ol" | "div" | "dl"
}

/** A list whose rows come, go and change places. Its children need their own keys. */
export function Rows({ on, instant, paired, as: Tag = "ul", ...rest }: RowsProps) {
    const box = useRef<HTMLElement>(null)
    const quiet = useRef(instant)
    const before = () => {
        const calm = quiet.current !== instant
        quiet.current = instant
        if (box.current && !calm) return watchRows(box.current, "y", paired)
    }
    const Box = Tag as "div"
    return <Around on={`${on}|${instant}`} before={before}><Box ref={box as React.Ref<HTMLDivElement>} {...rest} /></Around>
}
