import { useRef, type HTMLAttributes } from "react"
import { cn } from "@nasnet-community/ui"
import { Around } from "./around"
import { leave, play, settle, watchRows } from "./motion"

const ACTIVE = ":is([data-active=true],[data-state=active]):not([data-ghost])"

export interface TabStripProps extends HTMLAttributes<HTMLDivElement> {
    /** The open tab. */
    active: string | undefined
    /** The tabs there are, when they can change. */
    tabs?: string
    /** When this changes too, the tabs are simply there: the panel has just learned which ones it has. */
    instant?: string
}

/** Goes around a row of tabs. Its green mark slides to the tab that opens, and tabs that come or go make room. */
export function TabStrip({ active, tabs, instant, className, ...rest }: TabStripProps) {
    const box = useRef<HTMLDivElement>(null)
    const quiet = useRef(instant)
    const before = () => {
        const calm = quiet.current !== instant
        quiet.current = instant
        if (calm) return
        const strip = box.current
        const from = strip?.querySelector(ACTIVE)
        const row = from?.parentElement ?? strip?.querySelector("a,button")?.parentElement
        if (!strip || !row) return
        const was = from?.getBoundingClientRect()
        const settleRows = watchRows(row, "x")
        return () => {
            const to = strip.querySelector(ACTIVE)
            const slides = was && from && to && to !== from
            if (slides) settle(to)
            const at = to?.getBoundingClientRect()
            settleRows()
            if (!slides || !at) return
            for (const tab of [from, to]) lineAtOnce(tab)
            slideMark(strip, was, at, to)
        }
    }
    return <Around on={`${active}|${tabs}|${instant}`} before={before}><div ref={box} className={cn("relative", className)} {...rest} /></Around>
}

/** The tab's own line would still be fading while the mark is on its way. */
function lineAtOnce(tab: Element) {
    for (const a of tab.getAnimations()) if ("transitionProperty" in a && String(a.transitionProperty).startsWith("border")) a.cancel()
}

function slideMark(strip: HTMLElement, was: DOMRect, at: DOMRect, to: Element) {
    const page = strip.getBoundingClientRect()
    const look = getComputedStyle(to)
    const line = at.bottom - (parseFloat(look.borderBottomWidth) || 2)
    // a row that scrolls cuts off part of the line, so the mark is only as thick as what can be seen of it
    const row = to.parentElement!
    const end = getComputedStyle(row).overflowY === "visible" ? at.bottom : Math.min(at.bottom, row.getBoundingClientRect().top + row.clientTop + row.clientHeight)
    strip.querySelector("[data-mark]")?.remove()
    const mark = document.createElement("span")
    mark.setAttribute("aria-hidden", "true")
    mark.setAttribute("data-mark", "")
    Object.assign(mark.style, {
        position: "absolute", left: `${at.left - page.left}px`, top: `${line - page.top}px`, width: `${at.width}px`, height: `${end - line}px`,
        background: "var(--success)", transformOrigin: "0 0", pointerEvents: "none",
    })
    strip.append(mark)
    leave(mark, [{ transform: `translateX(${was.left - at.left}px) scaleX(${was.width / at.width})` }, { transform: "none" }], { ease: "in-out" })
    // the tab's own line waits until the mark is there
    play(to, [{ borderBottomColor: "transparent" }, { borderBottomColor: "transparent" }])
}
