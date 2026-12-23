import { useCallback, useEffect, useRef, useState } from "react"

const watched = new Set<Element>()
const unseen = new WeakSet<Element>()
let observer: IntersectionObserver | undefined

function mark(el: Element) {
    el.toggleAttribute("data-asleep", document.hidden || unseen.has(el))
}
const markAll = () => watched.forEach(mark)

/** For anything with a loop: it rests off screen and in a hidden tab, without a new render. */
export function useAsleep<T extends Element>(): (el: T | null) => (() => void) | void {
    return useCallback((el: T | null) => {
        if (!el || typeof IntersectionObserver === "undefined") return
        observer ??= new IntersectionObserver((entries) => {
            for (const e of entries) {
                if (e.isIntersecting) unseen.delete(e.target)
                else unseen.add(e.target)
                mark(e.target)
            }
        }, { rootMargin: "80px" })
        if (!watched.size) document.addEventListener("visibilitychange", markAll)
        watched.add(el)
        observer.observe(el)
        mark(el)
        return () => {
            observer?.unobserve(el)
            watched.delete(el)
            if (!watched.size) document.removeEventListener("visibilitychange", markAll)
        }
    }, [])
}

/** True for a moment after it is set off, such as "Copied". Set off again, it starts over. */
export function useMoment(ms = 1500): [boolean, () => void] {
    const [on, setOn] = useState(false)
    const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
    useEffect(() => () => clearTimeout(timer.current), [])
    const go = useCallback(() => {
        clearTimeout(timer.current)
        setOn(true)
        timer.current = setTimeout(() => setOn(false), ms)
    }, [ms])
    return [on, go]
}
