import { useRef, type HTMLAttributes } from "react"
import { Around } from "./around"
import { grow, photo, shrink } from "./motion"

export interface RevealProps extends HTMLAttributes<HTMLDivElement> {
    /** Closed content is not on the page at all. */
    open: boolean
}

/** Opens and closes with its height: fields, an error, "More options". */
export function Reveal({ open, ...rest }: RevealProps) {
    const box = useRef<HTMLDivElement>(null)
    const before = () => {
        const el = box.current
        if (!el) return () => { if (box.current) grow(box.current) }
        const { parentElement: parent, nextSibling: next } = el
        const was = el.getBoundingClientRect()
        const ghost = photo(el)
        return () => {
            parent?.insertBefore(ghost, next?.parentNode === parent ? next : null)
            shrink(ghost, was)
        }
    }
    return <Around on={open} before={before}>{open ? <div ref={box} {...rest} /> : null}</Around>
}
