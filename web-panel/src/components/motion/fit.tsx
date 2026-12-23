import { useRef, type HTMLAttributes } from "react"
import { Around } from "./around"
import { holdHeight } from "./motion"

export interface FitProps extends HTMLAttributes<HTMLElement> {
    /** What the height depends on. */
    on: string | number | boolean | null | undefined
    as?: "div" | "section"
}

/** A box in which one thing closes while another opens. Its height goes straight to the new one instead of down and up. */
export function Fit({ on, as: Tag = "div", ...rest }: FitProps) {
    const box = useRef<HTMLElement>(null)
    const Box = Tag as "div"
    return <Around on={on} before={() => box.current ? holdHeight(box.current) : undefined}><Box ref={box as React.Ref<HTMLDivElement>} {...rest} /></Around>
}
