import { useCallback, useState } from "react"

/** Width of the element in px, or null until it is on the page. */
export function useRoom(): [(node: HTMLElement | null) => (() => void) | void, number | null] {
    const [room, setRoom] = useState<number | null>(null)
    const ref = useCallback((node: HTMLElement | null) => {
        if (!node) return
        // jsdom measures everything as 0
        const measure = () => setRoom(node.clientWidth || UNMEASURED)
        measure()
        if (typeof ResizeObserver === "undefined") return
        const seen = new ResizeObserver(measure)
        seen.observe(node)
        return () => seen.disconnect()
    }, [])
    return [ref, room]
}

const UNMEASURED = 700
